import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export * from '@tftt/airfin-core/schema';
export * from '@tftt/airfin-core/schema/live-tv';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  passwordSalt: text('password_salt').notNull(),
  isAdmin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
  allowedLibraryIds: text('allowed_library_ids'), // JSON string[] or null (all libraries)
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const userSessions = sqliteTable(
  'user_sessions',
  {
    token: text('token').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    client: text('client'),
    deviceName: text('device_name'),
    deviceId: text('device_id'),
    appVersion: text('app_version'),
    createdAt: text('created_at').notNull(),
    lastActiveAt: text('last_active_at').notNull(),
  },
  (table) => [index('idx_user_sessions_user_id').on(table.userId)],
);

export const apiKeys = sqliteTable('api_keys', {
  token: text('token').primaryKey(),
  appName: text('app_name').notNull(),
  createdAt: text('created_at').notNull(),
});

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const storageConfigs = sqliteTable('storage_configs', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type').notNull(), // 'gdrive' | 'mock'
  configJson: text('config_json').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const syncState = sqliteTable('sync_state', {
  storageId: text('storage_id').primaryKey(),
  cursor: text('cursor'),
  status: text('status').notNull().default('idle'), // 'idle' | 'syncing' | 'error'
  lastSyncedAt: text('last_synced_at'),
  lastError: text('last_error'),
  itemsAdded: integer('items_added').notNull().default(0),
  itemsUpdated: integer('items_updated').notNull().default(0),
  itemsDeleted: integer('items_deleted').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
});

export type UserRow = typeof users.$inferSelect;
export type SyncStateRow = typeof syncState.$inferSelect;
export type ApiKeyRow = typeof apiKeys.$inferSelect;
export type AppSettingRow = typeof appSettings.$inferSelect;
export type StorageConfigRow = typeof storageConfigs.$inferSelect;
