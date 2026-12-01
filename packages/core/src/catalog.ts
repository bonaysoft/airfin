import { and, eq } from 'drizzle-orm';
import type { JellyfinDatabase } from './db';
import { generateId } from './ids';
import {
  classifyFile,
  getExtension,
  parseSubtitlePath,
  parseVideoPath,
  subtitleMatchesVideo,
} from './media/parser';
import type { TmdbClient } from './media/tmdb';
import type { PluginRegistry } from './plugins/registry';
import {
  libraries,
  mediaFiles,
  mediaItems,
  mediaSubtitles,
  type LibraryRow,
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

// A file the host already identified, written as is.
export interface KnownMediaFile extends CatalogFile {
  storageId: string;
}

// Metadata the host already holds for a title. Image paths are TMDB image paths such as
// `/abc.jpg`.
export interface KnownMetadata {
  title: string;
  originalTitle?: string;
  overview?: string;
  year?: number;
  premiereDate?: string;
  communityRating?: number;
  genres?: string[];
  imdbId?: string;
  posterPath?: string;
  backdropPath?: string;
  runtimeTicks?: number;
}

export interface KnownEpisodeMetadata {
  title?: string;
  overview?: string;
  premiereDate?: string;
  communityRating?: number;
  stillPath?: string;
  runtimeTicks?: number;
}

const DEFAULT_MOVIE_RUNTIME_TICKS = 120 * 60 * 10_000_000; // 2h fallback
const DEFAULT_EPISODE_RUNTIME_TICKS = 45 * 60 * 10_000_000; // 45m fallback

function makeSortTitle(title: string): string {
  return title.replace(/^(?:the|a|an)\s+/i, '').trim().toLowerCase();
}

function knownMetadataFields(meta: KnownMetadata) {
  return {
    title: meta.title,
    originalTitle: meta.originalTitle ?? null,
    sortTitle: makeSortTitle(meta.title),
    overview: meta.overview ?? null,
    year: meta.year ?? (meta.premiereDate ? Number(meta.premiereDate.slice(0, 4)) : null),
    premiereDate: meta.premiereDate ?? (meta.year ? `${meta.year}-01-01` : null),
    imdbId: meta.imdbId ?? null,
    communityRating: meta.communityRating ?? null,
    genresJson: meta.genres ? JSON.stringify(meta.genres) : null,
    posterPath: meta.posterPath ?? null,
    backdropPath: meta.backdropPath ?? null,
  };
}

// Writes media items, files and subtitles into the Jellyfin library.
export class MediaCatalog {
  constructor(
    private readonly db: JellyfinDatabase,
    private readonly tmdb: TmdbClient,
    private readonly plugins: PluginRegistry,
  ) {}

  public async upsertFile(
    library: LibraryRow,
    file: CatalogFile,
    hint?: MediaUpsertHint,
  ): Promise<'added' | 'updated' | 'ignored'> {
    const kind = classifyFile(file.path);
    if (kind === 'other') return 'ignored';
    const storageId = file.storageId ?? library.storageId;
    if (kind === 'subtitle') {
      return this.upsertSubtitle(storageId, file);
    }
    return this.upsertVideo(library, storageId, file, hint);
  }

  private async upsertSubtitle(
    storageId: string,
    file: CatalogFile,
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
    storageId: string,
    file: CatalogFile,
    hint?: MediaUpsertHint,
  ): Promise<'added' | 'updated'> {
    const parsed = parseVideoPath(
      file.path,
      library.collectionType === 'tvshows' ? 'tvshows' : 'movies',
    );

    const [existingFile] = await this.db
      .select()
      .from(mediaFiles)
      .where(
        and(eq(mediaFiles.storageId, storageId), eq(mediaFiles.remoteId, file.remoteId)),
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

    return this.attachVideoFile(storageId, file, mediaItemId, parsed.container, existingFile);
  }

  // Points the file at the item, then links any subtitles already synced next to it.
  private async attachVideoFile(
    storageId: string,
    file: CatalogFile,
    mediaItemId: string,
    container: string,
    existingFile: typeof mediaFiles.$inferSelect | undefined,
  ): Promise<'added' | 'updated'> {
    const now = new Date().toISOString();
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
          container,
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
          storageId,
          remoteId: file.remoteId,
          remotePath: file.path,
          fileName: file.name,
          size: file.size,
          container,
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
            container,
            updatedAt: now,
          },
        });
      outcome = 'added';
    }

    // Link any previously synced subtitles in the same storage that match this video
    const candidateSubs = await this.db
      .select()
      .from(mediaSubtitles)
      .where(eq(mediaSubtitles.storageId, storageId));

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

  // Writes a movie the host already identified, without asking TMDB anything.
  public async ingestMovie(input: {
    libraryId: string;
    tmdbId: number;
    metadata: KnownMetadata;
    file: KnownMediaFile;
  }): Promise<MediaItemRow> {
    const library = await this.requireLibrary(input.libraryId);
    const existingFile = await this.findFile(input.file);
    const now = new Date().toISOString();
    const meta = input.metadata;

    let existing: MediaItemRow | undefined;
    if (existingFile) {
      [existing] = await this.db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, existingFile.mediaItemId))
        .limit(1);
    }
    if (!existing) {
      [existing] = await this.db
        .select()
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.libraryId, library.id),
            eq(mediaItems.type, 'Movie'),
            eq(mediaItems.tmdbId, input.tmdbId),
          ),
        )
        .limit(1);
    }

    const fields = {
      ...knownMetadataFields(meta),
      tmdbId: input.tmdbId,
      runtimeTicks: meta.runtimeTicks ?? existing?.runtimeTicks ?? DEFAULT_MOVIE_RUNTIME_TICKS,
      updatedAt: now,
    };

    let item: MediaItemRow;
    if (existing) {
      await this.db.update(mediaItems).set(fields).where(eq(mediaItems.id, existing.id));
      item = { ...existing, ...fields };
    } else {
      item = {
        id: generateId(),
        libraryId: library.id,
        parentId: library.id,
        seriesId: null,
        seasonId: null,
        type: 'Movie',
        tmdbCollectionId: null,
        peopleJson: null,
        studiosJson: null,
        stillPath: null,
        seasonNumber: null,
        episodeNumber: null,
        dateAdded: now,
        ...fields,
      };
      await this.db.insert(mediaItems).values(item);
    }

    await this.attachKnownFile(input.file, item.id, existingFile);
    return item;
  }

  // Writes an episode, and its series and season when missing, without asking TMDB anything.
  public async ingestEpisode(input: {
    libraryId: string;
    series: { tmdbId: number; metadata: KnownMetadata };
    seasonNumber: number;
    episodeNumber: number;
    episode?: KnownEpisodeMetadata;
    file: KnownMediaFile;
  }): Promise<MediaItemRow> {
    const library = await this.requireLibrary(input.libraryId);
    const now = new Date().toISOString();
    const { seasonNumber, episodeNumber } = input;

    const seriesFields = {
      ...knownMetadataFields(input.series.metadata),
      tmdbId: input.series.tmdbId,
      updatedAt: now,
    };
    let [series] = await this.db
      .select()
      .from(mediaItems)
      .where(
        and(
          eq(mediaItems.libraryId, library.id),
          eq(mediaItems.type, 'Series'),
          eq(mediaItems.tmdbId, input.series.tmdbId),
        ),
      )
      .limit(1);
    if (series) {
      await this.db.update(mediaItems).set(seriesFields).where(eq(mediaItems.id, series.id));
      series = { ...series, ...seriesFields };
    } else {
      series = {
        id: generateId(),
        libraryId: library.id,
        parentId: library.id,
        seriesId: null,
        seasonId: null,
        type: 'Series',
        tmdbCollectionId: null,
        peopleJson: null,
        studiosJson: null,
        stillPath: null,
        seasonNumber: null,
        episodeNumber: null,
        dateAdded: now,
        ...seriesFields,
        runtimeTicks: null,
      };
      await this.db.insert(mediaItems).values(series);
    }

    let [season] = await this.db
      .select()
      .from(mediaItems)
      .where(
        and(
          eq(mediaItems.seriesId, series.id),
          eq(mediaItems.type, 'Season'),
          eq(mediaItems.seasonNumber, seasonNumber),
        ),
      )
      .limit(1);
    if (!season) {
      season = {
        id: generateId(),
        libraryId: library.id,
        parentId: series.id,
        seriesId: series.id,
        seasonId: null,
        type: 'Season',
        title: seasonNumber === 0 ? 'Specials' : `Season ${seasonNumber}`,
        originalTitle: null,
        sortTitle: String(seasonNumber).padStart(4, '0'),
        overview: null,
        year: series.year,
        premiereDate: null,
        tmdbId: series.tmdbId,
        tmdbCollectionId: null,
        imdbId: null,
        communityRating: null,
        genresJson: null,
        peopleJson: null,
        studiosJson: null,
        posterPath: series.posterPath,
        backdropPath: series.backdropPath,
        stillPath: null,
        seasonNumber,
        episodeNumber: null,
        runtimeTicks: null,
        dateAdded: now,
        updatedAt: now,
      };
      await this.db.insert(mediaItems).values(season);
    }

    const existingFile = await this.findFile(input.file);
    let episode: MediaItemRow | undefined;
    if (existingFile) {
      [episode] = await this.db
        .select()
        .from(mediaItems)
        .where(eq(mediaItems.id, existingFile.mediaItemId))
        .limit(1);
    }
    if (!episode) {
      [episode] = await this.db
        .select()
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.seasonId, season.id),
            eq(mediaItems.type, 'Episode'),
            eq(mediaItems.episodeNumber, episodeNumber),
          ),
        )
        .limit(1);
    }

    const ep = input.episode ?? {};
    const epFields = {
      parentId: season.id,
      seriesId: series.id,
      seasonId: season.id,
      title: ep.title ?? `Episode ${episodeNumber}`,
      sortTitle: `${String(seasonNumber).padStart(4, '0')}-${String(episodeNumber).padStart(4, '0')}`,
      overview: ep.overview ?? null,
      premiereDate: ep.premiereDate ?? null,
      communityRating: ep.communityRating ?? null,
      stillPath: ep.stillPath ?? null,
      posterPath: ep.stillPath ?? season.posterPath,
      backdropPath: series.backdropPath,
      seasonNumber,
      episodeNumber,
      runtimeTicks: ep.runtimeTicks ?? episode?.runtimeTicks ?? DEFAULT_EPISODE_RUNTIME_TICKS,
      updatedAt: now,
    };

    let item: MediaItemRow;
    if (episode) {
      await this.db.update(mediaItems).set(epFields).where(eq(mediaItems.id, episode.id));
      item = { ...episode, ...epFields };
    } else {
      item = {
        id: generateId(),
        libraryId: library.id,
        type: 'Episode',
        originalTitle: null,
        year: series.year,
        tmdbId: series.tmdbId,
        tmdbCollectionId: null,
        imdbId: null,
        genresJson: series.genresJson,
        peopleJson: null,
        studiosJson: null,
        dateAdded: now,
        ...epFields,
      };
      await this.db.insert(mediaItems).values(item);
    }

    await this.attachKnownFile(input.file, item.id, existingFile);
    return item;
  }

  private async requireLibrary(libraryId: string): Promise<LibraryRow> {
    const [library] = await this.db
      .select()
      .from(libraries)
      .where(eq(libraries.id, libraryId))
      .limit(1);
    if (!library) throw new Error(`Library not found: ${libraryId}`);
    return library;
  }

  private async findFile(file: KnownMediaFile) {
    const [row] = await this.db
      .select()
      .from(mediaFiles)
      .where(and(eq(mediaFiles.storageId, file.storageId), eq(mediaFiles.remoteId, file.remoteId)))
      .limit(1);
    return row;
  }

  private async attachKnownFile(
    file: KnownMediaFile,
    mediaItemId: string,
    existingFile: typeof mediaFiles.$inferSelect | undefined,
  ): Promise<void> {
    const container = getExtension(file.path) || 'mkv';
    await this.attachVideoFile(file.storageId, file, mediaItemId, container, existingFile);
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
      await this.plugins.dispatchItemUpserted(this.db, this.tmdb, updatedMovie);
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
}
