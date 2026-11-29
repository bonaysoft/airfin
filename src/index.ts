import { createApp } from './app';
import { createDb } from './db';
import { TmdbClient } from './media/tmdb';
import { StorageRegistry } from './storage/registry';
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
    const storageRegistry = StorageRegistry.fromEnv(env);
    const tmdb = new TmdbClient({
      apiKey: env.TMDB_API_KEY,
      language: env.TMDB_LANGUAGE || 'zh-CN',
      kv: env.KV,
    });
    const syncEngine = new SyncEngine(db, storageRegistry, tmdb);
    const results = await syncEngine.syncStorages();
    console.log('[Airfin Cron Sync]', JSON.stringify(results));
  },
};
