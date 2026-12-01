import { syncAllLiveTv } from '@bonaysoft/airfin-core';
import { createApp } from './app';
import { createServices } from './services';
import type { Env } from './types/env';

const app = createApp();

export default {
  fetch: app.fetch,

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const { db, syncEngine } = await createServices(env);
    const results = await syncEngine.syncStorages();
    const liveTvResults = await syncAllLiveTv(db);
    console.log('[Airfin Cron Sync]', JSON.stringify({ results, liveTvResults }));
  },
};
