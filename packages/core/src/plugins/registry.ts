import { isNull } from 'drizzle-orm';
import type { CacheStore } from '../cache';
import type { JellyfinDatabase } from '../db';
import { plugins as pluginsTable, type MediaItemRow, type PluginRow } from '../schema';
import type { TmdbClient } from '../media/tmdb';
import { fanartTvPlugin } from './fanart-tv';
import { introSkipperPlugin } from './intro-skipper';
import { playbackReportingPlugin } from './playback-reporting';
import { smartCollectionsPlugin } from './smart-collections';
import { tmdbBoxSetsPlugin } from './tmdb-boxsets';
import { traktScrobblePlugin } from './trakt-scrobble';
import type {
  AirfinPlugin,
  MediaSegmentDto,
  PlaybackPluginEvent,
  PluginRunOptions,
  PluginRunResult,
  PluginStateView,
  SyncCompletedEvent,
} from './types';
import { webhookNotificationsPlugin } from './webhook-notifications';

export interface PluginRuntimeDeps {
  cache: CacheStore;
  fetchFn?: typeof fetch;
}

async function loadPluginRows(db: JellyfinDatabase): Promise<Map<string, PluginRow>> {
  const rows = await db.select().from(pluginsTable).where(isNull(pluginsTable.deletedAt));
  return new Map(rows.map((r) => [r.pluginId, r]));
}

export class PluginRegistry {
  private readonly plugins = new Map<string, AirfinPlugin>();
  private readonly cache: CacheStore;
  private readonly fetchFn: typeof fetch;

  constructor(
    initialPlugins: AirfinPlugin[] = BUILTIN_PLUGINS,
    deps: PluginRuntimeDeps,
  ) {
    this.cache = deps.cache;
    this.fetchFn = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    for (const p of initialPlugins) {
      this.register(p);
    }
  }

  public register(plugin: AirfinPlugin): void {
    this.plugins.set(plugin.id, plugin);
  }

  public get(pluginId: string): AirfinPlugin | undefined {
    return this.plugins.get(pluginId);
  }

  public getAll(): AirfinPlugin[] {
    return Array.from(this.plugins.values());
  }

  private resolveState(
    plugin: AirfinPlugin,
    row: PluginRow | undefined,
  ): { installed: boolean; enabled: boolean; config: Record<string, unknown> } {
    const storedConfig = row?.configJson
      ? (JSON.parse(row.configJson) as Record<string, unknown>)
      : {};
    const installed = row?.isInstalled ?? plugin.defaultInstalled;
    const enabled = installed ? (row?.isEnabled ?? plugin.defaultEnabled) : false;
    const mergedRaw = { ...plugin.defaultConfig, ...storedConfig };
    const config = plugin.normalizeConfig ? plugin.normalizeConfig(mergedRaw) : mergedRaw;
    return { installed, enabled, config };
  }

  public async listStates(db: JellyfinDatabase): Promise<PluginStateView[]> {
    const rows = await loadPluginRows(db);
    return this.getAll().map((plugin) => {
      const { installed, enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      return {
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        category: plugin.category,
        description: plugin.description,
        installed,
        enabled,
        config,
        defaultConfig: plugin.defaultConfig,
        configFields: plugin.configFields ?? [],
        canRun: typeof plugin.run === 'function',
        runButtonLabel: plugin.runButtonLabel,
      };
    });
  }

  public async updateState(
    db: JellyfinDatabase,
    pluginId: string,
    patch: { installed?: boolean; enabled?: boolean; config?: Record<string, unknown> },
  ): Promise<PluginStateView | null> {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) return null;

    const rows = await loadPluginRows(db);
    const current = this.resolveState(plugin, rows.get(plugin.id));
    const nextInstalled =
      typeof patch.installed === 'boolean' ? patch.installed : current.installed;
    const nextEnabled = nextInstalled
      ? typeof patch.enabled === 'boolean'
        ? patch.enabled
        : current.enabled
      : false;
    const mergedRaw = nextInstalled
      ? { ...current.config, ...(patch.config ?? {}) }
      : { ...plugin.defaultConfig };
    const nextConfig = plugin.normalizeConfig ? plugin.normalizeConfig(mergedRaw) : mergedRaw;

    const now = Date.now();
    const state = {
      isInstalled: nextInstalled,
      isEnabled: nextEnabled,
      configJson: JSON.stringify(nextConfig),
      updatedAt: now,
      deletedAt: null,
    };
    await db
      .insert(pluginsTable)
      .values({ pluginId: plugin.id, createdAt: now, ...state })
      .onConflictDoUpdate({ target: pluginsTable.pluginId, set: state });

    return {
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      category: plugin.category,
      description: plugin.description,
      installed: nextInstalled,
      enabled: nextEnabled,
      config: nextConfig,
      defaultConfig: plugin.defaultConfig,
      configFields: plugin.configFields ?? [],
      canRun: typeof plugin.run === 'function',
      runButtonLabel: plugin.runButtonLabel,
    };
  }

  public async runPlugin(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    pluginId: string,
    options?: PluginRunOptions,
  ): Promise<PluginRunResult | null> {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) return null;
    if (!plugin.run) {
      return { pluginId, ran: false, summary: 'Plugin does not support manual execution' };
    }

    const rows = await loadPluginRows(db);
    const { config } = this.resolveState(plugin, rows.get(plugin.id));
    return plugin.run(
      { db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config },
      options,
    );
  }

  public async dispatchSyncCompleted(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    summary?: SyncCompletedEvent,
  ): Promise<PluginRunResult[]> {
    const rows = await loadPluginRows(db);
    const results: PluginRunResult[] = [];
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onSyncCompleted;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      if (!enabled) continue;
      try {
        const res = await hook(
          { db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config },
          summary,
        );
        if (res) results.push(res);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onSyncCompleted failed:`, err);
      }
    }
    return results;
  }

  public async dispatchItemUpserted(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    item: MediaItemRow,
  ): Promise<void> {
    const rows = await loadPluginRows(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onItemUpserted;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config }, item);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onItemUpserted failed:`, err);
      }
    }
  }

  public async dispatchItemDeleted(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    item: MediaItemRow,
  ): Promise<void> {
    const rows = await loadPluginRows(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onItemDeleted;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config }, item);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onItemDeleted failed:`, err);
      }
    }
  }

  public async dispatchPlaybackStarted(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    event: PlaybackPluginEvent,
  ): Promise<void> {
    const rows = await loadPluginRows(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onPlaybackStarted;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config }, event);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onPlaybackStarted failed:`, err);
      }
    }
  }

  public async dispatchPlaybackStopped(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    event: PlaybackPluginEvent,
  ): Promise<void> {
    const rows = await loadPluginRows(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onPlaybackStopped;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config }, event);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onPlaybackStopped failed:`, err);
      }
    }
  }

  public async dispatchItemPlayed(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    event: PlaybackPluginEvent,
  ): Promise<void> {
    const rows = await loadPluginRows(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onItemPlayed;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config }, event);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onItemPlayed failed:`, err);
      }
    }
  }

  public async resolvePluginImageUrl(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    item: MediaItemRow,
    imageType: string,
  ): Promise<string | null> {
    const rows = await loadPluginRows(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.resolveImageUrl;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      if (!enabled) continue;
      try {
        const url = await hook(
          { db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config },
          item,
          imageType,
        );
        if (url) return url;
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] resolveImageUrl failed:`, err);
      }
    }
    return null;
  }

  public async getPluginMediaSegments(
    db: JellyfinDatabase,
    tmdb: TmdbClient,
    item: MediaItemRow,
  ): Promise<MediaSegmentDto[]> {
    const rows = await loadPluginRows(db);
    const allSegments: MediaSegmentDto[] = [];
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.getMediaSegments;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, rows.get(plugin.id));
      if (!enabled) continue;
      try {
        const segs = await hook({ db, tmdb, cache: this.cache, fetchFn: this.fetchFn, config }, item);
        if (segs.length > 0) allSegments.push(...segs);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] getMediaSegments failed:`, err);
      }
    }
    return allSegments;
  }
}

export const BUILTIN_PLUGINS: AirfinPlugin[] = [
  tmdbBoxSetsPlugin,
  smartCollectionsPlugin,
  webhookNotificationsPlugin,
  fanartTvPlugin,
  traktScrobblePlugin,
  playbackReportingPlugin,
  introSkipperPlugin,
];

export function createDefaultPluginRegistry(deps: PluginRuntimeDeps): PluginRegistry {
  return new PluginRegistry(BUILTIN_PLUGINS, deps);
}
