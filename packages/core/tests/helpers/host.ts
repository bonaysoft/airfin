import type { LyricsProvider } from '../../src/lyrics';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from 'drizzle-kit/api';
import { drizzle } from 'drizzle-orm/d1';
import { createJellyfinApp } from '../../src/app';
import { MemoryCache } from '../../src/cache';
import { MediaCatalog } from '../../src/catalog';
import type { AuthAdapter, JellyfinDeps, JellyfinUser } from '../../src/context';
import { TmdbClient } from '../../src/media/tmdb';
import { PluginRegistry, createDefaultPluginRegistry } from '../../src/plugins/registry';
import * as liveTvSchema from '../../src/livetv/schema';
import * as schema from '../../src/schema';
import type { PlayTarget, StorageProvider, StorageRegistry } from '../../src/storage';
import { createSqliteD1 } from './d1';

// A Better Auth style id: 32 mixed-case base62 chars, not a Guid.
export const HOST_USER: JellyfinUser = {
  id: 'Xq7LbN2pR9sKdT4vW1yZ0aBcEfGhJmUo',
  name: 'alice',
  isAdmin: false,
  allowedLibraryIds: null,
};
export const HOST_PASSWORD = 'alice-password';
export const HOST_TOKEN = 'host-session-token';

// The id a Jellyfin client sees for a non-Guid host id: the first 16 bytes of its SHA-256.
export function wireUserId(hostId: string): string {
  return createHash('sha256').update(hostId).digest('hex').slice(0, 32);
}

export interface HostAccount {
  user: JellyfinUser;
  password: string;
  token: string;
}

const DEFAULT_ACCOUNTS: HostAccount[] = [
  { user: HOST_USER, password: HOST_PASSWORD, token: HOST_TOKEN },
];

// A host that keeps its users and their sessions in memory.
function createFakeAuth(accounts: HostAccount[]): AuthAdapter {
  return {
    async authenticateByName({ username, password }) {
      const account = accounts.find((a) => a.user.name === username && a.password === password);
      return account ? { user: account.user, accessToken: account.token } : null;
    },
    async authenticateToken(token) {
      return accounts.find((a) => a.token === token)?.user ?? null;
    },
    async getUser(userId) {
      return accounts.find((a) => a.user.id === userId)?.user ?? null;
    },
    async listUsers() {
      return accounts.map((a) => a.user);
    },
  };
}

// A storage whose files play from a CDN by redirect, or through the target the host chooses.
function createFakeStorage(
  storageId: string,
  playTarget?: (remoteId: string) => PlayTarget,
): StorageRegistry {
  const provider: StorageProvider = {
    storageId,
    async getPlayTarget(remoteId) {
      if (playTarget) return playTarget(remoteId);
      return { mode: 'redirect', url: `https://cdn.example.test/${storageId}/${remoteId}` };
    },
    async readSmallFile() {
      return '1\n00:00:01,000 --> 00:00:02,000\nhello\n';
    },
  };
  return { get: (id) => (id === storageId ? provider : undefined) };
}

// Creates the tables a host's migrations would: the core's, and the live TV ones only for a
// host that turns live TV on.
async function createSchema(sqlite: DatabaseSync, liveTv: boolean): Promise<void> {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson({
    ...schema,
    ...(liveTv ? liveTvSchema : {}),
  } as Record<string, unknown>);
  for (const statement of await generateSQLiteMigration(empty, current)) {
    sqlite.exec(statement);
  }
}

export async function createHost(options: {
  basePath: string;
  tmdbFetch?: typeof fetch;
  accounts?: HostAccount[];
  liveTv?: boolean;
  plugins?: (deps: { cache: MemoryCache }) => PluginRegistry;
  lyrics?: LyricsProvider;
  musicGenres?: JellyfinDeps['musicGenres'];
  artworkUrl?: JellyfinDeps['artworkUrl'];
  displayPath?: JellyfinDeps['displayPath'];
  fetchPlayTarget?: JellyfinDeps['fetchPlayTarget'];
  playTarget?: (remoteId: string) => PlayTarget;
  resolvePlaylistItems?: (itemIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  await createSchema(sqlite, options.liveTv === true);

  const db = drizzle(createSqliteD1(sqlite));
  const cache = new MemoryCache();
  const tmdbCalls: string[] = [];
  const tmdbFetch: typeof fetch = async (input, init) => {
    tmdbCalls.push(String(input));
    if (options.tmdbFetch) return options.tmdbFetch(input, init);
    throw new Error(`Unexpected TMDB request: ${String(input)}`);
  };
  const tmdb = new TmdbClient({ apiKey: 'tmdb-test-key', cache, fetchFn: tmdbFetch });
  const storage = createFakeStorage('host-drive', options.playTarget);
  const auth = createFakeAuth(options.accounts ?? DEFAULT_ACCOUNTS);
  const plugins = options.plugins?.({ cache });

  const app = createJellyfinApp({
    basePath: options.basePath,
    liveTv: options.liveTv,
    resolveDeps: () => ({
      db,
      auth,
      storage,
      cache,
      tmdb,
      server: { id: 'host-server-id', name: 'Host Jellyfin', language: 'zh-CN' },
      plugins,
      lyrics: options.lyrics,
      musicGenres: options.musicGenres,
      artworkUrl: options.artworkUrl,
      displayPath: options.displayPath,
      fetchPlayTarget: options.fetchPlayTarget,
      resolvePlaylistItems: options.resolvePlaylistItems,
    }),
  });
  const catalog = new MediaCatalog(db, { tmdb, plugins: createDefaultPluginRegistry({ cache }) });

  const now = Date.now();
  const addLibrary = async (id: string, collectionType: schema.CollectionType) => {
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
  const authed = (path: string, init?: RequestInit, token = HOST_TOKEN) =>
    req(path, {
      ...init,
      headers: { ...(init?.headers ?? {}), 'X-Emby-Token': token },
    });

  return { app, db, sqlite, catalog, addLibrary, req, authed, tmdbCalls };
}
