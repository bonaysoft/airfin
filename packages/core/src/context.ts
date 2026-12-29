import type { CacheStore } from './cache';
import type { JellyfinDatabase } from './db';
import type { LyricsProvider } from './lyrics';
import type { TmdbClient } from './media/tmdb';
import type { PluginRegistry } from './plugins/registry';
import type { StorageRegistry } from './storage';

export interface JellyfinClientInfo {
  client?: string;
  device?: string;
  deviceId?: string;
  version?: string;
  token?: string;
}

// A host user as the Jellyfin core sees it. `allowedLibraryIds` null means every library.
export interface JellyfinUser {
  id: string;
  name: string;
  isAdmin: boolean;
  allowedLibraryIds: string[] | null;
}

// Checks the credentials a Jellyfin client presents and answers with the host's users.
export interface AuthAdapter {
  // Verifies a username and password and opens a session. Returns null when they do not match.
  authenticateByName(input: {
    username: string;
    password: string;
    client: JellyfinClientInfo;
  }): Promise<{ user: JellyfinUser; accessToken: string } | null>;
  // Resolves the token a client sends on every request. Returns null when it is not valid.
  authenticateToken(token: string, client: JellyfinClientInfo): Promise<JellyfinUser | null>;
  getUser(userId: string): Promise<JellyfinUser | null>;
  listUsers(): Promise<JellyfinUser[]>;
  // Ends the session behind the token, when the host keeps sessions.
  logout?(token: string): Promise<void>;
}

export interface JellyfinServerInfo {
  id: string;
  name: string;
  // UI culture reported to clients, such as zh-CN.
  language: string;
}

export interface MusicGenres {
  group(names: readonly string[]): string[];
  cover(lowerName: string): string | undefined;
}

// Everything the core needs for one request, supplied by the host.
export interface JellyfinDeps {
  db: JellyfinDatabase;
  auth: AuthAdapter;
  storage: StorageRegistry;
  cache: CacheStore;
  tmdb: TmdbClient;
  server: JellyfinServerInfo;
  fetchFn?: typeof fetch;
  // The plugins the server runs, with the host's own defaults. Without it the built-in plugins
  // run with theirs.
  plugins?: PluginRegistry;
  // The lyrics of the host's tracks. Without it no track reports lyrics.
  lyrics?: LyricsProvider;
  musicGenres?: MusicGenres | (() => Promise<MusicGenres>);
  /**
   * The address to serve artwork the host stored as an absolute URL, at the width a client
   * asked for, or `0` when it named none. Without it the stored URL is redirected as it is.
   */
  artworkUrl?(url: string, width: number): string;
  /**
   * The path clients are shown for a stored file or subtitle. It is asked once per file of the
   * items a response gives media sources for. Without it the stored path is shown as it is.
   */
  displayPath?(file: { storageId: string; path: string }): Promise<string>;
  /**
   * Fetches a `proxy` play target, for example to try another connection when a drive does not
   * answer. It receives the target URL, the method, the target's own headers plus the client's
   * range and conditional headers, and a signal that aborts when the client leaves. Without it
   * the core uses `globalThis.fetch`.
   */
  fetchPlayTarget?(
    url: string,
    init: { method: 'GET' | 'HEAD'; headers: Headers; signal: AbortSignal },
  ): Promise<Response>;
  /**
   * Maps unavailable playlist item IDs to their playable library item IDs.
   * Omit IDs with no known replacement. Playlist entries keep their stored IDs.
   */
  resolvePlaylistItems?(itemIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export interface JellyfinVariables extends JellyfinDeps {
  musicGenres?: () => Promise<MusicGenres>;
  basePath: string;
  // Whether the host turned live TV on.
  liveTv: boolean;
  plugins: PluginRegistry;
  currentUser?: JellyfinUser;
  authToken?: string;
  clientInfo?: JellyfinClientInfo;
}

export type JellyfinEnv = {
  Variables: JellyfinVariables;
};
