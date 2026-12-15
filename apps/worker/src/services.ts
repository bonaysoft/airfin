import {
  createDefaultPluginRegistry,
  MediaCatalog,
  type PluginRegistry,
  TmdbClient,
} from '@tftt/airfin-core';
import { loadRuntimeSettings, loadStorageRegistry, type RuntimeSettings } from './config/runtime';
import { type AppDatabase, createDb } from './db';
import { kvCache } from './kv-cache';
import type { StorageRegistry } from './storage/registry';
import { SyncEngine } from './sync/engine';
import type { Env } from './types/env';

export interface ServiceOptions {
  storageRegistry?: StorageRegistry;
  fetchFn?: typeof fetch;
}

export interface Services {
  db: AppDatabase;
  settings: RuntimeSettings;
  storageRegistry: StorageRegistry;
  tmdb: TmdbClient;
  plugins: PluginRegistry;
  catalog: MediaCatalog;
  syncEngine: SyncEngine;
}

// Builds the per-request services from the Worker bindings and the settings stored in D1.
export async function createServices(env: Env, options?: ServiceOptions): Promise<Services> {
  const db = createDb(env.DB);
  const settings = await loadRuntimeSettings(db, env);
  const storageRegistry =
    options?.storageRegistry ?? (await loadStorageRegistry(db, env, options?.fetchFn));
  const cache = kvCache(env.KV);
  const tmdb = new TmdbClient({
    apiKey: settings.tmdbApiKey,
    language: settings.tmdbLanguage,
    cache,
    fetchFn: options?.fetchFn,
  });
  const plugins = createDefaultPluginRegistry({ cache, fetchFn: options?.fetchFn });
  const catalog = new MediaCatalog(db, { tmdb, plugins, storage: storageRegistry });
  const syncEngine = new SyncEngine(db, storageRegistry, catalog, tmdb, plugins);
  return { db, settings, storageRegistry, tmdb, plugins, catalog, syncEngine };
}
