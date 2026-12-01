import type { MediaCatalog, PluginRegistry, TmdbClient } from '@bonaysoft/airfin-core';
import type { RuntimeSettings } from '../config/runtime';
import type { AppDatabase, UserRow } from '../db';
import type { StorageRegistry } from '../storage/registry';
import type { SyncEngine } from '../sync/engine';
import type { Env } from './env';

export interface AppVariables {
  db: AppDatabase;
  storageRegistry: StorageRegistry;
  tmdb: TmdbClient;
  plugins: PluginRegistry;
  catalog: MediaCatalog;
  syncEngine: SyncEngine;
  runtimeSettings: RuntimeSettings;
  fetchFn?: typeof fetch;
  currentUser?: UserRow;
  authToken?: string;
}

export type AppContext = {
  Bindings: Env;
  Variables: AppVariables;
};
