import { createApp } from './app';
import { loadRuntimeSettings, loadStorageRegistry } from './config/runtime';
import { createDb } from './db';
import { syncAllLiveTv } from './livetv/service';
import { TmdbClient } from './media/tmdb';
import { createDefaultPluginRegistry } from './plugins';
import { SyncEngine } from './sync/engine';
import type { Env } from './types/env';

const app = createApp();

export default {
  fetch: app.fetch,

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const db = createDb(env.DB);
    const settings = await loadRuntimeSettings(db, env);
    const storageRegistry = await loadStorageRegistry(db, env);
    const tmdb = new TmdbClient({
      apiKey: settings.tmdbApiKey,
      language: settings.tmdbLanguage,
      kv: env.KV,
    });
    const plugins = createDefaultPluginRegistry({ kv: env.KV });
    const syncEngine = new SyncEngine(db, storageRegistry, tmdb, plugins);
    const results = await syncEngine.syncStorages();
    const liveTvResults = await syncAllLiveTv(db);
    console.log('[Airfin Cron Sync]', JSON.stringify({ results, liveTvResults }));
  },
};
