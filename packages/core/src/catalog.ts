import { and, asc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { JellyfinDatabase } from './db';
import { generateId } from './ids';
import { EXTERNAL_ID_PROVIDERS, liveItem, type ExternalId } from './items';
import { AUDIO_PROBE_CONTAINERS, readAudioMetadata } from './media/audio-metadata';
import type { AudioMetadata } from './media/audio-reader';
import { rankCandidates } from './media/match';
import {
  classifyFile,
  getExtension,
  parseAudioPath,
  parseSubtitlePath,
  parseVideoPath,
  subtitleOwnerOf,
} from './media/parser';
import type { TmdbClient } from './media/tmdb';
import type { PluginRegistry } from './plugins/registry';
import type { StorageRegistry } from './storage';
import {
  customListItems,
  mediaFiles,
  mediaItemExternalIds,
  mediaItems,
  mediaSubtitles,
  type ItemDetails,
  type ItemStatus,
  type ItemType,
  type LibraryRow,
  type MediaFileRow,
  type MediaInfo,
  type MediaItemRow,
} from './schema';

// A file in a storage backend, as a scanner or webhook reports it.
export interface CatalogFile {
  remoteId: string;
  name: string;
  path: string;
  size: number;
  // The storage the file is in, when it is not the library's own storage, such as for a host
  // whose libraries span several storages.
  storageId?: string;
}

// A stored object the host files under an item it already identified.
export interface StoredFile extends CatalogFile {
  storageId: string;
  // Defaults to the extension of `path`.
  container?: string;
  mediaInfo?: MediaInfo;
}

// Metadata a scanner or webhook already knows about a file, which takes precedence over TMDB.
export interface MediaUpsertHint {
  tmdbId?: number;
  runtimeTicks?: number;
  mediaType?: 'movie' | 'episode';
  title?: string;
  overview?: string;
  posterPath?: string;
  backdropPath?: string;
}

// What an item shows on a card, as its source describes it.
export interface ItemCard {
  title: string;
  // Defaults to the title without a leading article, in lower case.
  sortTitle?: string;
  year?: number;
  // The calendar day it came out or airs, as `YYYY-MM-DD`.
  premiereDate?: string;
  status?: ItemStatus;
  communityRating?: number;
  runtimeTicks?: number;
  tmdbCollectionId?: number;
  // Creators, artwork, overview and the other fields nothing filters on.
  details?: ItemDetails;
}

// How an item is known outside the catalog. A season and an episode are known by their
// series and their numbers; every other kind by its own id in one namespace.
export type ItemKey =
  | { type: Exclude<ItemType, 'Season' | 'Episode'>; provider: string; externalId: string }
  | { type: 'Season'; series: ExternalId; seasonNumber: number }
  | { type: 'Episode'; series: ExternalId; seasonNumber: number; episodeNumber: number };

export interface NewItem {
  // A season or an episode may leave it out and is then named by its number.
  card?: ItemCard;
  // The library that holds it. A child takes its parent's.
  libraryId?: string;
  // The album of a track, the artist of an album. A season and an episode take theirs from
  // the key.
  parentId?: string;
  // A track's number and disc.
  indexNumber?: number;
  parentIndexNumber?: number;
  // Further ids of the same item, beside the key's.
  externalIds?: ExternalId[];
}

const DEFAULT_MOVIE_RUNTIME_TICKS = 120 * 60 * 10_000_000; // 2h fallback
const DEFAULT_EPISODE_RUNTIME_TICKS = 45 * 60 * 10_000_000; // 45m fallback

// D1 limits a statement to 100 bound parameters.
const IN_CHUNK = 80;

function chunks<T>(values: T[]): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < values.length; start += IN_CHUNK) {
    out.push(values.slice(start, start + IN_CHUNK));
  }
  return out;
}

export function makeSortTitle(title: string): string {
  return title.replace(/^(?:the|a|an)\s+/i, '').trim().toLowerCase();
}

function pad(n: number): string {
  return String(n).padStart(4, '0');
}

function cardColumns(card: ItemCard) {
  return {
    title: card.title,
    sortTitle: card.sortTitle ?? makeSortTitle(card.title),
    year: card.year ?? (card.premiereDate ? Number(card.premiereDate.slice(0, 4)) : null),
    premiereDate: card.premiereDate ?? null,
    status: card.status ?? null,
    communityRating: card.communityRating ?? null,
    runtimeTicks: card.runtimeTicks ?? null,
    tmdbCollectionId: card.tmdbCollectionId ?? null,
    details: card.details ?? {},
  };
}

// Drops the keys a source left out, so they do not erase what the item already shows.
function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// The catalog of items: every work the instance has a reason to know, with its card, its ids
// at outside sources and its files. Hosts write through it, so that what Jellyfin clients are
// shown (the items that hold a file) stays right.
export class MediaCatalog {
  private readonly tmdb?: TmdbClient;
  private readonly plugins?: PluginRegistry;
  private readonly storage?: StorageRegistry;

  // Hosts can supply storage to read music metadata from bounded file ranges.
  // `tmdb` identifies scanned videos and `plugins` hears about items a scan changed.
  constructor(
    private readonly db: JellyfinDatabase,
    options: { tmdb?: TmdbClient; plugins?: PluginRegistry; storage?: StorageRegistry } = {},
  ) {
    this.tmdb = options.tmdb?.isConfigured ? options.tmdb : undefined;
    this.plugins = options.plugins;
    this.storage = options.storage;
  }

  // ---------------------------------------------------------------------------------------
  // Items
  // ---------------------------------------------------------------------------------------

  public async getItem(itemId: string): Promise<MediaItemRow | null> {
    const [item] = await this.db
      .select()
      .from(mediaItems)
      .where(and(eq(mediaItems.id, itemId), liveItem))
      .limit(1);
    return item ?? null;
  }

  public async findItem(key: ItemKey): Promise<MediaItemRow | null> {
    if (key.type === 'Season' || key.type === 'Episode') {
      const series = await this.findByExternalId('Series', key.series);
      if (!series) return null;
      const season = await this.findChild(series.id, 'Season', key.seasonNumber);
      if (!season || key.type === 'Season') return season;
      return this.findChild(season.id, 'Episode', key.episodeNumber);
    }
    return this.findByExternalId(key.type, key);
  }

  // The item a key names, created as a virtual item when the catalog does not know it yet.
  // An item that exists comes back as it is; `refreshItem` changes its card.
  public async findOrCreateItem(key: ItemKey, init: NewItem = {}): Promise<MediaItemRow> {
    const existing = await this.findItem(key);
    if (existing) return existing;

    if (key.type === 'Season' || key.type === 'Episode') {
      const series = await this.findByExternalId('Series', key.series);
      if (!series) {
        throw new Error(
          `No series ${key.series.provider}:${key.series.externalId} to file the ${key.type.toLowerCase()} under`,
        );
      }
      const season = await this.ensureSeason(
        series,
        key.seasonNumber,
        key.type === 'Season' ? init.card : undefined,
      );
      if (key.type === 'Season') return season;
      const episode = await this.createItem({
        type: 'Episode',
        libraryId: series.libraryId,
        parentId: season.id,
        rootId: series.id,
        indexNumber: key.episodeNumber,
        parentIndexNumber: key.seasonNumber,
        ...cardColumns(init.card ?? { title: `Episode ${key.episodeNumber}` }),
        sortTitle: `${pad(key.seasonNumber)}-${pad(key.episodeNumber)}`,
      });
      await this.addExternalIds(episode.id, init.externalIds ?? []);
      return episode;
    }

    if (!init.card) throw new Error(`A new ${key.type} needs a card`);
    const parent = init.parentId ? await this.requireItem(init.parentId) : null;
    const item = await this.createItem({
      type: key.type,
      libraryId: init.libraryId ?? parent?.libraryId ?? null,
      parentId: parent?.id ?? null,
      rootId: parent ? (parent.rootId ?? parent.id) : null,
      indexNumber: init.indexNumber ?? null,
      parentIndexNumber: init.parentIndexNumber ?? null,
      ...cardColumns(init.card),
    });

    const [claimed] = await this.db
      .insert(mediaItemExternalIds)
      .values(this.externalIdRow(item.id, key))
      .onConflictDoNothing()
      .returning({ id: mediaItemExternalIds.id });
    if (!claimed) {
      // Another writer filed the same key between the lookup and here; theirs stands.
      await this.db.delete(mediaItems).where(eq(mediaItems.id, item.id));
      const winner = await this.findByExternalId(key.type, key);
      if (!winner) throw new Error(`${key.provider}:${key.externalId} names an item of another type`);
      return winner;
    }
    await this.addExternalIds(item.id, init.externalIds ?? []);
    return item;
  }

  // Writes what a source now says about an item: the card fields given replace the item's,
  // the `details` given are merged into them, and the ids given are added.
  public async refreshItem(
    itemId: string,
    card: Partial<ItemCard> & { externalIds?: ExternalId[] },
  ): Promise<MediaItemRow> {
    const item = await this.requireItem(itemId);
    const now = Date.now();
    const patch = {
      ...defined({
        title: card.title,
        sortTitle: card.sortTitle ?? (card.title && !isNumbered(item) ? makeSortTitle(card.title) : undefined),
        year: card.year ?? (card.premiereDate ? Number(card.premiereDate.slice(0, 4)) : undefined),
        premiereDate: card.premiereDate,
        status: card.status,
        communityRating: card.communityRating,
        runtimeTicks: card.runtimeTicks,
        tmdbCollectionId: card.tmdbCollectionId,
      }),
      details: { ...item.details, ...defined(card.details ?? {}) },
      refreshedAt: now,
      updatedAt: now,
    };
    await this.db.update(mediaItems).set(patch).where(eq(mediaItems.id, item.id));
    await this.addExternalIds(item.id, card.externalIds ?? []);
    return { ...item, ...patch };
  }

  // Removes an item and everything under it: its children, files, subtitles, outside ids and
  // list entries become tombstones. Its parent turns virtual when nothing under it is held.
  public async removeItem(itemId: string): Promise<void> {
    const item = await this.getItem(itemId);
    if (!item) return;

    const ids = [item.id];
    for (let level = [item.id]; level.length > 0; ) {
      const next: string[] = [];
      for (const chunk of chunks(level)) {
        const children = await this.db
          .select({ id: mediaItems.id })
          .from(mediaItems)
          .where(and(inArray(mediaItems.parentId, chunk), liveItem));
        next.push(...children.map((child) => child.id));
      }
      ids.push(...next);
      level = next;
    }

    const gone = { deletedAt: Date.now() };
    for (const chunk of chunks(ids)) {
      await this.db.update(mediaSubtitles).set(gone).where(inArray(mediaSubtitles.itemId, chunk));
      await this.db.update(mediaFiles).set(gone).where(inArray(mediaFiles.itemId, chunk));
      await this.db
        .update(mediaItemExternalIds)
        .set(gone)
        .where(inArray(mediaItemExternalIds.itemId, chunk));
      await this.db.update(customListItems).set(gone).where(inArray(customListItems.itemId, chunk));
      await this.db.update(mediaItems).set(gone).where(inArray(mediaItems.id, chunk));
    }
    if (item.parentId) await this.refreshHeld(item.parentId);
  }

  // ---------------------------------------------------------------------------------------
  // Files
  // ---------------------------------------------------------------------------------------

  // Files a stored object under an item, which the library holds from then on. The same
  // object filed again moves to the item given.
  public async addFile(itemId: string, file: StoredFile): Promise<MediaFileRow> {
    const item = await this.requireItem(itemId);
    const existing = await this.findFile(file.storageId, file);
    if (item.type !== 'Audio') return this.storeFile(item, file, existing);
    return this.storeAudio(item, file, await this.probeAudio(file), existing);
  }

  private async storeFile(item: MediaItemRow, file: StoredFile, existing?: MediaFileRow): Promise<MediaFileRow> {
    if (!item.libraryId) throw new Error(`Item ${item.id} is in no library, so it cannot hold a file`);

    const now = Date.now();
    const values = {
      itemId: item.id,
      remotePath: file.path,
      fileName: file.name,
      size: file.size,
      container: file.container ?? (getExtension(file.path) || 'bin'),
      mediaInfo: file.mediaInfo ?? null,
      updatedAt: now,
    };
    let row: MediaFileRow;
    if (existing) {
      await this.db.update(mediaFiles).set(values).where(eq(mediaFiles.id, existing.id));
      row = { ...existing, ...values };
      if (existing.itemId !== item.id) await this.refreshHeld(existing.itemId);
    } else {
      row = {
        id: generateId(),
        storageId: file.storageId,
        remoteId: file.remoteId,
        createdAt: now,
        deletedAt: null,
        ...values,
      };
      await this.db.insert(mediaFiles).values(row);
    }

    const subtitles = await this.db
      .select()
      .from(mediaSubtitles)
      .where(and(eq(mediaSubtitles.storageId, file.storageId), isNull(mediaSubtitles.deletedAt)));
    if (subtitles.length) {
      const videos = await this.db
        .select({ id: mediaFiles.id, itemId: mediaFiles.itemId, remotePath: mediaFiles.remotePath })
        .from(mediaFiles)
        .where(and(eq(mediaFiles.storageId, file.storageId), isNull(mediaFiles.deletedAt)));
      const owners = new Map(videos.map((video) => [video.remotePath, video]));
      const videoPaths = [...owners.keys()];
      for (const sub of subtitles) {
        const ownerPath = subtitleOwnerOf(sub.remotePath, videoPaths);
        const owner = ownerPath === null ? undefined : owners.get(ownerPath);
        if (!owner || (sub.fileId === owner.id && sub.itemId === owner.itemId)) continue;
        await this.db
          .update(mediaSubtitles)
          .set({ itemId: owner.itemId, fileId: owner.id, updatedAt: now })
          .where(eq(mediaSubtitles.id, sub.id));
      }
    }

    await this.markHeld(item);
    return row;
  }

  // Removes a stored object from the catalog, by its id or its path in the storage: the file
  // or subtitle row becomes a tombstone, and an item left with no file turns virtual. Returns
  // how many rows it removed.
  public async removeFile(
    storageId: string,
    target: { remoteId?: string; path?: string },
  ): Promise<number> {
    if (!target.remoteId && !target.path) return 0;
    const gone = { deletedAt: Date.now() };
    let removed = 0;

    const subtitles = await this.db
      .select({ id: mediaSubtitles.id })
      .from(mediaSubtitles)
      .where(
        and(
          eq(mediaSubtitles.storageId, storageId),
          target.remoteId
            ? eq(mediaSubtitles.remoteId, target.remoteId)
            : eq(mediaSubtitles.remotePath, target.path!),
          isNull(mediaSubtitles.deletedAt),
        ),
      );
    for (const sub of subtitles) {
      await this.db.update(mediaSubtitles).set(gone).where(eq(mediaSubtitles.id, sub.id));
      removed++;
    }

    const files = await this.db
      .select()
      .from(mediaFiles)
      .where(
        and(
          eq(mediaFiles.storageId, storageId),
          target.remoteId
            ? eq(mediaFiles.remoteId, target.remoteId)
            : eq(mediaFiles.remotePath, target.path!),
          isNull(mediaFiles.deletedAt),
        ),
      );
    for (const file of files) {
      await this.db.update(mediaSubtitles).set(gone).where(eq(mediaSubtitles.fileId, file.id));
      await this.db.update(mediaFiles).set(gone).where(eq(mediaFiles.id, file.id));
      removed++;
      await this.refreshHeld(file.itemId);
    }
    return removed;
  }

  // Recomputes which items the library holds from the files that exist. `addFile`,
  // `removeFile` and `removeItem` keep this right; this is for a database written some other
  // way.
  public async rebuildHeld(): Promise<void> {
    const now = Date.now();
    await this.db.update(mediaItems).set({ addedAt: null }).where(isNotNull(mediaItems.addedAt));
    const withFiles = await this.db
      .selectDistinct({ itemId: mediaFiles.itemId })
      .from(mediaFiles)
      .where(isNull(mediaFiles.deletedAt));
    for (let level = withFiles.map((row) => row.itemId); level.length > 0; ) {
      const parents = new Set<string>();
      for (const chunk of chunks(level)) {
        const rows = await this.db
          .update(mediaItems)
          .set({ addedAt: now })
          .where(and(inArray(mediaItems.id, chunk), liveItem, isNull(mediaItems.addedAt)))
          .returning({ parentId: mediaItems.parentId });
        for (const row of rows) if (row.parentId) parents.add(row.parentId);
      }
      level = [...parents];
    }
  }

  // ---------------------------------------------------------------------------------------
  // Scanned files, which the catalog identifies by their path and audio tags
  // ---------------------------------------------------------------------------------------

  public async upsertFile(
    library: LibraryRow,
    file: CatalogFile,
    hint?: MediaUpsertHint,
  ): Promise<'added' | 'updated' | 'ignored'> {
    const storageId = file.storageId ?? library.storageId;
    if (!storageId) throw new Error(`Library ${library.id} has no storage, so the file must name one`);
    const stored: StoredFile = { ...file, storageId };

    const kind = classifyFile(file.path);
    if (kind === 'subtitle') return this.upsertSubtitle(stored);

    const existing = await this.findFile(storageId, { remoteId: file.remoteId });
    let item: MediaItemRow | null;
    if (kind === 'audio' && library.collectionType === 'music') {
      const oldTrack = existing?.remotePath === stored.path ? await this.getItem(existing.itemId) : null;
      const unchanged = oldTrack?.type === 'Audio' && oldTrack.libraryId === library.id;
      const audio = await this.probeAudio(stored);
      item = unchanged ? oldTrack : await this.ensureTrack(library, stored, audio);
      if (!item) return 'ignored';
      await this.storeAudio(item, stored, audio, existing, hint?.runtimeTicks);
      return existing ? 'updated' : 'added';
    } else if (kind === 'video' && library.collectionType === 'movies') {
      item = await this.ensureMovie(library, stored, hint, existing?.itemId);
    } else if (kind === 'video' && library.collectionType === 'tvshows') {
      item = await this.ensureScannedVideo(library, stored, hint, existing?.itemId);
    } else {
      return 'ignored';
    }
    if (!item) return 'ignored';

    await this.storeFile(item, stored, existing);
    return existing ? 'updated' : 'added';
  }

  // An incremental storage scan may never see old files again. Page through held tracks
  // without a duration so the host can bound this work and resume at the next scan.
  public async backfillAudioRuntimes(storageId: string, after?: string): Promise<{
    updated: number;
    next?: string;
  }> {
    const provider = this.storage?.get(storageId);
    if (!provider?.readRange) return { updated: 0 };
    const limit = 8;
    const files = await this.db
      .select({ file: mediaFiles })
      .from(mediaFiles)
      .innerJoin(mediaItems, eq(mediaItems.id, mediaFiles.itemId))
      .where(and(
        eq(mediaFiles.storageId, storageId), isNull(mediaFiles.deletedAt),
        eq(mediaItems.type, 'Audio'), liveItem, isNull(mediaItems.runtimeTicks),
        inArray(mediaFiles.container, AUDIO_PROBE_CONTAINERS),
        after === undefined ? undefined : gt(mediaFiles.id, after),
      ))
      .orderBy(asc(mediaFiles.id))
      .limit(limit + 1);

    let updated = 0;
    for (const { file } of files.slice(0, limit)) {
      const audio = await readAudioMetadata(provider, file);
      if (!audio.runtimeTicks) continue;
      const mediaInfo = this.audioMediaInfo(file.size, file.mediaInfo ?? undefined, audio, audio.runtimeTicks);
      const [current] = await this.db.update(mediaFiles).set({ mediaInfo }).where(and(
        eq(mediaFiles.id, file.id), eq(mediaFiles.updatedAt, file.updatedAt), isNull(mediaFiles.deletedAt),
      )).returning({ itemId: mediaFiles.itemId });
      if (current && await this.setAudioRuntime(current.itemId, audio.runtimeTicks, null)) updated++;
    }
    return { updated, next: files.length > limit ? files[limit - 1]!.file.id : undefined };
  }

  // Points an item at a TMDB title and reads its card from there.
  public async identifyItem(itemId: string, tmdbId: number): Promise<MediaItemRow | null> {
    const item = await this.getItem(itemId);
    if (!item) return null;
    if (item.type !== 'Movie' && item.type !== 'Series') {
      throw new Error(`A ${item.type} is identified through its series`);
    }
    const provider =
      item.type === 'Movie' ? EXTERNAL_ID_PROVIDERS.tmdbMovie : EXTERNAL_ID_PROVIDERS.tmdbTv;

    const now = Date.now();
    await this.db
      .update(mediaItemExternalIds)
      .set({ deletedAt: now })
      .where(
        and(
          eq(mediaItemExternalIds.itemId, item.id),
          eq(mediaItemExternalIds.provider, provider),
          isNull(mediaItemExternalIds.deletedAt),
        ),
      );
    await this.addExternalIds(item.id, [{ provider, externalId: String(tmdbId) }]);

    const movie = item.type === 'Movie' ? await this.tmdb?.getMovie(tmdbId) : null;
    const meta = movie ?? (item.type === 'Series' ? await this.tmdb?.getSeries(tmdbId) : null);
    if (!meta) return item;
    const updated = await this.refreshItem(item.id, {
      title: meta.title,
      year: meta.year,
      premiereDate: meta.premiereDate,
      communityRating: meta.communityRating,
      runtimeTicks: movie?.runtimeTicks,
      tmdbCollectionId: movie?.collection?.id,
      details: {
        originalTitle: meta.originalTitle,
        overview: meta.overview,
        genres: meta.genres,
        people: meta.people as unknown as ItemDetails['people'],
        studios: meta.studios as unknown as ItemDetails['studios'],
        posterPath: meta.posterPath,
        backdropPath: meta.backdropPath,
      },
      externalIds: movie?.imdbId
        ? [{ provider: EXTERNAL_ID_PROVIDERS.imdb, externalId: movie.imdbId }]
        : [],
    });
    if (movie) await this.plugins?.dispatchItemUpserted(this.db, this.tmdb!, updated);
    return updated;
  }

  private async upsertSubtitle(file: StoredFile): Promise<'added' | 'updated'> {
    const parsed = parseSubtitlePath(file.path);
    const now = Date.now();

    const videos = await this.db
      .select()
      .from(mediaFiles)
      .where(and(eq(mediaFiles.storageId, file.storageId), isNull(mediaFiles.deletedAt)));
    const ownerPath = subtitleOwnerOf(
      file.path,
      videos.map((candidate) => candidate.remotePath),
    );
    const video = videos.find((candidate) => candidate.remotePath === ownerPath);

    const [existing] = await this.db
      .select()
      .from(mediaSubtitles)
      .where(
        and(
          eq(mediaSubtitles.storageId, file.storageId),
          eq(mediaSubtitles.remoteId, file.remoteId),
          isNull(mediaSubtitles.deletedAt),
        ),
      )
      .limit(1);

    const values = {
      itemId: video?.itemId ?? existing?.itemId ?? null,
      fileId: video?.id ?? existing?.fileId ?? null,
      remotePath: file.path,
      fileName: parsed.fileName,
      language: parsed.language,
      displayTitle: parsed.displayTitle,
      codec: parsed.codec,
      isDefault: parsed.isDefault,
      isForced: parsed.isForced,
      updatedAt: now,
    };
    if (existing) {
      await this.db.update(mediaSubtitles).set(values).where(eq(mediaSubtitles.id, existing.id));
      return 'updated';
    }
    await this.db.insert(mediaSubtitles).values({
      id: generateId(),
      storageId: file.storageId,
      remoteId: file.remoteId,
      createdAt: now,
      ...values,
    });
    return 'added';
  }

  // A video in a TV library is an episode, unless the hint or its name says it is a film.
  private async ensureScannedVideo(
    library: LibraryRow,
    file: StoredFile,
    hint: MediaUpsertHint | undefined,
    existingItemId: string | undefined,
  ): Promise<MediaItemRow> {
    const parsed = parseVideoPath(file.path, 'tvshows');
    if (parsed.mediaType === 'episode' && hint?.mediaType !== 'movie') {
      return this.ensureEpisode(library, parsed, hint, existingItemId);
    }
    return this.ensureMovie(library, file, hint, existingItemId);
  }

  private async ensureMovie(
    library: LibraryRow,
    file: StoredFile,
    hint: MediaUpsertHint | undefined,
    existingItemId: string | undefined,
  ): Promise<MediaItemRow> {
    const parsedPath = parseVideoPath(file.path, 'movies');
    const parsed =
      parsedPath.mediaType === 'movie'
        ? parsedPath
        : { title: parsedPath.seriesTitle, year: parsedPath.seriesYear, tmdbId: parsedPath.tmdbId };

    let tmdbId = hint?.tmdbId ?? parsed.tmdbId;
    if (!tmdbId && this.tmdb) {
      const found = await this.tmdb.searchMovie(parsed.title, parsed.year);
      const [top] = rankCandidates(parsed, found, { type: 'movie' });
      if (top?.matchedName) tmdbId = top.candidate.id;
    }
    const meta = tmdbId ? ((await this.tmdb?.getMovie(tmdbId)) ?? null) : null;
    const tmdbKey = tmdbId
      ? { provider: EXTERNAL_ID_PROVIDERS.tmdbMovie, externalId: String(tmdbId) }
      : null;

    let existing = existingItemId ? await this.getItem(existingItemId) : null;
    if (!existing && tmdbKey) existing = await this.findByExternalId('Movie', tmdbKey);
    if (!existing) {
      const sortTitle = makeSortTitle(hint?.title ?? meta?.title ?? parsed.title);
      const candidates = await this.db
        .select()
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.libraryId, library.id),
            eq(mediaItems.type, 'Movie'),
            eq(mediaItems.sortTitle, sortTitle),
            liveItem,
          ),
        );
      existing = candidates.find((c) => !parsed.year || !c.year || c.year === parsed.year) ?? null;
    }

    const title = hint?.title ?? meta?.title ?? existing?.title ?? parsed.title;
    const card: ItemCard = {
      title,
      year: meta?.year ?? parsed.year ?? existing?.year ?? undefined,
      premiereDate:
        meta?.premiereDate ??
        existing?.premiereDate ??
        (parsed.year ? `${parsed.year}-01-01` : undefined),
      communityRating: meta?.communityRating ?? existing?.communityRating ?? undefined,
      runtimeTicks:
        hint?.runtimeTicks ??
        meta?.runtimeTicks ??
        existing?.runtimeTicks ??
        DEFAULT_MOVIE_RUNTIME_TICKS,
      tmdbCollectionId: meta?.collection?.id ?? existing?.tmdbCollectionId ?? undefined,
      details: defined({
        originalTitle: meta?.originalTitle,
        overview: hint?.overview ?? meta?.overview,
        genres: meta?.genres,
        people: meta?.people as unknown as ItemDetails['people'],
        studios: meta?.studios as unknown as ItemDetails['studios'],
        posterPath: hint?.posterPath ?? meta?.posterPath,
        backdropPath: hint?.backdropPath ?? meta?.backdropPath,
      }),
    };
    const externalIds = [
      ...(tmdbKey ? [tmdbKey] : []),
      ...(meta?.imdbId ? [{ provider: EXTERNAL_ID_PROVIDERS.imdb, externalId: meta.imdbId }] : []),
    ];

    if (existing) return this.refreshItem(existing.id, { ...card, externalIds });
    const item = await this.createItem({
      type: 'Movie',
      libraryId: library.id,
      parentId: null,
      rootId: null,
      indexNumber: null,
      parentIndexNumber: null,
      ...cardColumns(card),
    });
    await this.addExternalIds(item.id, externalIds);
    return item;
  }

  private async ensureEpisode(
    library: LibraryRow,
    parsed: {
      seriesTitle: string;
      seriesYear?: number;
      tmdbId?: number;
      seasonNumber: number;
      episodeNumber: number;
      episodeTitle?: string;
    },
    hint: MediaUpsertHint | undefined,
    existingEpisodeId: string | undefined,
  ): Promise<MediaItemRow> {
    let tmdbId = hint?.tmdbId ?? parsed.tmdbId;
    const tmdbKey = (id: number) => ({
      provider: EXTERNAL_ID_PROVIDERS.tmdbTv,
      externalId: String(id),
    });

    // 1. The series: by its TMDB id, then by its title in this library, then by a TMDB search.
    let series = tmdbId ? await this.findByExternalId('Series', tmdbKey(tmdbId)) : null;
    if (!series) {
      const all = await this.db
        .select()
        .from(mediaItems)
        .where(and(eq(mediaItems.libraryId, library.id), eq(mediaItems.type, 'Series'), liveItem));
      const sortTitle = makeSortTitle(parsed.seriesTitle);
      const lower = parsed.seriesTitle.toLowerCase();
      series =
        all.find(
          (s) =>
            s.sortTitle === sortTitle ||
            s.title.toLowerCase() === lower ||
            s.details.originalTitle?.toLowerCase() === lower,
        ) ?? null;
    }
    if (!series && !tmdbId && this.tmdb) {
      const guess = {
        title: parsed.seriesTitle,
        year: parsed.seriesYear,
        season: parsed.seasonNumber,
        episode: parsed.episodeNumber,
      };
      const found = await this.tmdb.searchSeries(guess.title, guess.year);
      const [top] = rankCandidates(guess, found, { type: 'series' });
      if (top?.matchedName) tmdbId = top.candidate.id;
      if (tmdbId) series = await this.findByExternalId('Series', tmdbKey(tmdbId));
    }
    if (!series) {
      const meta = tmdbId ? ((await this.tmdb?.getSeries(tmdbId)) ?? null) : null;
      series = await this.createItem({
        type: 'Series',
        libraryId: library.id,
        parentId: null,
        rootId: null,
        indexNumber: null,
        parentIndexNumber: null,
        ...cardColumns({
          title: meta?.title ?? parsed.seriesTitle,
          year: meta?.year ?? parsed.seriesYear,
          premiereDate:
            meta?.premiereDate ?? (parsed.seriesYear ? `${parsed.seriesYear}-01-01` : undefined),
          communityRating: meta?.communityRating,
          details: defined({
            originalTitle: meta?.originalTitle,
            overview: meta?.overview,
            genres: meta?.genres,
            people: meta?.people as unknown as ItemDetails['people'],
            studios: meta?.studios as unknown as ItemDetails['studios'],
            posterPath: hint?.posterPath ?? meta?.posterPath,
            backdropPath: hint?.backdropPath ?? meta?.backdropPath,
          }),
        }),
      });
      if (tmdbId) await this.addExternalIds(series.id, [tmdbKey(tmdbId)]);
    } else if (!tmdbId) {
      const known = await this.db
        .select({ externalId: mediaItemExternalIds.externalId })
        .from(mediaItemExternalIds)
        .where(
          and(
            eq(mediaItemExternalIds.itemId, series.id),
            eq(mediaItemExternalIds.provider, EXTERNAL_ID_PROVIDERS.tmdbTv),
            isNull(mediaItemExternalIds.deletedAt),
          ),
        )
        .limit(1);
      tmdbId = known[0] ? Number(known[0].externalId) : undefined;
    }

    // 2. The season.
    let season = await this.findChild(series.id, 'Season', parsed.seasonNumber);
    if (!season) {
      const meta = tmdbId ? ((await this.tmdb?.getSeason(tmdbId, parsed.seasonNumber)) ?? null) : null;
      season = await this.ensureSeason(
        series,
        parsed.seasonNumber,
        meta
          ? {
              title: meta.title,
              premiereDate: meta.premiereDate,
              details: defined({
                overview: meta.overview,
                posterPath: meta.posterPath ?? series.details.posterPath,
                backdropPath: series.details.backdropPath,
              }),
            }
          : undefined,
      );
    }

    // 3. The episode.
    let episode = existingEpisodeId ? await this.getItem(existingEpisodeId) : null;
    if (!episode) episode = await this.findChild(season.id, 'Episode', parsed.episodeNumber);
    const meta = tmdbId
      ? ((await this.tmdb?.getEpisode(tmdbId, parsed.seasonNumber, parsed.episodeNumber)) ?? null)
      : null;

    const columns = {
      parentId: season.id,
      rootId: series.id,
      indexNumber: parsed.episodeNumber,
      parentIndexNumber: parsed.seasonNumber,
      title:
        hint?.title ??
        meta?.title ??
        episode?.title ??
        parsed.episodeTitle ??
        `Episode ${parsed.episodeNumber}`,
      sortTitle: `${pad(parsed.seasonNumber)}-${pad(parsed.episodeNumber)}`,
      year: episode?.year ?? series.year,
      premiereDate: meta?.premiereDate ?? episode?.premiereDate ?? null,
      communityRating: meta?.communityRating ?? episode?.communityRating ?? null,
      runtimeTicks:
        hint?.runtimeTicks ??
        meta?.runtimeTicks ??
        episode?.runtimeTicks ??
        DEFAULT_EPISODE_RUNTIME_TICKS,
      details: {
        ...episode?.details,
        ...defined({
          overview: hint?.overview ?? meta?.overview,
          genres: series.details.genres,
          stillPath: meta?.stillPath,
          posterPath: meta?.stillPath ?? episode?.details.posterPath ?? season.details.posterPath,
          backdropPath: series.details.backdropPath,
        }),
      },
    };

    if (episode) {
      const patch = { ...columns, updatedAt: Date.now() };
      await this.db.update(mediaItems).set(patch).where(eq(mediaItems.id, episode.id));
      return { ...episode, ...patch };
    }
    return this.createItem({
      type: 'Episode',
      libraryId: library.id,
      status: null,
      tmdbCollectionId: null,
      ...columns,
    });
  }

  private probeAudio(file: StoredFile) {
    return readAudioMetadata(this.storage?.get(file.storageId), {
      ...file, container: file.container ?? getExtension(file.path),
    });
  }

  private async storeAudio(
    item: MediaItemRow, file: StoredFile, audio: AudioMetadata & { unavailable?: boolean },
    existing?: MediaFileRow, runtimeHint?: number,
  ): Promise<MediaFileRow> {
    const previous = existing?.itemId === item.id ? existing.mediaInfo?.audioRuntimeTicks : undefined;
    const canUpdate = item.runtimeTicks === null || item.runtimeTicks === previous;
    const runtime = runtimeHint ?? audio.runtimeTicks;
    const changeRuntime = canUpdate && (runtime !== undefined || (previous !== undefined && !audio.unavailable));
    const fileRuntime = changeRuntime && runtimeHint === undefined ? runtime : undefined;
    let mediaInfo = this.audioMediaInfo(file.size, file.mediaInfo, audio, fileRuntime);
    if (audio.unavailable && existing?.itemId === item.id) {
      const cached = existing.size === file.size ? existing.mediaInfo : { audioRuntimeTicks: previous };
      mediaInfo = { ...cached, ...mediaInfo };
    }
    const result = await this.storeFile(item, { ...file, mediaInfo }, existing);
    if (changeRuntime) await this.setAudioRuntime(item.id, runtime ?? null, item.runtimeTicks);
    return result;
  }

  private audioMediaInfo(
    size: number, info: MediaInfo | undefined, audio: AudioMetadata, runtime?: number,
  ): MediaInfo | undefined {
    if (!audio.cover && !audio.runtimeTicks && !info) return undefined;
    return {
      bitrate: audio.runtimeTicks ? Math.round(size * 80_000_000 / audio.runtimeTicks) : undefined,
      ...info,
      ...(runtime ? { audioRuntimeTicks: runtime } : {}),
      ...(audio.cover ? { embeddedCover: audio.cover } : {}),
    };
  }

  private async setAudioRuntime(itemId: string, runtime: number | null, previous: number | null): Promise<boolean> {
    if (runtime === previous || (runtime !== null && (!Number.isSafeInteger(runtime) || runtime <= 0))) return false;
    const [updated] = await this.db.update(mediaItems)
      .set({ runtimeTicks: runtime, updatedAt: Date.now() })
      .where(and(
        eq(mediaItems.id, itemId), liveItem,
        previous === null ? isNull(mediaItems.runtimeTicks) : eq(mediaItems.runtimeTicks, previous),
      ))
      .returning({ id: mediaItems.id });
    return Boolean(updated);
  }

  // A track's path takes precedence over the tags: `Artist/Album (Year)/01 - Title.flac`.
  private async ensureTrack(
    library: LibraryRow, file: StoredFile, tags: AudioMetadata,
  ): Promise<MediaItemRow | null> {
    const parsed = parseAudioPath(file.path, tags);
    if (!parsed) return null;

    const byTitle = async (type: ItemType, parentId: string | null, title: string) => {
      const [row] = await this.db
        .select()
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.libraryId, library.id),
            eq(mediaItems.type, type),
            eq(mediaItems.sortTitle, makeSortTitle(title)),
            parentId ? eq(mediaItems.parentId, parentId) : isNull(mediaItems.parentId),
            liveItem,
          ),
        )
        .limit(1);
      return row ?? null;
    };
    const blank = { indexNumber: null, parentIndexNumber: null };

    const artist =
      (await byTitle('MusicArtist', null, parsed.artist)) ??
      (await this.createItem({
        type: 'MusicArtist',
        libraryId: library.id,
        parentId: null,
        rootId: null,
        ...blank,
        ...cardColumns({ title: parsed.artist }),
      }));
    const album =
      (await byTitle('MusicAlbum', artist.id, parsed.album)) ??
      (await this.createItem({
        type: 'MusicAlbum',
        libraryId: library.id,
        parentId: artist.id,
        rootId: artist.id,
        ...blank,
        ...cardColumns({
          title: parsed.album,
          year: parsed.year,
          details: { creators: [parsed.artist] },
        }),
      }));

    const existing =
      parsed.trackNumber !== undefined
        ? await this.findChild(album.id, 'Audio', parsed.trackNumber, parsed.discNumber ?? null)
        : await byTitle('Audio', album.id, parsed.title);
    if (existing) return existing;
    return this.createItem({
      type: 'Audio',
      libraryId: library.id,
      parentId: album.id,
      rootId: artist.id,
      indexNumber: parsed.trackNumber ?? null,
      parentIndexNumber: parsed.discNumber ?? null,
      ...cardColumns({
        title: parsed.title,
        year: parsed.year,
        details: { creators: [parsed.artist] },
      }),
    });
  }

  // ---------------------------------------------------------------------------------------
  // Shared steps
  // ---------------------------------------------------------------------------------------

  private async requireItem(itemId: string): Promise<MediaItemRow> {
    const item = await this.getItem(itemId);
    if (!item) throw new Error(`Item not found: ${itemId}`);
    return item;
  }

  private async findByExternalId(type: ItemType, id: ExternalId): Promise<MediaItemRow | null> {
    const [row] = await this.db
      .select({ item: mediaItems })
      .from(mediaItemExternalIds)
      .innerJoin(mediaItems, eq(mediaItems.id, mediaItemExternalIds.itemId))
      .where(
        and(
          eq(mediaItemExternalIds.provider, id.provider),
          eq(mediaItemExternalIds.externalId, id.externalId),
          isNull(mediaItemExternalIds.deletedAt),
          eq(mediaItems.type, type),
          liveItem,
        ),
      )
      .limit(1);
    return row?.item ?? null;
  }

  // The child of an item with the given number: a season of a series, an episode of a
  // season, a track of an album (on the given disc).
  private async findChild(
    parentId: string,
    type: ItemType,
    indexNumber: number,
    parentIndexNumber?: number | null,
  ): Promise<MediaItemRow | null> {
    const [row] = await this.db
      .select()
      .from(mediaItems)
      .where(
        and(
          eq(mediaItems.parentId, parentId),
          eq(mediaItems.type, type),
          eq(mediaItems.indexNumber, indexNumber),
          parentIndexNumber === undefined
            ? undefined
            : parentIndexNumber === null
              ? isNull(mediaItems.parentIndexNumber)
              : eq(mediaItems.parentIndexNumber, parentIndexNumber),
          liveItem,
        ),
      )
      .limit(1);
    return row ?? null;
  }

  private async ensureSeason(
    series: MediaItemRow,
    seasonNumber: number,
    card?: ItemCard,
  ): Promise<MediaItemRow> {
    const existing = await this.findChild(series.id, 'Season', seasonNumber);
    if (existing) return existing;
    return this.createItem({
      type: 'Season',
      libraryId: series.libraryId,
      parentId: series.id,
      rootId: series.id,
      indexNumber: seasonNumber,
      parentIndexNumber: null,
      ...cardColumns(
        card ?? {
          title: seasonNumber === 0 ? 'Specials' : `Season ${seasonNumber}`,
          year: series.year ?? undefined,
          details: defined({
            posterPath: series.details.posterPath,
            backdropPath: series.details.backdropPath,
          }),
        },
      ),
      sortTitle: pad(seasonNumber),
    });
  }

  private async createItem(
    values: Omit<
      MediaItemRow,
      'id' | 'addedAt' | 'refreshedAt' | 'createdAt' | 'updatedAt' | 'deletedAt'
    >,
  ): Promise<MediaItemRow> {
    const now = Date.now();
    const row: MediaItemRow = {
      id: generateId(),
      addedAt: null,
      refreshedAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      ...values,
    };
    await this.db.insert(mediaItems).values(row);
    return row;
  }

  private externalIdRow(itemId: string, id: ExternalId) {
    const now = Date.now();
    return {
      id: generateId(),
      itemId,
      provider: id.provider,
      externalId: id.externalId,
      createdAt: now,
      updatedAt: now,
    };
  }

  // Adds the ids an item does not carry yet. An id another item carries stays with that item.
  private async addExternalIds(itemId: string, ids: ExternalId[]): Promise<void> {
    for (const id of ids) {
      await this.db
        .insert(mediaItemExternalIds)
        .values(this.externalIdRow(itemId, id))
        .onConflictDoNothing();
    }
  }

  private async findFile(
    storageId: string,
    target: { remoteId: string },
  ): Promise<MediaFileRow | undefined> {
    const [row] = await this.db
      .select()
      .from(mediaFiles)
      .where(
        and(
          eq(mediaFiles.storageId, storageId),
          eq(mediaFiles.remoteId, target.remoteId),
          isNull(mediaFiles.deletedAt),
        ),
      )
      .limit(1);
    return row;
  }

  // The item holds a file now, so it and everything above it is held.
  private async markHeld(item: MediaItemRow): Promise<void> {
    const now = Date.now();
    for (let current: MediaItemRow | null = item; current; ) {
      if (current.addedAt === null) {
        await this.db
          .update(mediaItems)
          .set({ addedAt: now, updatedAt: now })
          .where(eq(mediaItems.id, current.id));
      }
      current = current.parentId ? await this.getItem(current.parentId) : null;
    }
  }

  // After something under an item went away: the item turns virtual when it has no file and
  // no held child, and then so may its parent.
  private async refreshHeld(itemId: string): Promise<void> {
    for (let current = await this.getItem(itemId); current && current.addedAt !== null; ) {
      const [file] = await this.db
        .select({ id: mediaFiles.id })
        .from(mediaFiles)
        .where(and(eq(mediaFiles.itemId, current.id), isNull(mediaFiles.deletedAt)))
        .limit(1);
      if (file) return;
      const [child] = await this.db
        .select({ id: mediaItems.id })
        .from(mediaItems)
        .where(and(eq(mediaItems.parentId, current.id), liveItem, isNotNull(mediaItems.addedAt)))
        .limit(1);
      if (child) return;
      await this.db
        .update(mediaItems)
        .set({ addedAt: null, updatedAt: Date.now() })
        .where(eq(mediaItems.id, current.id));
      current = current.parentId ? await this.getItem(current.parentId) : null;
    }
  }
}

// A season and an episode sort by their numbers, whatever their title.
function isNumbered(item: MediaItemRow): boolean {
  return item.type === 'Season' || item.type === 'Episode';
}
