import { createJellyfinApp } from '@tftt/airfin-core';
import { createAuthAdapter } from './auth';
import { kvCache } from './kv-cache';
import { createJellyfinHostRoutes } from './routes/jellyfin-host';
import { createServices, type ServiceOptions } from './services';
import type { Env } from './types/env';

const DEFAULT_SERVER_ID = 'airfin-server-0001';

// The standalone server serves the Jellyfin API at the root, backed by its own users and storages.
export function createStandaloneJellyfin(options?: ServiceOptions) {
  return createJellyfinApp({
    resolveDeps: async (c) => {
      const env = c.env as Env;
      const services = await createServices(env, options);
      return {
        db: services.db,
        auth: createAuthAdapter(services.db),
        storage: services.storageRegistry,
        cache: kvCache(env.KV),
        tmdb: services.tmdb,
        server: {
          id: env.SERVER_ID || DEFAULT_SERVER_ID,
          name: services.settings.serverName,
          language: services.settings.tmdbLanguage,
        },
        fetchFn: options?.fetchFn,
      };
    },
    liveTv: true,
    extend: (app) => {
      app.route('/', createJellyfinHostRoutes(options));
    },
  });
}
