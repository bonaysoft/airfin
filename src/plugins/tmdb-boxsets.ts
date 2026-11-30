import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { customListItems, customLists, mediaItems, type MediaItemRow } from '../db';
import { generateId } from '../utils/crypto';
import type { AirfinPlugin, PluginContext, PluginRunOptions, PluginRunResult } from './types';

export interface TmdbBoxSetsConfig extends Record<string, unknown> {
  minMovies: number;
}

const DEFAULT_CONFIG: TmdbBoxSetsConfig = {
  minMovies: 2,
};

function normalizeConfig(raw: unknown): TmdbBoxSetsConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawMin = Number(obj['minMovies']);
  const minMovies =
    Number.isFinite(rawMin) && rawMin >= 1 && rawMin <= 50
      ? Math.floor(rawMin)
      : DEFAULT_CONFIG.minMovies;
  return { minMovies };
}

function compareMoviesChronologically(a: MediaItemRow, b: MediaItemRow): number {
  const dateA = a.premiereDate || (a.year ? `${a.year}-01-01` : '9999-12-31');
  const dateB = b.premiereDate || (b.year ? `${b.year}-01-01` : '9999-12-31');
  if (dateA !== dateB) return dateA.localeCompare(dateB);
  return a.sortTitle.localeCompare(b.sortTitle);
}

async function reconcileCollections(
  ctx: PluginContext<TmdbBoxSetsConfig>,
  options?: PluginRunOptions,
): Promise<PluginRunResult> {
  const { db, tmdb, config } = ctx;
  const minMovies = Math.max(1, config.minMovies || DEFAULT_CONFIG.minMovies);
  const now = new Date().toISOString();

  let backfilled = 0;
  let created = 0;
  let updated = 0;
  let deleted = 0;
  let itemsAdded = 0;
  let itemsRemoved = 0;

  // Optional backfill: populate tmdbCollectionId on existing movies that have a tmdbId
  if (options?.backfill && tmdb.isConfigured) {
    const missing = await db
      .select()
      .from(mediaItems)
      .where(and(eq(mediaItems.type, 'Movie'), isNotNull(mediaItems.tmdbId)));

    for (const movie of missing) {
      if (movie.tmdbCollectionId !== null || !movie.tmdbId) continue;
      const meta = await tmdb.getMovie(movie.tmdbId);
      if (meta?.collection?.id) {
        await db
          .update(mediaItems)
          .set({ tmdbCollectionId: meta.collection.id, updatedAt: now })
          .where(eq(mediaItems.id, movie.id));
        backfilled++;
      }
    }
  }

  // Group all movies that belong to a TMDB collection
  const moviesWithCollection = await db
    .select()
    .from(mediaItems)
    .where(and(eq(mediaItems.type, 'Movie'), isNotNull(mediaItems.tmdbCollectionId)));

  const grouped = new Map<number, MediaItemRow[]>();
  for (const movie of moviesWithCollection) {
    if (!movie.tmdbCollectionId) continue;
    const arr = grouped.get(movie.tmdbCollectionId) ?? [];
    arr.push(movie);
    grouped.set(movie.tmdbCollectionId, arr);
  }

  // Load existing TMDB-managed auto collections
  const existingAutoLists = await db
    .select()
    .from(customLists)
    .where(and(eq(customLists.kind, 'BoxSet'), eq(customLists.source, 'tmdb')));

  const existingByCollectionId = new Map<number, (typeof existingAutoLists)[number]>();
  for (const list of existingAutoLists) {
    if (list.tmdbCollectionId !== null) {
      existingByCollectionId.set(list.tmdbCollectionId, list);
    }
  }

  const qualifyingCollectionIds = new Set<number>();

  for (const [collectionId, movies] of grouped.entries()) {
    if (movies.length < minMovies) continue;
    qualifyingCollectionIds.add(collectionId);

    const sortedMovies = [...movies].sort(compareMoviesChronologically);
    const existingList = existingByCollectionId.get(collectionId);
    let listId: string;

    if (!existingList) {
      const colMeta = tmdb.isConfigured ? await tmdb.getCollection(collectionId) : null;
      const fallbackPoster = sortedMovies.find((m) => m.posterPath)?.posterPath ?? null;
      const fallbackBackdrop = sortedMovies.find((m) => m.backdropPath)?.backdropPath ?? null;

      listId = generateId();
      await db.insert(customLists).values({
        id: listId,
        kind: 'BoxSet',
        ownerUserId: null,
        name: colMeta?.name ?? `${sortedMovies[0]!.title} Collection`,
        overview: colMeta?.overview ?? null,
        tmdbCollectionId: collectionId,
        posterPath: colMeta?.posterPath ?? fallbackPoster,
        backdropPath: colMeta?.backdropPath ?? fallbackBackdrop,
        source: 'tmdb',
        createdAt: now,
        updatedAt: now,
      });
      created++;
    } else {
      listId = existingList.id;
      // Enrich missing metadata if TMDB is now configured
      if ((!existingList.posterPath || !existingList.overview) && tmdb.isConfigured) {
        const colMeta = await tmdb.getCollection(collectionId);
        if (colMeta) {
          await db
            .update(customLists)
            .set({
              name: colMeta.name || existingList.name,
              overview: existingList.overview ?? colMeta.overview ?? null,
              posterPath: existingList.posterPath ?? colMeta.posterPath ?? null,
              backdropPath: existingList.backdropPath ?? colMeta.backdropPath ?? null,
              updatedAt: now,
            })
            .where(eq(customLists.id, listId));
          updated++;
        }
      }
    }

    // Reconcile membership & chronological order
    const currentEntries = await db
      .select()
      .from(customListItems)
      .where(eq(customListItems.listId, listId));

    const desiredIds = new Set(sortedMovies.map((m) => m.id));
    const currentByItemId = new Map(currentEntries.map((e) => [e.itemId, e]));

    // Remove entries that no longer belong to this collection
    const toRemoveIds = currentEntries
      .filter((e) => !desiredIds.has(e.itemId))
      .map((e) => e.id);
    if (toRemoveIds.length > 0) {
      await db.delete(customListItems).where(inArray(customListItems.id, toRemoveIds));
      itemsRemoved += toRemoveIds.length;
    }

    // Add missing movies and normalize chronological positions
    for (let i = 0; i < sortedMovies.length; i++) {
      const movie = sortedMovies[i]!;
      const existingEntry = currentByItemId.get(movie.id);
      if (!existingEntry) {
        await db.insert(customListItems).values({
          id: generateId(),
          listId,
          itemId: movie.id,
          position: i,
          addedAt: now,
        });
        itemsAdded++;
      } else if (existingEntry.position !== i) {
        await db
          .update(customListItems)
          .set({ position: i })
          .where(eq(customListItems.id, existingEntry.id));
      }
    }
  }

  // Delete auto-managed collections that fell below minMovies (never touch manual collections)
  for (const list of existingAutoLists) {
    if (list.tmdbCollectionId === null || !qualifyingCollectionIds.has(list.tmdbCollectionId)) {
      await db.delete(customLists).where(eq(customLists.id, list.id));
      deleted++;
    }
  }

  return {
    pluginId: tmdbBoxSetsPlugin.id,
    ran: true,
    summary: `Collections reconciled: +${created} created, ${updated} updated, -${deleted} deleted (items +${itemsAdded}/-${itemsRemoved}, backfilled ${backfilled})`,
    stats: {
      backfilled,
      created,
      updated,
      deleted,
      itemsAdded,
      itemsRemoved,
    },
  };
}

export const tmdbBoxSetsPlugin: AirfinPlugin<TmdbBoxSetsConfig> = {
  id: 'tmdb-boxsets',
  name: 'TMDb Box Sets',
  version: '1.0.0',
  category: 'Metadata',
  description: 'Automatically groups movies into Collections using TMDb collection metadata.',
  defaultInstalled: true,
  defaultEnabled: true,
  defaultConfig: DEFAULT_CONFIG,
  configFields: [
    {
      key: 'minMovies',
      label: 'Minimum movies per collection',
      type: 'number',
      min: 1,
      max: 50,
      description: 'Only create a collection when at least this many movies in the same TMDb series exist.',
    },
  ],
  runButtonLabel: 'Run / Backfill Collections',
  normalizeConfig,
  run: (ctx, options) => reconcileCollections(ctx, options),
  hooks: {
    onSyncCompleted: (ctx) => reconcileCollections(ctx, { backfill: false }),
    onItemUpserted: async (ctx, item) => {
      if (item.type === 'Movie' && item.tmdbCollectionId) {
        await reconcileCollections(ctx, { backfill: false });
      }
    },
    onItemDeleted: async (ctx, item) => {
      if (item.type === 'Movie' && item.tmdbCollectionId) {
        await reconcileCollections(ctx, { backfill: false });
      }
    },
  },
};
