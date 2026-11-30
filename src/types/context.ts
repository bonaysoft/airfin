import type { RuntimeSettings } from '../config/runtime';
import type { AppDatabase, UserRow } from '../db';
import type { TmdbClient } from '../media/tmdb';
import type { PluginRegistry } from '../plugins';
import type { StorageRegistry } from '../storage/registry';
import type { SyncEngine } from '../sync/engine';
import type { Env } from './env';

export interface JellyfinClientInfo {
  client?: string;
  device?: string;
  deviceId?: string;
  version?: string;
  token?: string;
}

export interface AppVariables {
  db: AppDatabase;
  storageRegistry: StorageRegistry;
  tmdb: TmdbClient;
  plugins: PluginRegistry;
  syncEngine: SyncEngine;
  runtimeSettings: RuntimeSettings;
  fetchFn?: typeof fetch;
  currentUser?: UserRow;
  authToken?: string;
  clientInfo?: JellyfinClientInfo;
}

export type AppContext = {
  Bindings: Env;
  Variables: AppVariables;
};
