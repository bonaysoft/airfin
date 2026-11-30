import { loadSettingsMap, upsertSetting } from '../config/runtime';
import type { AppDatabase, MediaItemRow } from '../db';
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

interface StoredPluginState {
  installed?: boolean;
  enabled?: boolean;
  config?: Record<string, unknown>;
}

function settingKey(pluginId: string): string {
  return `plugin:${pluginId}`;
}

export interface PluginRuntimeDeps {
  kv?: KVNamespace;
  fetchFn?: typeof fetch;
}

export class PluginRegistry {
  private readonly plugins = new Map<string, AirfinPlugin>();
  private readonly kv?: KVNamespace;
  private readonly fetchFn: typeof fetch;

  constructor(
    initialPlugins: AirfinPlugin[] = BUILTIN_PLUGINS,
    deps?: PluginRuntimeDeps,
  ) {
    this.kv = deps?.kv;
    this.fetchFn = deps?.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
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
    settingsMap: Map<string, string>,
  ): { installed: boolean; enabled: boolean; config: Record<string, unknown> } {
    const raw = settingsMap.get(settingKey(plugin.id));
    let parsed: StoredPluginState = {};
    if (raw) {
      try {
        parsed = JSON.parse(raw) as StoredPluginState;
      } catch {
        parsed = {};
      }
    }

    const installed =
      typeof parsed.installed === 'boolean' ? parsed.installed : plugin.defaultInstalled;
    const enabled = installed
      ? typeof parsed.enabled === 'boolean'
        ? parsed.enabled
        : plugin.defaultEnabled
      : false;
    const mergedRaw = { ...plugin.defaultConfig, ...(parsed.config ?? {}) };
    const config = plugin.normalizeConfig ? plugin.normalizeConfig(mergedRaw) : mergedRaw;
    return { installed, enabled, config };
  }

  public async listStates(db: AppDatabase): Promise<PluginStateView[]> {
    const settingsMap = await loadSettingsMap(db);
    return this.getAll().map((plugin) => {
      const { installed, enabled, config } = this.resolveState(plugin, settingsMap);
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
    db: AppDatabase,
    pluginId: string,
    patch: { installed?: boolean; enabled?: boolean; config?: Record<string, unknown> },
  ): Promise<PluginStateView | null> {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) return null;

    const settingsMap = await loadSettingsMap(db);
    const current = this.resolveState(plugin, settingsMap);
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

    await upsertSetting(
      db,
      settingKey(plugin.id),
      JSON.stringify({ installed: nextInstalled, enabled: nextEnabled, config: nextConfig }),
    );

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
    db: AppDatabase,
    tmdb: TmdbClient,
    pluginId: string,
    options?: PluginRunOptions,
  ): Promise<PluginRunResult | null> {
    const plugin = this.plugins.get(pluginId);
    if (!plugin) return null;
    if (!plugin.run) {
      return { pluginId, ran: false, summary: 'Plugin does not support manual execution' };
    }

    const settingsMap = await loadSettingsMap(db);
    const { config } = this.resolveState(plugin, settingsMap);
    return plugin.run(
      { db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config },
      options,
    );
  }

  public async dispatchSyncCompleted(
    db: AppDatabase,
    tmdb: TmdbClient,
    summary?: SyncCompletedEvent,
  ): Promise<PluginRunResult[]> {
    const settingsMap = await loadSettingsMap(db);
    const results: PluginRunResult[] = [];
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onSyncCompleted;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, settingsMap);
      if (!enabled) continue;
      try {
        const res = await hook(
          { db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config },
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
    db: AppDatabase,
    tmdb: TmdbClient,
    item: MediaItemRow,
  ): Promise<void> {
    const settingsMap = await loadSettingsMap(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onItemUpserted;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, settingsMap);
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config }, item);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onItemUpserted failed:`, err);
      }
    }
  }

  public async dispatchItemDeleted(
    db: AppDatabase,
    tmdb: TmdbClient,
    item: MediaItemRow,
  ): Promise<void> {
    const settingsMap = await loadSettingsMap(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onItemDeleted;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, settingsMap);
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config }, item);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onItemDeleted failed:`, err);
      }
    }
  }

  public async dispatchPlaybackStarted(
    db: AppDatabase,
    tmdb: TmdbClient,
    event: PlaybackPluginEvent,
  ): Promise<void> {
    const settingsMap = await loadSettingsMap(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onPlaybackStarted;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, settingsMap);
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config }, event);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onPlaybackStarted failed:`, err);
      }
    }
  }

  public async dispatchPlaybackStopped(
    db: AppDatabase,
    tmdb: TmdbClient,
    event: PlaybackPluginEvent,
  ): Promise<void> {
    const settingsMap = await loadSettingsMap(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onPlaybackStopped;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, settingsMap);
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config }, event);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onPlaybackStopped failed:`, err);
      }
    }
  }

  public async dispatchItemPlayed(
    db: AppDatabase,
    tmdb: TmdbClient,
    event: PlaybackPluginEvent,
  ): Promise<void> {
    const settingsMap = await loadSettingsMap(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.onItemPlayed;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, settingsMap);
      if (!enabled) continue;
      try {
        await hook({ db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config }, event);
      } catch (err) {
        console.error(`[Plugin:${plugin.id}] onItemPlayed failed:`, err);
      }
    }
  }

  public async resolvePluginImageUrl(
    db: AppDatabase,
    tmdb: TmdbClient,
    item: MediaItemRow,
    imageType: string,
  ): Promise<string | null> {
    const settingsMap = await loadSettingsMap(db);
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.resolveImageUrl;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, settingsMap);
      if (!enabled) continue;
      try {
        const url = await hook(
          { db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config },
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
    db: AppDatabase,
    tmdb: TmdbClient,
    item: MediaItemRow,
  ): Promise<MediaSegmentDto[]> {
    const settingsMap = await loadSettingsMap(db);
    const allSegments: MediaSegmentDto[] = [];
    for (const plugin of this.plugins.values()) {
      const hook = plugin.hooks?.getMediaSegments;
      if (!hook) continue;
      const { enabled, config } = this.resolveState(plugin, settingsMap);
      if (!enabled) continue;
      try {
        const segs = await hook({ db, tmdb, kv: this.kv, fetchFn: this.fetchFn, config }, item);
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

export function createDefaultPluginRegistry(deps?: PluginRuntimeDeps): PluginRegistry {
  return new PluginRegistry(BUILTIN_PLUGINS, deps);
}
