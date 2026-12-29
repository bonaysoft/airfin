import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { getPath } from 'hono/utils/url';
import type { JellyfinDeps, JellyfinEnv, MusicGenres } from './context';
import { createDefaultPluginRegistry } from './plugins/registry';
import { createJellyfinRoutes } from './routes/jellyfin';
import { registerPluginPageRoutes } from './routes/plugin-pages';

export interface CreateJellyfinAppOptions {
  // Path the Jellyfin API is served under, such as `/jellyfin`. Every route and every URL the
  // API returns carries it. Empty serves the API at the root.
  basePath?: string;
  // Builds the dependencies for one request from the host's own context.
  resolveDeps(c: Context<JellyfinEnv>): JellyfinDeps | Promise<JellyfinDeps>;
  // Serves live TV, whose tables (`@tftt/airfin-core/schema/live-tv`) the host's database then
  // has to hold. Off by default: no live TV route is mounted and those tables are never read.
  liveTv?: boolean;
  // Registers further Jellyfin routes of the host's own, after the core's routes and behind
  // the same base path, case-insensitive matching and dependencies.
  extend?(app: Hono<JellyfinEnv>): void;
}

function normalizeBasePath(basePath: string | undefined): string {
  const trimmed = (basePath ?? '').replace(/\/+$/, '');
  if (trimmed && !trimmed.startsWith('/')) {
    throw new Error(`basePath must start with "/": ${basePath}`);
  }
  return trimmed;
}

// Creates the Jellyfin Server API. The host forwards requests to it with `app.fetch`.
export function createJellyfinApp(options: CreateJellyfinAppOptions): Hono<JellyfinEnv> {
  const basePath = normalizeBasePath(options.basePath);

  // Jellyfin clients use any casing for API paths, so routes match case-insensitively.
  const root = new Hono<JellyfinEnv>({ getPath: (req) => getPath(req).toLowerCase() });
  const app = basePath ? root.basePath(basePath.toLowerCase()) : root;

  app.use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    }),
  );

  app.use('*', async (c, next) => {
    const deps = await options.resolveDeps(c);
    c.set('basePath', basePath);
    c.set('liveTv', options.liveTv === true);
    c.set('db', deps.db);
    c.set('auth', deps.auth);
    c.set('storage', deps.storage);
    c.set('cache', deps.cache);
    c.set('tmdb', deps.tmdb);
    c.set('server', deps.server);
    c.set('fetchFn', deps.fetchFn);
    c.set('lyrics', deps.lyrics);
    const genres = deps.musicGenres;
    if (genres) {
      let loaded: Promise<MusicGenres> | undefined;
      c.set('musicGenres', () => loaded ??= typeof genres === 'function' ? genres() : Promise.resolve(genres));
    }
    c.set('artworkUrl', deps.artworkUrl);
    c.set('displayPath', deps.displayPath);
    c.set('fetchPlayTarget', deps.fetchPlayTarget);
    c.set('resolvePlaylistItems', deps.resolvePlaylistItems);
    c.set(
      'plugins',
      deps.plugins ?? createDefaultPluginRegistry({ cache: deps.cache, fetchFn: deps.fetchFn }),
    );
    await next();
  });

  registerPluginPageRoutes(app);
  app.route('/', createJellyfinRoutes({ liveTv: options.liveTv === true }));
  options.extend?.(app);

  app.onError((err, c) => {
    console.error('[Airfin Error]', err);
    return c.json({ error: err.message || 'Internal Server Error' }, 500);
  });

  app.notFound((c) => c.json({ error: 'Not Found' }, 404));

  return app;
}
