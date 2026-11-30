import { and, eq } from 'drizzle-orm';
import {
  libraries,
  mediaFiles,
  mediaItems,
  mediaSubtitles,
  syncState,
  type AppDatabase,
  type LibraryRow,
  type MediaItemRow,
} from '../db';
import {
  classifyFile,
  getBaseName,
  parseSubtitlePath,
  parseVideoPath,
  subtitleMatchesVideo,
} from '../media/parser';
import type { TmdbClient } from '../media/tmdb';
import type { PluginRegistry } from '../plugins';
import type { StorageRegistry } from '../storage/registry';
import type { StorageFile } from '../storage/types';
import { generateId } from '../utils/crypto';
import type {
  AirfinEvent,
  MediaDeleteEvent,
  MediaUpsertEvent,
  MediaUpsertHint,
  SyncResult,
} from './events';

const DEFAULT_MOVIE_RUNTIME_TICKS = 120 * 60 * 10_000_000; // 2h fallback
const DEFAULT_EPISODE_RUNTIME_TICKS = 45 * 60 * 10_000_000; // 45m fallback

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function makeSortTitle(title: string): string {
  return title.replace(/^(?:the|a|an)\s+/i, '').trim().toLowerCase();
}

export class SyncEngine {
  constructor(
    private readonly db: AppDatabase,
    private readonly storageRegistry: StorageRegistry,
    private readonly tmdb: TmdbClient,
    private readonly plugins?: PluginRegistry,
  ) {}

  public async handleEvent(event: AirfinEvent): Promise<{
    handled: string;
    added: number;
    updated: number;
    deleted: number;
    results?: SyncResult[];
  }> {
    switch (event.type) {
      case 'media.upsert':
        return this.handleUpsert(event);
      case 'media.delete':
        return this.handleDelete(event);
      case 'storage.sync': {
        const results = await this.syncStorages({
          storageId: event.storageId,
          libraryId: event.libraryId,
          fullResync: event.fullResync,
        });
        return {
          handled: 'storage.sync',
          added: results.reduce((s, r) => s + r.added, 0),
          updated: results.reduce((s, r) => s + r.updated, 0),
          deleted: results.reduce((s, r) => s + r.deleted, 0),
          results,
        };
      }
    }
  }

  private async handleUpsert(event: MediaUpsertEvent): Promise<{
    handled: string;
    added: number;
    updated: number;
    deleted: number;
  }> {
    const libs = event.libraryId
      ? await this.db.select().from(libraries).where(eq(libraries.id, event.libraryId))
      : await this.db.select().from(libraries).where(eq(libraries.storageId, event.storageId));

    if (libs.length === 0) {
      return { handled: 'media.upsert', added: 0, updated: 0, deleted: 0 };
    }

    const provider = this.storageRegistry.get(event.storageId);
    let resolvedFile: StorageFile | null = null;
    let targetLibrary: LibraryRow | undefined;

    if (event.path) {
      const matched = this.matchLibraryForPath(libs, event.path);
      targetLibrary = matched?.library ?? libs[0];
      const relPath = matched?.relativePath ?? normalizePath(event.path);

      if (provider && !event.remoteId) {
        resolvedFile = await provider.resolveByPath(relPath, targetLibrary!.rootFolderId);
      }
      if (!resolvedFile) {
        resolvedFile = {
          remoteId: event.remoteId ?? `path:${normalizePath(event.path)}`,
          name: getBaseName(relPath),
          path: relPath,
          size: event.size ?? 0,
        };
      }
    } else if (event.remoteId) {
      // Try finding existing file record to keep its path
      const existing = await this.db
        .select()
        .from(mediaFiles)
        .where(
          and(eq(mediaFiles.storageId, event.storageId), eq(mediaFiles.remoteId, event.remoteId)),
        )
        .limit(1);
      if (existing[0]) {
        targetLibrary = libs[0];
        resolvedFile = {
          remoteId: existing[0].remoteId,
          name: existing[0].fileName,
          path: existing[0].remotePath,
          size: event.size ?? existing[0].size,
        };
      }
    }

    if (!resolvedFile || !targetLibrary) {
      return { handled: 'media.upsert', added: 0, updated: 0, deleted: 0 };
    }

    const outcome = await this.upsertFile(targetLibrary, resolvedFile, event.hint);
    if (outcome !== 'ignored' && this.plugins) {
      await this.plugins.dispatchSyncCompleted(this.db, this.tmdb, {
        added: outcome === 'added' ? 1 : 0,
        updated: outcome === 'updated' ? 1 : 0,
        deleted: 0,
      });
    }
    return {
      handled: 'media.upsert',
      added: outcome === 'added' ? 1 : 0,
      updated: outcome === 'updated' ? 1 : 0,
      deleted: 0,
    };
  }

  private async handleDelete(event: MediaDeleteEvent): Promise<{
    handled: string;
    added: number;
    updated: number;
    deleted: number;
  }> {
    const deleted = await this.deleteFileByIdentity(event.storageId, {
      remoteId: event.remoteId,
      path: event.path ? normalizePath(event.path) : undefined,
    });
    if (deleted > 0 && this.plugins) {
      await this.plugins.dispatchSyncCompleted(this.db, this.tmdb, {
        added: 0,
        updated: 0,
        deleted,
      });
    }
    return { handled: 'media.delete', added: 0, updated: 0, deleted };
  }

  public async syncStorages(options?: {
    storageId?: string;
    libraryId?: string;
    fullResync?: boolean;
  }): Promise<SyncResult[]> {
    // Always sync all libraries sharing a storageId together so the shared storage cursor
    // never skips sibling libraries or treats sibling library files as out-of-scope.
    let targetStorageIds: string[] | null = null;
    if (options?.libraryId) {
      const [lib] = await this.db
        .select()
        .from(libraries)
        .where(eq(libraries.id, options.libraryId))
        .limit(1);
      if (!lib) return [];
      targetStorageIds = [lib.storageId];
    } else if (options?.storageId) {
      targetStorageIds = [options.storageId];
    }

    const allLibs = targetStorageIds
      ? await this.db
          .select()
          .from(libraries)
          .where(eq(libraries.storageId, targetStorageIds[0]!))
      : await this.db.select().from(libraries);

    const byStorage = new Map<string, LibraryRow[]>();
    for (const lib of allLibs) {
      const list = byStorage.get(lib.storageId) ?? [];
      list.push(lib);
      byStorage.set(lib.storageId, list);
    }

    const results: SyncResult[] = [];
    for (const [storageId, libs] of byStorage.entries()) {
      results.push(await this.syncOneStorage(storageId, libs, Boolean(options?.fullResync)));
    }
    if (results.length > 0 && this.plugins) {
      await this.plugins.dispatchSyncCompleted(this.db, this.tmdb, {
        added: results.reduce((s, r) => s + r.added, 0),
        updated: results.reduce((s, r) => s + r.updated, 0),
        deleted: results.reduce((s, r) => s + r.deleted, 0),
      });
    }
    return results;
  }

  private async syncOneStorage(
    storageId: string,
    libs: LibraryRow[],
    fullResync: boolean,
  ): Promise<SyncResult> {
    const now = new Date().toISOString();
    const result: SyncResult = {
      storageId,
      cursor: null,
      added: 0,
      updated: 0,
      deleted: 0,
      errors: [],
    };

    const provider = this.storageRegistry.get(storageId);
    if (!provider) {
      const msg = `Storage provider '${storageId}' is not configured`;
      result.errors.push(msg);
      await this.upsertSyncState(storageId, {
        status: 'error',
        lastError: msg,
        updatedAt: now,
      });
      return result;
    }

    const [existingState] = await this.db
      .select()
      .from(syncState)
      .where(eq(syncState.storageId, storageId))
      .limit(1);

    // Concurrency guard: skip if another sync for this storage is already running (< 5 min old)
    if (existingState?.status === 'syncing') {
      const elapsedMs = Date.now() - Date.parse(existingState.updatedAt);
      if (Number.isFinite(elapsedMs) && elapsedMs < 5 * 60_000) {
        result.cursor = existingState.cursor;
        result.errors.push('Sync already in progress for this storage; skipped concurrent run');
        return result;
      }
    }

    let cursor = fullResync ? null : (existingState?.cursor ?? null);

    await this.upsertSyncState(storageId, {
      cursor,
      status: 'syncing',
      lastError: null,
      updatedAt: now,
    });

    try {
      const rootFolderIds = Array.from(new Set(libs.map((l) => l.rootFolderId)));
      let hasMore = true;
      let pages = 0;

      while (hasMore && pages < 50) {
        const batch = await provider.listChanges(cursor, rootFolderIds);
        pages++;

        // Process videos before subtitles so subtitles can immediately link to new videos
        const deletes = batch.changes.filter((c) => c.type === 'delete');
        const upserts = batch.changes.filter((c) => c.type === 'upsert' && c.file);
        const videoUpserts = upserts.filter((c) => classifyFile(c.file!.path) === 'video');
        const subUpserts = upserts.filter((c) => classifyFile(c.file!.path) === 'subtitle');

        for (const ch of deletes) {
          const count = await this.deleteFileByIdentity(storageId, { remoteId: ch.remoteId });
          result.deleted += count;
        }

        for (const ch of [...videoUpserts, ...subUpserts]) {
          const file = ch.file!;
          let targetLib: LibraryRow | undefined;
          let adjustedFile = file;

          if (file.rootFolderId) {
            targetLib = libs.find((l) => l.rootFolderId === file.rootFolderId);
          }
          if (!targetLib && libs.length === 1) {
            targetLib = libs[0];
          }
          if (!targetLib) {
            const matched = this.matchLibraryForPath(libs, file.path);
            if (!matched) continue;
            targetLib = matched.library;
            adjustedFile = { ...file, path: matched.relativePath };
          }

          if (!targetLib) continue;
          try {
            const outcome = await this.upsertFile(targetLib, adjustedFile);
            if (outcome === 'added') result.added++;
            else if (outcome === 'updated') result.updated++;
          } catch (err) {
            result.errors.push(`${file.path}: ${(err as Error).message}`);
          }
        }

        cursor = batch.nextCursor;
        hasMore = batch.hasMore;
      }

      result.cursor = cursor;
      const doneAt = new Date().toISOString();
      await this.upsertSyncState(storageId, {
        cursor,
        status: result.errors.length > 0 ? 'error' : 'idle',
        lastSyncedAt: doneAt,
        lastError: result.errors.length > 0 ? result.errors.join('; ') : null,
        itemsAdded: result.added,
        itemsUpdated: result.updated,
        itemsDeleted: result.deleted,
        updatedAt: doneAt,
      });
    } catch (err) {
      const msg = (err as Error).message;
      result.errors.push(msg);
      await this.upsertSyncState(storageId, {
        cursor,
        status: 'error',
        lastError: msg,
        updatedAt: new Date().toISOString(),
      });
    }

    return result;
  }

  private matchLibraryForPath(
    libs: LibraryRow[],
    rawPath: string,
  ): { library: LibraryRow; relativePath: string } | null {
    const norm = normalizePath(rawPath);
    // Prefer libraries with specific rootFolderId prefix first
    const specific = libs.filter((l) => l.rootFolderId && l.rootFolderId !== 'root' && l.rootFolderId !== '/');
    for (const lib of specific) {
      const root = normalizePath(lib.rootFolderId);
      if (norm.startsWith(`${root}/`)) {
        return { library: lib, relativePath: norm.slice(root.length + 1) };
      }
    }
    const rootLib = libs.find((l) => !l.rootFolderId || l.rootFolderId === 'root' || l.rootFolderId === '/');
    if (rootLib) {
      return { library: rootLib, relativePath: norm };
    }
    return null;
  }

  public async upsertFile(
    library: LibraryRow,
    file: StorageFile,
    hint?: MediaUpsertHint,
  ): Promise<'added' | 'updated' | 'ignored'> {
    const kind = classifyFile(file.path);
    if (kind === 'other') return 'ignored';
    if (kind === 'subtitle') {
      return this.upsertSubtitle(library.storageId, file);
    }
    return this.upsertVideo(library, file, hint);
  }

  private async upsertSubtitle(
    storageId: string,
    file: StorageFile,
  ): Promise<'added' | 'updated'> {
    const parsed = parseSubtitlePath(file.path);
    const now = new Date().toISOString();

    // Find matching video file in same storage
    const allFiles = await this.db
      .select()
      .from(mediaFiles)
      .where(eq(mediaFiles.storageId, storageId));

    const matchedVideo = allFiles.find((mf) => subtitleMatchesVideo(file.path, mf.remotePath));

    const [existing] = await this.db
      .select()
      .from(mediaSubtitles)
      .where(
        and(eq(mediaSubtitles.storageId, storageId), eq(mediaSubtitles.remoteId, file.remoteId)),
      )
      .limit(1);

    if (existing) {
      await this.db
        .update(mediaSubtitles)
        .set({
          mediaItemId: matchedVideo?.mediaItemId ?? existing.mediaItemId,
          mediaFileId: matchedVideo?.id ?? existing.mediaFileId,
          remotePath: file.path,
          fileName: parsed.fileName,
          language: parsed.language,
          displayTitle: parsed.displayTitle,
          codec: parsed.codec,
          isDefault: parsed.isDefault,
          isForced: parsed.isForced,
          updatedAt: now,
        })
        .where(eq(mediaSubtitles.id, existing.id));
      return 'updated';
    }

    await this.db.insert(mediaSubtitles).values({
      id: generateId(),
      mediaItemId: matchedVideo?.mediaItemId ?? null,
      mediaFileId: matchedVideo?.id ?? null,
      storageId,
      remoteId: file.remoteId,
      remotePath: file.path,
      fileName: parsed.fileName,
      language: parsed.language,
      displayTitle: parsed.displayTitle,
      codec: parsed.codec,
      isDefault: parsed.isDefault,
      isForced: parsed.isForced,
      createdAt: now,
      updatedAt: now,
    });
    return 'added';
  }

  private async upsertVideo(
    library: LibraryRow,
    file: StorageFile,
    hint?: MediaUpsertHint,
  ): Promise<'added' | 'updated'> {
    const parsed = parseVideoPath(
      file.path,
      library.collectionType === 'tvshows' ? 'tvshows' : 'movies',
    );
    const now = new Date().toISOString();

    const [existingFile] = await this.db
      .select()
      .from(mediaFiles)
      .where(
        and(eq(mediaFiles.storageId, library.storageId), eq(mediaFiles.remoteId, file.remoteId)),
      )
      .limit(1);

    let mediaItemId: string;
    if (parsed.mediaType === 'episode' && hint?.mediaType !== 'movie') {
      const epItem = await this.ensureEpisodeHierarchy(library, parsed, hint, existingFile?.mediaItemId);
      mediaItemId = epItem.id;
    } else {
      const movieParsed =
        parsed.mediaType === 'movie'
          ? parsed
          : {
              mediaType: 'movie' as const,
              title: hint?.title ?? parsed.seriesTitle,
              year: parsed.seriesYear,
              tmdbId: parsed.tmdbId,
              container: parsed.container,
            };
      const movieItem = await this.ensureMovieItem(library, movieParsed, hint, existingFile?.mediaItemId);
      mediaItemId = movieItem.id;
    }

    let mediaFileId: string;
    let outcome: 'added' | 'updated';

    if (existingFile) {
      mediaFileId = existingFile.id;
      await this.db
        .update(mediaFiles)
        .set({
          mediaItemId,
          remotePath: file.path,
          fileName: file.name,
          size: file.size,
          container: parsed.container,
          updatedAt: now,
        })
        .where(eq(mediaFiles.id, existingFile.id));
      outcome = 'updated';
    } else {
      mediaFileId = generateId();
      await this.db
        .insert(mediaFiles)
        .values({
          id: mediaFileId,
          mediaItemId,
          storageId: library.storageId,
          remoteId: file.remoteId,
          remotePath: file.path,
          fileName: file.name,
          size: file.size,
          container: parsed.container,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [mediaFiles.storageId, mediaFiles.remoteId],
          set: {
            mediaItemId,
            remotePath: file.path,
            fileName: file.name,
            size: file.size,
            container: parsed.container,
            updatedAt: now,
          },
        });
      outcome = 'added';
    }

    // Link any previously synced subtitles in the same storage that match this video
    const candidateSubs = await this.db
      .select()
      .from(mediaSubtitles)
      .where(eq(mediaSubtitles.storageId, library.storageId));

    for (const sub of candidateSubs) {
      if (sub.mediaFileId !== mediaFileId && subtitleMatchesVideo(sub.remotePath, file.path)) {
        await this.db
          .update(mediaSubtitles)
          .set({ mediaItemId, mediaFileId, updatedAt: now })
          .where(eq(mediaSubtitles.id, sub.id));
      }
    }

    return outcome;
  }

  private async ensureMovieItem(
    library: LibraryRow,
    parsed: { title: string; year?: number; tmdbId?: number; container: string },
    hint?: MediaUpsertHint,
    existingItemId?: string,
  ): Promise<MediaItemRow> {
    const now = new Date().toISOString();
    let tmdbId = hint?.tmdbId ?? parsed.tmdbId;

    if (!tmdbId && this.tmdb.isConfigured) {
      tmdbId = (await this.tmdb.searchMovie(parsed.title, parsed.year)) ?? undefined;
    }

    const meta = tmdbId && this.tmdb.isConfigured ? await this.tmdb.getMovie(tmdbId) : null;

    let existing: MediaItemRow | undefined;
    if (existingItemId) {
      const rows = await this.db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, existingItemId))
        .limit(1);
      existing = rows[0];
    }
    if (!existing && tmdbId) {
      const rows = await this.db
        .select()
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.libraryId, library.id),
            eq(mediaItems.type, 'Movie'),
            eq(mediaItems.tmdbId, tmdbId),
          ),
        )
        .limit(1);
      existing = rows[0];
    }
    if (!existing) {
      const candidateSort = makeSortTitle(hint?.title ?? meta?.title ?? parsed.title);
      const rows = await this.db
        .select()
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.libraryId, library.id),
            eq(mediaItems.type, 'Movie'),
            eq(mediaItems.sortTitle, candidateSort),
          ),
        );
      existing = rows.find((r) => !parsed.year || !r.year || r.year === parsed.year);
    }

    const title = hint?.title ?? meta?.title ?? existing?.title ?? parsed.title;
    const fields = {
      title,
      originalTitle: meta?.originalTitle ?? existing?.originalTitle ?? null,
      sortTitle: makeSortTitle(title),
      overview: hint?.overview ?? meta?.overview ?? existing?.overview ?? null,
      year: meta?.year ?? parsed.year ?? existing?.year ?? null,
      premiereDate:
        meta?.premiereDate ?? existing?.premiereDate ?? (parsed.year ? `${parsed.year}-01-01` : null),
      tmdbId: meta?.tmdbId ?? tmdbId ?? existing?.tmdbId ?? null,
      tmdbCollectionId: meta?.collection?.id ?? existing?.tmdbCollectionId ?? null,
      imdbId: meta?.imdbId ?? existing?.imdbId ?? null,
      communityRating: meta?.communityRating ?? existing?.communityRating ?? null,
      genresJson: meta?.genres ? JSON.stringify(meta.genres) : (existing?.genresJson ?? null),
      peopleJson: meta?.people ? JSON.stringify(meta.people) : (existing?.peopleJson ?? null),
      studiosJson: meta?.studios ? JSON.stringify(meta.studios) : (existing?.studiosJson ?? null),
      posterPath: hint?.posterPath ?? meta?.posterPath ?? existing?.posterPath ?? null,
      backdropPath: hint?.backdropPath ?? meta?.backdropPath ?? existing?.backdropPath ?? null,
      runtimeTicks:
        hint?.runtimeTicks ??
        meta?.runtimeTicks ??
        existing?.runtimeTicks ??
        DEFAULT_MOVIE_RUNTIME_TICKS,
      updatedAt: now,
    };

    if (existing) {
      await this.db.update(mediaItems).set(fields).where(eq(mediaItems.id, existing.id));
      return { ...existing, ...fields };
    }

    const id = generateId();
    const row: MediaItemRow = {
      id,
      libraryId: library.id,
      parentId: library.id,
      seriesId: null,
      seasonId: null,
      type: 'Movie',
      stillPath: null,
      seasonNumber: null,
      episodeNumber: null,
      dateAdded: now,
      ...fields,
    };
    await this.db.insert(mediaItems).values(row);
    return row;
  }

  private async ensureEpisodeHierarchy(
    library: LibraryRow,
    parsed: {
      seriesTitle: string;
      seriesYear?: number;
      tmdbId?: number;
      seasonNumber: number;
      episodeNumber: number;
      episodeTitle?: string;
    },
    hint?: MediaUpsertHint,
    existingEpisodeId?: string,
  ): Promise<MediaItemRow> {
    const now = new Date().toISOString();
    let tmdbId = hint?.tmdbId ?? parsed.tmdbId;

    // 1. Find or create Series
    let series: MediaItemRow | undefined;
    if (tmdbId) {
      const rows = await this.db
        .select()
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.libraryId, library.id),
            eq(mediaItems.type, 'Series'),
            eq(mediaItems.tmdbId, tmdbId),
          ),
        )
        .limit(1);
      series = rows[0];
    }
    if (!series) {
      const allSeries = await this.db
        .select()
        .from(mediaItems)
        .where(and(eq(mediaItems.libraryId, library.id), eq(mediaItems.type, 'Series')));
      const targetSort = makeSortTitle(parsed.seriesTitle);
      const targetLower = parsed.seriesTitle.toLowerCase();
      series = allSeries.find(
        (s) =>
          s.sortTitle === targetSort ||
          s.title.toLowerCase() === targetLower ||
          (s.originalTitle ? s.originalTitle.toLowerCase() === targetLower : false),
      );
    }

    if (!series) {
      if (!tmdbId && this.tmdb.isConfigured) {
        tmdbId = (await this.tmdb.searchSeries(parsed.seriesTitle, parsed.seriesYear)) ?? undefined;
        if (tmdbId) {
          const rows = await this.db
            .select()
            .from(mediaItems)
            .where(
              and(
                eq(mediaItems.libraryId, library.id),
                eq(mediaItems.type, 'Series'),
                eq(mediaItems.tmdbId, tmdbId),
              ),
            )
            .limit(1);
          series = rows[0];
        }
      }
    }

    if (!series) {
      const seriesMeta = tmdbId && this.tmdb.isConfigured ? await this.tmdb.getSeries(tmdbId) : null;
      const seriesTitle = seriesMeta?.title ?? parsed.seriesTitle;
      const seriesRow: MediaItemRow = {
        id: generateId(),
        libraryId: library.id,
        parentId: library.id,
        seriesId: null,
        seasonId: null,
        type: 'Series',
        title: seriesTitle,
        originalTitle: seriesMeta?.originalTitle ?? null,
        sortTitle: makeSortTitle(seriesTitle),
        overview: seriesMeta?.overview ?? null,
        year: seriesMeta?.year ?? parsed.seriesYear ?? null,
        premiereDate: seriesMeta?.premiereDate ?? (parsed.seriesYear ? `${parsed.seriesYear}-01-01` : null),
        tmdbId: seriesMeta?.tmdbId ?? tmdbId ?? null,
        tmdbCollectionId: null,
        imdbId: null,
        communityRating: seriesMeta?.communityRating ?? null,
        genresJson: seriesMeta?.genres ? JSON.stringify(seriesMeta.genres) : null,
        peopleJson: seriesMeta?.people ? JSON.stringify(seriesMeta.people) : null,
        studiosJson: seriesMeta?.studios ? JSON.stringify(seriesMeta.studios) : null,
        posterPath: hint?.posterPath ?? seriesMeta?.posterPath ?? null,
        backdropPath: hint?.backdropPath ?? seriesMeta?.backdropPath ?? null,
        stillPath: null,
        seasonNumber: null,
        episodeNumber: null,
        runtimeTicks: null,
        dateAdded: now,
        updatedAt: now,
      };
      await this.db.insert(mediaItems).values(seriesRow);
      series = seriesRow;
    } else {
      tmdbId = series.tmdbId ?? tmdbId;
    }

    // 2. Find or create Season
    const existingSeasons = await this.db
      .select()
      .from(mediaItems)
      .where(
        and(
          eq(mediaItems.seriesId, series.id),
          eq(mediaItems.type, 'Season'),
          eq(mediaItems.seasonNumber, parsed.seasonNumber),
        ),
      )
      .limit(1);

    let season = existingSeasons[0];
    if (!season) {
      const seasonMeta =
        tmdbId && this.tmdb.isConfigured
          ? await this.tmdb.getSeason(tmdbId, parsed.seasonNumber)
          : null;
      const seasonTitle =
        seasonMeta?.title ?? (parsed.seasonNumber === 0 ? 'Specials' : `Season ${parsed.seasonNumber}`);
      const seasonRow: MediaItemRow = {
        id: generateId(),
        libraryId: library.id,
        parentId: series.id,
        seriesId: series.id,
        seasonId: null,
        type: 'Season',
        title: seasonTitle,
        originalTitle: null,
        sortTitle: String(parsed.seasonNumber).padStart(4, '0'),
        overview: seasonMeta?.overview ?? null,
        year: seasonMeta?.premiereDate ? Number(seasonMeta.premiereDate.slice(0, 4)) : series.year,
        premiereDate: seasonMeta?.premiereDate ?? null,
        tmdbId: tmdbId ?? null,
        tmdbCollectionId: null,
        imdbId: null,
        communityRating: null,
        genresJson: null,
        peopleJson: null,
        studiosJson: null,
        posterPath: seasonMeta?.posterPath ?? series.posterPath,
        backdropPath: series.backdropPath,
        stillPath: null,
        seasonNumber: parsed.seasonNumber,
        episodeNumber: null,
        runtimeTicks: null,
        dateAdded: now,
        updatedAt: now,
      };
      await this.db.insert(mediaItems).values(seasonRow);
      season = seasonRow;
    }

    // 3. Find or create Episode
    let episode: MediaItemRow | undefined;
    if (existingEpisodeId) {
      const rows = await this.db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, existingEpisodeId))
        .limit(1);
      episode = rows[0];
    }
    if (!episode) {
      const rows = await this.db
        .select()
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.seasonId, season.id),
            eq(mediaItems.type, 'Episode'),
            eq(mediaItems.episodeNumber, parsed.episodeNumber),
          ),
        )
        .limit(1);
      episode = rows[0];
    }

    const epMeta =
      tmdbId && this.tmdb.isConfigured
        ? await this.tmdb.getEpisode(tmdbId, parsed.seasonNumber, parsed.episodeNumber)
        : null;

    const epTitle =
      hint?.title ??
      epMeta?.title ??
      episode?.title ??
      parsed.episodeTitle ??
      `Episode ${parsed.episodeNumber}`;
    const epFields = {
      parentId: season.id,
      seriesId: series.id,
      seasonId: season.id,
      title: epTitle,
      sortTitle: `${String(parsed.seasonNumber).padStart(4, '0')}-${String(parsed.episodeNumber).padStart(4, '0')}`,
      overview: hint?.overview ?? epMeta?.overview ?? episode?.overview ?? null,
      premiereDate: epMeta?.premiereDate ?? episode?.premiereDate ?? null,
      communityRating: epMeta?.communityRating ?? episode?.communityRating ?? null,
      stillPath: epMeta?.stillPath ?? episode?.stillPath ?? null,
      posterPath: epMeta?.stillPath ?? episode?.posterPath ?? season.posterPath,
      backdropPath: series.backdropPath ?? episode?.backdropPath ?? null,
      seasonNumber: parsed.seasonNumber,
      episodeNumber: parsed.episodeNumber,
      runtimeTicks:
        hint?.runtimeTicks ??
        epMeta?.runtimeTicks ??
        episode?.runtimeTicks ??
        DEFAULT_EPISODE_RUNTIME_TICKS,
      updatedAt: now,
    };

    if (episode) {
      await this.db.update(mediaItems).set(epFields).where(eq(mediaItems.id, episode.id));
      return { ...episode, ...epFields };
    }

    const epRow: MediaItemRow = {
      id: generateId(),
      libraryId: library.id,
      type: 'Episode',
      originalTitle: null,
      year: series.year,
      tmdbId: tmdbId ?? null,
      tmdbCollectionId: null,
      imdbId: null,
      genresJson: series.genresJson,
      peopleJson: null,
      studiosJson: null,
      dateAdded: now,
      ...epFields,
    };
    await this.db.insert(mediaItems).values(epRow);
    return epRow;
  }

  public async deleteFileByIdentity(
    storageId: string,
    target: { remoteId?: string; path?: string },
  ): Promise<number> {
    let deletedCount = 0;

    // 1. Delete matching subtitles
    if (target.remoteId) {
      const subs = await this.db
        .select()
        .from(mediaSubtitles)
        .where(
          and(eq(mediaSubtitles.storageId, storageId), eq(mediaSubtitles.remoteId, target.remoteId)),
        );
      for (const s of subs) {
        await this.db.delete(mediaSubtitles).where(eq(mediaSubtitles.id, s.id));
        deletedCount++;
      }
    } else if (target.path) {
      const subs = await this.db
        .select()
        .from(mediaSubtitles)
        .where(
          and(eq(mediaSubtitles.storageId, storageId), eq(mediaSubtitles.remotePath, target.path)),
        );
      for (const s of subs) {
        await this.db.delete(mediaSubtitles).where(eq(mediaSubtitles.id, s.id));
        deletedCount++;
      }
    }

    // 2. Delete matching video files & clean up orphaned items
    const filesToRemove = target.remoteId
      ? await this.db
          .select()
          .from(mediaFiles)
          .where(
            and(eq(mediaFiles.storageId, storageId), eq(mediaFiles.remoteId, target.remoteId)),
          )
      : target.path
        ? await this.db
            .select()
            .from(mediaFiles)
            .where(
              and(eq(mediaFiles.storageId, storageId), eq(mediaFiles.remotePath, target.path)),
            )
        : [];

    for (const file of filesToRemove) {
      await this.db.delete(mediaFiles).where(eq(mediaFiles.id, file.id));
      deletedCount++;

      // Check if parent mediaItem still has any files
      const remaining = await this.db
        .select()
        .from(mediaFiles)
        .where(eq(mediaFiles.mediaItemId, file.mediaItemId))
        .limit(1);

      if (remaining.length === 0) {
        const [item] = await this.db
          .select()
          .from(mediaItems)
          .where(eq(mediaItems.id, file.mediaItemId))
          .limit(1);

        if (item) {
          await this.db.delete(mediaItems).where(eq(mediaItems.id, item.id));

          // Clean up empty Season and Series
          if (item.type === 'Episode' && item.seasonId) {
            const remainingEps = await this.db
              .select()
              .from(mediaItems)
              .where(eq(mediaItems.seasonId, item.seasonId))
              .limit(1);
            if (remainingEps.length === 0) {
              await this.db.delete(mediaItems).where(eq(mediaItems.id, item.seasonId));

              if (item.seriesId) {
                const remainingSeasons = await this.db
                  .select()
                  .from(mediaItems)
                  .where(
                    and(eq(mediaItems.seriesId, item.seriesId), eq(mediaItems.type, 'Season')),
                  )
                  .limit(1);
                if (remainingSeasons.length === 0) {
                  await this.db.delete(mediaItems).where(eq(mediaItems.id, item.seriesId));
                }
              }
            }
          }
        }
      }
    }

    return deletedCount;
  }

  public async fixItemTmdb(itemId: string, tmdbId: number): Promise<MediaItemRow | null> {
    const [item] = await this.db
      .select()
      .from(mediaItems)
      .where(eq(mediaItems.id, itemId))
      .limit(1);
    if (!item) return null;

    const now = new Date().toISOString();

    if (item.type === 'Movie') {
      const meta = this.tmdb.isConfigured ? await this.tmdb.getMovie(tmdbId) : null;
      const patch = {
        tmdbId,
        ...(meta
          ? {
              tmdbCollectionId: meta.collection?.id ?? null,
              imdbId: meta.imdbId ?? item.imdbId,
              title: meta.title,
              originalTitle: meta.originalTitle ?? null,
              sortTitle: makeSortTitle(meta.title),
              overview: meta.overview ?? null,
              year: meta.year ?? item.year,
              premiereDate: meta.premiereDate ?? item.premiereDate,
              communityRating: meta.communityRating ?? null,
              genresJson: JSON.stringify(meta.genres),
              peopleJson: JSON.stringify(meta.people),
              studiosJson: JSON.stringify(meta.studios),
              posterPath: meta.posterPath ?? item.posterPath,
              backdropPath: meta.backdropPath ?? item.backdropPath,
              runtimeTicks: meta.runtimeTicks ?? item.runtimeTicks,
            }
          : {}),
        updatedAt: now,
      };
      await this.db.update(mediaItems).set(patch).where(eq(mediaItems.id, item.id));
      const updatedMovie = { ...item, ...patch };
      if (this.plugins) {
        await this.plugins.dispatchItemUpserted(this.db, this.tmdb, updatedMovie);
      }
      return updatedMovie;
    }

    if (item.type === 'Series') {
      const meta = this.tmdb.isConfigured ? await this.tmdb.getSeries(tmdbId) : null;
      const patch = {
        tmdbId,
        ...(meta
          ? {
              title: meta.title,
              originalTitle: meta.originalTitle ?? null,
              sortTitle: makeSortTitle(meta.title),
              overview: meta.overview ?? null,
              year: meta.year ?? item.year,
              premiereDate: meta.premiereDate ?? item.premiereDate,
              communityRating: meta.communityRating ?? null,
              genresJson: JSON.stringify(meta.genres),
              peopleJson: JSON.stringify(meta.people),
              studiosJson: JSON.stringify(meta.studios),
              posterPath: meta.posterPath ?? item.posterPath,
              backdropPath: meta.backdropPath ?? item.backdropPath,
            }
          : {}),
        updatedAt: now,
      };
      await this.db.update(mediaItems).set(patch).where(eq(mediaItems.id, item.id));
      return { ...item, ...patch };
    }

    await this.db
      .update(mediaItems)
      .set({ tmdbId, updatedAt: now })
      .where(eq(mediaItems.id, item.id));
    return { ...item, tmdbId, updatedAt: now };
  }

  private async upsertSyncState(
    storageId: string,
    patch: Partial<typeof syncState.$inferInsert> & { updatedAt: string },
  ): Promise<void> {
    const [existing] = await this.db
      .select()
      .from(syncState)
      .where(eq(syncState.storageId, storageId))
      .limit(1);

    if (existing) {
      await this.db.update(syncState).set(patch).where(eq(syncState.storageId, storageId));
    } else {
      await this.db.insert(syncState).values({
        storageId,
        cursor: patch.cursor ?? null,
        status: patch.status ?? 'idle',
        lastSyncedAt: patch.lastSyncedAt ?? null,
        lastError: patch.lastError ?? null,
        itemsAdded: patch.itemsAdded ?? 0,
        itemsUpdated: patch.itemsUpdated ?? 0,
        itemsDeleted: patch.itemsDeleted ?? 0,
        updatedAt: patch.updatedAt,
      });
    }
  }
}
