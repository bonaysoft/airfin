import type { Hono as HonoType } from 'hono';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { getPath } from 'hono/utils/url';
import { type AppDatabase, users } from './db';
import { createStandaloneJellyfin } from './jellyfin';
import { createAdminRoutes } from './routes/admin';
import { createWebhookRoutes } from './routes/webhooks';
import { createServices, type ServiceOptions } from './services';
import type { AppContext } from './types/context';
import type { Env } from './types/env';
import { renderAirfinUi } from './ui/admin-ui';

export type CreateAppOptions = ServiceOptions;

// Paths the standalone server answers itself; everything else is the Jellyfin API.
function isServerPath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  if (p === '/web/configurationpages' || p === '/web/configurationpage') return false;
  return (
    p === '/' ||
    p === '/health' ||
    p === '/setup' ||
    p === '/admin' ||
    p === '/favicon.ico' ||
    p === '/web' ||
    p.startsWith('/web/') ||
    p.startsWith('/api/')
  );
}

function createServerApp(options?: CreateAppOptions): HonoType<AppContext> {
  // Paths other than the admin API and the bundled web client match case-insensitively.
  const app = new Hono<AppContext>({
    getPath: (req) => {
      const path = getPath(req);
      const lower = path.toLowerCase();
      return lower.startsWith('/api/') || lower.startsWith('/web/') ? path : lower;
    },
  });

  app.use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );

  app.use('*', async (c, next) => {
    const services = await createServices(c.env, options);
    c.set('db', services.db);
    c.set('runtimeSettings', services.settings);
    c.set('storageRegistry', services.storageRegistry);
    c.set('tmdb', services.tmdb);
    c.set('plugins', services.plugins);
    c.set('catalog', services.catalog);
    c.set('syncEngine', services.syncEngine);
    c.set('fetchFn', options?.fetchFn);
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

  const isUninitialized = async (db: AppDatabase): Promise<boolean> => {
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
  app.on(['GET', 'HEAD'], ['/web/', '/web/index.html'], async (c) => {
    if (c.req.method === 'GET' && (await isUninitialized(c.get('db')))) {
      return redirectTo('/setup');
    }
    if (!c.env.ASSETS) {
      return c.json({ error: 'Jellyfin Web assets not bundled. Run `pnpm web:sync`.' }, 404);
    }
    return c.env.ASSETS.fetch(c.req.raw);
  });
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

  app.onError((err, c) => {
    console.error('[Airfin Error]', err);
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  app.notFound((c) => c.json({ error: 'Not Found' }, 404));

  return app;
}

export function createApp(options?: CreateAppOptions) {
  const server = createServerApp(options);
  const jellyfin = createStandaloneJellyfin(options);
  return {
    fetch(request: Request, env: Env, ctx?: ExecutionContext): Response | Promise<Response> {
      const target = isServerPath(new URL(request.url).pathname) ? server : jellyfin;
      return target.fetch(request, env, ctx);
    },
  };
}
