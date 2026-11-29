import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createDb } from './db';
import { TmdbClient } from './media/tmdb';
import { createAdminRoutes } from './routes/admin';
import { createJellyfinRoutes } from './routes/jellyfin';
import { createWebhookRoutes } from './routes/webhooks';
import { StorageRegistry } from './storage/registry';
import { SyncEngine } from './sync/engine';
import type { AppContext } from './types/context';

export interface CreateAppOptions {
  storageRegistry?: StorageRegistry;
  tmdbClient?: TmdbClient;
  fetchFn?: typeof fetch;
}

export function createApp(options?: CreateAppOptions): Hono<AppContext> {
  const app = new Hono<AppContext>();

  app.use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Content-Type',
        'Authorization',
        'X-Emby-Authorization',
        'X-Emby-Token',
        'X-MediaBrowser-Token',
        'X-Admin-Token',
        'X-Webhook-Secret',
        'X-HolyArrs-Signature',
        'X-Hub-Signature-256',
        'X-Api-Key',
      ],
    }),
  );

  // Inject per-request services
  app.use('*', async (c, next) => {
    const db = createDb(c.env.DB);
    const storageRegistry =
      options?.storageRegistry ?? StorageRegistry.fromEnv(c.env, options?.fetchFn);
    const tmdb =
      options?.tmdbClient ??
      new TmdbClient({
        apiKey: c.env.TMDB_API_KEY,
        language: c.env.TMDB_LANGUAGE || 'zh-CN',
        kv: c.env.KV,
        fetchFn: options?.fetchFn,
      });
    const syncEngine = new SyncEngine(db, storageRegistry, tmdb);

    c.set('db', db);
    c.set('storageRegistry', storageRegistry);
    c.set('tmdb', tmdb);
    c.set('syncEngine', syncEngine);

    await next();
  });

  // Health check
  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      service: 'airfin',
      serverName: c.env.SERVER_NAME || 'Airfin',
    }),
  );

  app.route('/', createAdminRoutes());
  app.route('/', createWebhookRoutes());
  app.route('/', createJellyfinRoutes());

  app.onError((err, c) => {
    console.error('[Airfin Error]', err);
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  app.notFound((c) => c.json({ error: 'Not Found' }, 404));

  // Case-insensitive routing for Jellyfin API paths (non-/api/ routes)
  const originalFetch = app.fetch.bind(app);
  app.fetch = (request, env, executionCtx) => {
    const url = new URL(request.url);
    if (!url.pathname.toLowerCase().startsWith('/api/')) {
      const lowerPath = url.pathname.toLowerCase();
      if (lowerPath !== url.pathname) {
        url.pathname = lowerPath;
        request = new Request(url.toString(), request);
      }
    }
    return originalFetch(request, env, executionCtx);
  };

  return app;
}
