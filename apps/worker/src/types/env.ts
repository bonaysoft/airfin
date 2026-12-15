export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  ASSETS?: Fetcher;
  ADMIN_TOKEN?: string;
  TMDB_API_KEY?: string;
  TMDB_LANGUAGE?: string;
  SERVER_NAME?: string;
  SERVER_ID?: string;
  WEBHOOK_SECRET?: string;
  HOLYARRS_WEBHOOK_SECRET?: string;
  STORAGE_CONFIG?: string;
  ENABLE_MOCK_STORAGE?: string;
  PREVIEW_MUSIC_ORIGIN?: string;
}

export interface StorageConfigItem {
  id: string;
  type: 'gdrive' | 'mock';
  // Google Service Account
  serviceAccountEmail?: string;
  privateKey?: string;
  // Google OAuth2 refresh_token
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
}
