import { eq } from 'drizzle-orm';
import { appSettings, storageConfigs, type AppDatabase } from '../db';
import { GoogleDriveProvider } from '../storage/gdrive';
import { MockStorageProvider } from '../storage/mock';
import { PreviewMusicStorage } from '../storage/preview-music';
import { StorageRegistry } from '../storage/registry';
import type { Env, StorageConfigItem } from '../types/env';

export interface RuntimeSettings {
  serverName: string;
  tmdbApiKey?: string;
  tmdbLanguage: string;
  webhookSecret?: string;
  holyarrsWebhookSecret?: string;
  setupCompleted: boolean;
}

export async function loadSettingsMap(db: AppDatabase): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const rows = await db.select().from(appSettings);
    for (const r of rows) {
      map.set(r.key, r.value);
    }
  } catch {
    // Table may not exist yet in older test snapshots
  }
  return map;
}

export async function upsertSetting(db: AppDatabase, key: string, value: string): Promise<void> {
  const now = new Date().toISOString();
  const [existing] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .limit(1);
  if (existing) {
    await db.update(appSettings).set({ value, updatedAt: now }).where(eq(appSettings.key, key));
  } else {
    await db.insert(appSettings).values({ key, value, updatedAt: now });
  }
}

export async function deleteSetting(db: AppDatabase, key: string): Promise<void> {
  await db.delete(appSettings).where(eq(appSettings.key, key));
}

export async function loadRuntimeSettings(db: AppDatabase, env: Env): Promise<RuntimeSettings> {
  const map = await loadSettingsMap(db);
  return {
    serverName: map.get('server_name') || env.SERVER_NAME || 'Airfin',
    tmdbApiKey: map.get('tmdb_api_key') || env.TMDB_API_KEY || undefined,
    tmdbLanguage: map.get('tmdb_language') || env.TMDB_LANGUAGE || 'zh-CN',
    webhookSecret: map.get('webhook_secret') || env.WEBHOOK_SECRET || undefined,
    holyarrsWebhookSecret:
      map.get('holyarrs_webhook_secret') || env.HOLYARRS_WEBHOOK_SECRET || undefined,
    setupCompleted: map.get('setup_completed') === 'true',
  };
}

export async function loadStorageRegistry(
  db: AppDatabase,
  env: Env,
  fetchFn?: typeof fetch,
): Promise<StorageRegistry> {
  const registry = StorageRegistry.fromEnv(env, fetchFn);

  try {
    const rows = await db.select().from(storageConfigs);
    for (const row of rows) {
      let cfg: Partial<StorageConfigItem>;
      try {
        cfg = JSON.parse(row.configJson) as Partial<StorageConfigItem>;
      } catch {
        continue;
      }
      if (row.type === 'gdrive') {
        registry.register(
          new GoogleDriveProvider(
            row.id,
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
      } else if (row.type === 'mock') {
        registry.register(new MockStorageProvider(row.id, env.KV));
      }
    }
  } catch {
    // Ignore if storage_configs table hasn't been migrated yet
  }

  if (env.PREVIEW_MUSIC_ORIGIN) {
    registry.register(new PreviewMusicStorage(env.PREVIEW_MUSIC_ORIGIN, fetchFn));
  }

  return registry;
}

export function maskSecret(value?: string): string | null {
  if (!value) return null;
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}
