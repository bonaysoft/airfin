import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { generateId } from '../ids';
import { EXTERNAL_ID_PROVIDERS, heldItem, loadExternalIds } from '../items';
import { customLists, mediaItems, type MediaItemRow } from '../schema';
import { reconcileListEntries } from './list-entries';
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
  const now = Date.now();

  let backfilled = 0;
  let created = 0;
  let updated = 0;
  let deleted = 0;
  let itemsAdded = 0;
  let itemsRemoved = 0;

  // Optional backfill: populate tmdbCollectionId on existing movies that have a TMDB id
  if (options?.backfill && tmdb.isConfigured) {
    const missing = await db
      .select()
      .from(mediaItems)
      .where(and(heldItem, eq(mediaItems.type, 'Movie'), isNull(mediaItems.tmdbCollectionId)));
    const externalIds = await loadExternalIds(
      db,
      missing.map((movie) => movie.id),
    );

    for (const movie of missing) {
      const tmdbId = externalIds
        .get(movie.id)
        ?.find((id) => id.provider === EXTERNAL_ID_PROVIDERS.tmdbMovie)?.externalId;
      if (!tmdbId) continue;
      const meta = await tmdb.getMovie(Number(tmdbId));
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
    .where(and(heldItem, eq(mediaItems.type, 'Movie'), isNotNull(mediaItems.tmdbCollectionId)));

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
    .where(
      and(
        eq(customLists.kind, 'BoxSet'),
        eq(customLists.source, 'tmdb'),
        isNull(customLists.deletedAt),
      ),
    );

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
      const fallbackPoster = sortedMovies.find((m) => m.details.posterPath)?.details.posterPath;
      const fallbackBackdrop = sortedMovies.find((m) => m.details.backdropPath)?.details.backdropPath;

      listId = generateId();
      await db.insert(customLists).values({
        id: listId,
        kind: 'BoxSet',
        ownerUserId: null,
        name: colMeta?.name ?? `${sortedMovies[0]!.title} Collection`,
        tmdbCollectionId: collectionId,
        details: {
          overview: colMeta?.overview ?? undefined,
          posterPath: colMeta?.posterPath ?? fallbackPoster,
          backdropPath: colMeta?.backdropPath ?? fallbackBackdrop,
        },
        source: 'tmdb',
        createdAt: now,
        updatedAt: now,
      });
      created++;
    } else {
      listId = existingList.id;
      // Enrich missing metadata if TMDB is now configured
      if ((!existingList.details.posterPath || !existingList.details.overview) && tmdb.isConfigured) {
        const colMeta = await tmdb.getCollection(collectionId);
        if (colMeta) {
          await db
            .update(customLists)
            .set({
              name: colMeta.name || existingList.name,
              details: {
                overview: existingList.details.overview ?? colMeta.overview ?? undefined,
                posterPath: existingList.details.posterPath ?? colMeta.posterPath ?? undefined,
                backdropPath: existingList.details.backdropPath ?? colMeta.backdropPath ?? undefined,
              },
              updatedAt: now,
            })
            .where(eq(customLists.id, listId));
          updated++;
        }
      }
    }

    const { added, removed } = await reconcileListEntries(
      db,
      listId,
      sortedMovies.map((m) => m.id),
    );
    itemsAdded += added;
    itemsRemoved += removed;
  }

  // Delete auto-managed collections that fell below minMovies (never touch manual collections)
  for (const list of existingAutoLists) {
    if (list.tmdbCollectionId === null || !qualifyingCollectionIds.has(list.tmdbCollectionId)) {
      await db
        .update(customLists)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(customLists.id, list.id));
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
