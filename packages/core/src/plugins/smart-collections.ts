import { and, eq, inArray } from 'drizzle-orm';
import { heldItem } from '../items';
import { customLists, mediaItems, type MediaItemRow } from '../schema';
import { reconcileListEntries } from './list-entries';
import type { AirfinPlugin, PluginContext, PluginRunResult } from './types';

export interface SmartCollectionsConfig extends Record<string, unknown> {
  enableTopRated: boolean;
  minRating: number;
  enableRecentAdded: boolean;
  recentDays: number;
  genres: string; // comma-separated genre names, e.g. "动画,科幻"
}

const DEFAULT_CONFIG: SmartCollectionsConfig = {
  enableTopRated: true,
  minRating: 8.0,
  enableRecentAdded: true,
  recentDays: 30,
  genres: '',
};

function normalizeConfig(raw: unknown): SmartCollectionsConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const minRating = Number(obj['minRating']);
  const recentDays = Number(obj['recentDays']);
  return {
    enableTopRated:
      typeof obj['enableTopRated'] === 'boolean'
        ? obj['enableTopRated']
        : DEFAULT_CONFIG.enableTopRated,
    minRating:
      Number.isFinite(minRating) && minRating >= 1 && minRating <= 10
        ? Number(minRating.toFixed(1))
        : DEFAULT_CONFIG.minRating,
    enableRecentAdded:
      typeof obj['enableRecentAdded'] === 'boolean'
        ? obj['enableRecentAdded']
        : DEFAULT_CONFIG.enableRecentAdded,
    recentDays:
      Number.isFinite(recentDays) && recentDays >= 1 && recentDays <= 365
        ? Math.floor(recentDays)
        : DEFAULT_CONFIG.recentDays,
    genres: typeof obj['genres'] === 'string' ? obj['genres'].trim() : DEFAULT_CONFIG.genres,
  };
}

interface SmartRuleBucket {
  id: string;
  name: string;
  overview: string;
  items: MediaItemRow[];
}

async function reconcileSmartCollections(
  ctx: PluginContext<SmartCollectionsConfig>,
): Promise<PluginRunResult> {
  const { db, config } = ctx;
  const now = Date.now();

  const allTopItems = await db
    .select()
    .from(mediaItems)
    .where(and(heldItem, inArray(mediaItems.type, ['Movie', 'Series'])));

  const buckets: SmartRuleBucket[] = [];

  if (config.enableTopRated) {
    const matched = allTopItems
      .filter((item) => (item.communityRating ?? 0) >= config.minRating)
      .sort((a, b) => (b.communityRating ?? 0) - (a.communityRating ?? 0));
    if (matched.length > 0) {
      buckets.push({
        id: 'smart-top-rated',
        name: `高分精选 (≥ ${config.minRating})`,
        overview: `自动聚合评分 ≥ ${config.minRating} 的高分影视作品。`,
        items: matched,
      });
    }
  }

  if (config.enableRecentAdded) {
    const cutoffMs = now - config.recentDays * 86_400_000;
    const matched = allTopItems
      .filter((item) => item.addedAt !== null && item.addedAt >= cutoffMs)
      .sort((a, b) => b.addedAt! - a.addedAt!);
    if (matched.length > 0) {
      buckets.push({
        id: 'smart-recent-added',
        name: `最近入库 (${config.recentDays} 天内)`,
        overview: `自动聚合最近 ${config.recentDays} 天内新增入库的影视作品。`,
        items: matched,
      });
    }
  }

  const genreNames = config.genres
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const genre of genreNames) {
    const lower = genre.toLowerCase();
    const matched = allTopItems
      .filter((item) => (item.details.genres ?? []).some((g) => g.toLowerCase() === lower))
      .sort((a, b) => (b.communityRating ?? 0) - (a.communityRating ?? 0));
    if (matched.length > 0) {
      buckets.push({
        id: `smart-genre-${encodeURIComponent(lower)}`,
        name: `类型合集 · ${genre}`,
        overview: `自动聚合类型为「${genre}」的影视作品。`,
        items: matched,
      });
    }
  }

  // Smart lists keep a fixed id per rule, so a tombstone is revived when its rule applies again.
  const existingSmartLists = await db
    .select()
    .from(customLists)
    .where(and(eq(customLists.kind, 'BoxSet'), eq(customLists.source, 'smart')));

  const existingById = new Map(existingSmartLists.map((l) => [l.id, l]));
  const desiredIds = new Set(buckets.map((b) => b.id));

  let created = 0;
  let updated = 0;
  let deleted = 0;

  for (const bucket of buckets) {
    const existing = existingById.get(bucket.id);
    const posterPath = bucket.items.find((i) => i.details.posterPath)?.details.posterPath;
    const backdropPath = bucket.items.find((i) => i.details.backdropPath)?.details.backdropPath;

    if (!existing) {
      await db.insert(customLists).values({
        id: bucket.id,
        kind: 'BoxSet',
        ownerUserId: null,
        name: bucket.name,
        tmdbCollectionId: null,
        details: { overview: bucket.overview, posterPath, backdropPath },
        source: 'smart',
        createdAt: now,
        updatedAt: now,
      });
      created++;
    } else {
      await db
        .update(customLists)
        .set({
          name: bucket.name,
          details: {
            overview: bucket.overview,
            posterPath: existing.details.posterPath ?? posterPath,
            backdropPath: existing.details.backdropPath ?? backdropPath,
          },
          updatedAt: now,
          deletedAt: null,
        })
        .where(eq(customLists.id, bucket.id));
      updated++;
    }

    await reconcileListEntries(
      db,
      bucket.id,
      bucket.items.map((item) => item.id),
    );
  }

  for (const list of existingSmartLists) {
    if (!desiredIds.has(list.id) && list.deletedAt === null) {
      await db
        .update(customLists)
        .set({ deletedAt: now, updatedAt: now })
        .where(eq(customLists.id, list.id));
      deleted++;
    }
  }

  return {
    pluginId: smartCollectionsPlugin.id,
    ran: true,
    summary: `Smart collections reconciled: +${created} created, ${updated} updated, -${deleted} deleted`,
    stats: { created, updated, deleted },
  };
}

export const smartCollectionsPlugin: AirfinPlugin<SmartCollectionsConfig> = {
  id: 'smart-collections',
  name: 'Smart Collections',
  version: '1.0.0',
  category: 'Metadata',
  description:
    'Automatically builds dynamic Collections by rating, recently added window, and custom genres.',
  defaultInstalled: false,
  defaultEnabled: true,
  defaultConfig: DEFAULT_CONFIG,
  configFields: [
    {
      key: 'enableTopRated',
      label: 'Enable Top Rated collection',
      type: 'boolean',
    },
    {
      key: 'minRating',
      label: 'Minimum rating (1.0 - 10.0)',
      type: 'number',
      min: 1,
      max: 10,
      step: 0.1,
    },
    {
      key: 'enableRecentAdded',
      label: 'Enable Recently Added collection',
      type: 'boolean',
    },
    {
      key: 'recentDays',
      label: 'Recently added window (days)',
      type: 'number',
      min: 1,
      max: 365,
    },
    {
      key: 'genres',
      label: 'Auto-collection genres (comma-separated)',
      type: 'text',
      placeholder: '动画, 科幻, 剧情',
      description: 'Creates a smart collection for each listed genre name.',
    },
  ],
  runButtonLabel: 'Rebuild Smart Collections',
  normalizeConfig,
  run: (ctx) => reconcileSmartCollections(ctx),
  hooks: {
    onSyncCompleted: (ctx) => reconcileSmartCollections(ctx),
  },
};
