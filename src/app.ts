import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { loadRuntimeSettings, loadStorageRegistry } from './config/runtime';
import { createDb, users } from './db';
import { TmdbClient } from './media/tmdb';
import { createAdminRoutes } from './routes/admin';
import { createJellyfinRoutes } from './routes/jellyfin';
import { createWebhookRoutes } from './routes/webhooks';
import type { StorageRegistry } from './storage/registry';
import { SyncEngine } from './sync/engine';
import type { AppContext } from './types/context';
import { renderAirfinUi } from './ui/admin-ui';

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

  // Inject per-request services (merging D1 runtime settings/storages with env)
  app.use('*', async (c, next) => {
    const db = createDb(c.env.DB);
    const runtimeSettings = await loadRuntimeSettings(db, c.env);
    const storageRegistry =
      options?.storageRegistry ?? (await loadStorageRegistry(db, c.env, options?.fetchFn));
    const tmdb =
      options?.tmdbClient ??
      new TmdbClient({
        apiKey: runtimeSettings.tmdbApiKey,
        language: runtimeSettings.tmdbLanguage,
        kv: c.env.KV,
        fetchFn: options?.fetchFn,
      });
    const syncEngine = new SyncEngine(db, storageRegistry, tmdb);

    c.set('db', db);
    c.set('runtimeSettings', runtimeSettings);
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
      serverName: c.get('runtimeSettings').serverName,
    }),
  );

  // Airfin Guided Setup Wizard & Admin Console UI
  app.get('/setup', (c) => c.html(renderAirfinUi('setup')));
  app.get('/admin', (c) => c.html(renderAirfinUi('admin')));

  // Jellyfin Web static assets (auto-redirect to /setup if no users exist yet)
  const redirectTo = (location: string) =>
    new Response(null, {
      status: 302,
      headers: { Location: location },
    });

  const isUninitialized = async (db: ReturnType<typeof createDb>): Promise<boolean> => {
    const existing = await db.select({ id: users.id }).from(users).limit(1);
    return existing.length === 0;
  };

  app.get('/', async (c) => {
    if (await isUninitialized(c.get('db'))) {
      return redirectTo('/setup');
    }
    return c.env.ASSETS ? redirectTo('/web/') : c.json({ service: 'airfin', status: 'ok' });
  });
  app.on('HEAD', '/', (c) =>
    c.env.ASSETS ? redirectTo('/web/') : new Response(null, { status: 200 }),
  );
  app.get('/web', async (c) => {
    if (await isUninitialized(c.get('db'))) {
      return redirectTo('/setup');
    }
    return redirectTo('/web/');
  });
  app.on(['GET', 'HEAD'], '/web/', async (c) => {
    if (c.req.method === 'GET' && (await isUninitialized(c.get('db')))) {
      return redirectTo('/setup');
    }
    if (!c.env.ASSETS) {
      return c.json({ error: 'Jellyfin Web assets not bundled. Run `pnpm web:sync`.' }, 404);
    }
    return c.env.ASSETS.fetch(c.req.raw);
  });
  app.get('/web/ConfigurationPages', (c) => c.json([]));
  app.get('/web/configurationpages', (c) => c.json([]));
  app.on(['GET', 'HEAD'], '/web/*', async (c) => {
    if (!c.env.ASSETS) {
      return c.json({ error: 'Jellyfin Web assets not bundled. Run `pnpm web:sync`.' }, 404);
    }
    return c.env.ASSETS.fetch(c.req.raw);
  });
  app.on(['GET', 'HEAD'], '/favicon.ico', async (c) => {
    if (c.env.ASSETS) {
      const url = new URL(c.req.url);
      url.pathname = '/web/favicon.ico';
      const res = await c.env.ASSETS.fetch(new Request(url.toString(), c.req.raw));
      if (res.ok) return res;
    }
    return new Response(null, { status: 204 });
  });

  app.route('/', createAdminRoutes());
  app.route('/', createWebhookRoutes());
  app.route('/', createJellyfinRoutes());

  app.onError((err, c) => {
    console.error('[Airfin Error]', err);
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  app.notFound((c) => c.json({ error: 'Not Found' }, 404));

  // Case-insensitive routing for Jellyfin API paths (preserve case for /api/ and /web/ assets)
  const originalFetch = app.fetch.bind(app);
  app.fetch = (request, env, executionCtx) => {
    const url = new URL(request.url);
    const lowerPath = url.pathname.toLowerCase();
    if (!lowerPath.startsWith('/api/') && !lowerPath.startsWith('/web/')) {
      if (lowerPath !== url.pathname) {
        url.pathname = lowerPath;
        request = new Request(url.toString(), request);
      }
    }
    return originalFetch(request, env, executionCtx);
  };

  return app;
}
