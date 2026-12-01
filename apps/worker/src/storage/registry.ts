import type { StorageRegistry as JellyfinStorageRegistry } from '@bonaysoft/airfin-core';
import type { Env, StorageConfigItem } from '../types/env';
import { GoogleDriveProvider } from './gdrive';
import { MockStorageProvider } from './mock';
import type { StorageProvider } from './types';

export class StorageRegistry implements JellyfinStorageRegistry {
  private readonly providers = new Map<string, StorageProvider>();

  public register(provider: StorageProvider): void {
    this.providers.set(provider.storageId, provider);
  }

  public get(storageId: string): StorageProvider | undefined {
    return this.providers.get(storageId);
  }

  public require(storageId: string): StorageProvider {
    const provider = this.providers.get(storageId);
    if (!provider) {
      throw new Error(`Storage provider not configured: ${storageId}`);
    }
    return provider;
  }

  public listIds(): string[] {
    return Array.from(this.providers.keys());
  }

  public static fromEnv(env: Env, fetchFn?: typeof fetch): StorageRegistry {
    const registry = new StorageRegistry();
    if (!env.STORAGE_CONFIG) {
      return registry;
    }

    let configs: StorageConfigItem[];
    try {
      configs = JSON.parse(env.STORAGE_CONFIG) as StorageConfigItem[];
    } catch (err) {
      throw new Error(`Invalid STORAGE_CONFIG JSON: ${(err as Error).message}`);
    }

    for (const cfg of configs) {
      if (cfg.type === 'gdrive') {
        registry.register(
          new GoogleDriveProvider(
            cfg.id,
            {
              serviceAccountEmail: cfg.serviceAccountEmail,
              privateKey: cfg.privateKey,
              clientId: cfg.clientId,
              clientSecret: cfg.clientSecret,
              refreshToken: cfg.refreshToken,
            },
            { kv: env.KV, fetchFn },
          ),
        );
      } else if (cfg.type === 'mock') {
        registry.register(new MockStorageProvider(cfg.id, env.KV));
      }
    }

    return registry;
  }
}
