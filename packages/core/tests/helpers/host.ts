import { DatabaseSync } from 'node:sqlite';
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/d1';
import { createJellyfinApp } from '../../src/app';
import { MemoryCache } from '../../src/cache';
import { MediaCatalog } from '../../src/catalog';
import type { AuthAdapter, JellyfinUser } from '../../src/context';
import { TmdbClient } from '../../src/media/tmdb';
import { createDefaultPluginRegistry } from '../../src/plugins/registry';
import * as schema from '../../src/schema';
import type { StorageProvider, StorageRegistry } from '../../src/storage';
import { createSqliteD1 } from './d1';

export const HOST_USER: JellyfinUser = {
  id: 'host-user-1',
  name: 'alice',
  isAdmin: false,
  allowedLibraryIds: null,
};
export const HOST_PASSWORD = 'alice-password';
export const HOST_TOKEN = 'host-session-token';

// A host that keeps one user and one session in memory.
function createFakeAuth(): AuthAdapter {
  return {
    async authenticateByName({ username, password }) {
      if (username !== HOST_USER.name || password !== HOST_PASSWORD) return null;
      return { user: HOST_USER, accessToken: HOST_TOKEN };
    },
    async authenticateToken(token) {
      return token === HOST_TOKEN ? HOST_USER : null;
    },
    async getUser(userId) {
      return userId === HOST_USER.id ? HOST_USER : null;
    },
    async listUsers() {
      return [HOST_USER];
    },
  };
}

// A storage whose files play from a CDN by redirect.
function createFakeStorage(storageId: string): StorageRegistry {
  const provider: StorageProvider = {
    storageId,
    async getPlayTarget(remoteId) {
      return { mode: 'redirect', url: `https://cdn.example.test/${storageId}/${remoteId}` };
    },
    async readSmallFile() {
      return '1\n00:00:01,000 --> 00:00:02,000\nhello\n';
    },
  };
  return { get: (id) => (id === storageId ? provider : undefined) };
}

async function createSchema(sqlite: DatabaseSync): Promise<void> {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema as Record<string, unknown>);
  for (const statement of await generateSQLiteMigration(empty, current)) {
    sqlite.exec(statement);
  }
}

export async function createHost(options: { basePath: string; tmdbFetch?: typeof fetch }) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  await createSchema(sqlite);

  const db = drizzle(createSqliteD1(sqlite));
  const cache = new MemoryCache();
  const tmdbCalls: string[] = [];
  const tmdbFetch: typeof fetch = async (input, init) => {
    tmdbCalls.push(String(input));
    if (options.tmdbFetch) return options.tmdbFetch(input, init);
    throw new Error(`Unexpected TMDB request: ${String(input)}`);
  };
  const tmdb = new TmdbClient({ apiKey: 'tmdb-test-key', cache, fetchFn: tmdbFetch });
  const storage = createFakeStorage('host-drive');
  const auth = createFakeAuth();

  const app = createJellyfinApp({
    basePath: options.basePath,
    resolveDeps: () => ({
      db,
      auth,
      storage,
      cache,
      tmdb,
      server: { id: 'host-server-id', name: 'Host Jellyfin', language: 'zh-CN' },
    }),
  });
  const catalog = new MediaCatalog(db, tmdb, createDefaultPluginRegistry({ cache }));

  const now = new Date().toISOString();
  const addLibrary = async (id: string, collectionType: 'movies' | 'tvshows') => {
    await db.insert(schema.libraries).values({
      id,
      name: id,
      collectionType,
      storageId: 'host-drive',
      rootFolderId: 'root',
      createdAt: now,
      updatedAt: now,
    });
  };

  const req = (path: string, init?: RequestInit) =>
    app.fetch(new Request(`http://host.test${path}`, init));
  const authed = (path: string, init?: RequestInit) =>
    req(path, {
      ...init,
      headers: { ...(init?.headers ?? {}), 'X-Emby-Token': HOST_TOKEN },
    });

  return { app, db, catalog, addLibrary, req, authed, tmdbCalls };
}
