import { syncAllLiveTv } from '@tftt/airfin-core';
import { createApp } from './app';
import { createServices } from './services';
import type { Env } from './types/env';

const app = createApp();
const LIVE_TV_CRON_INTERVAL_MS = 6 * 60 * 60 * 1000;

export default {
  fetch: app.fetch,

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const { db, syncEngine } = await createServices(env);
    const results = await syncEngine.syncStorages();
    const liveTvResults = await syncAllLiveTv(db, undefined, {
      minIntervalMs: LIVE_TV_CRON_INTERVAL_MS,
    });
    console.log('[Airfin Cron Sync]', JSON.stringify({ results, liveTvResults }));
  },
};
