import {
  sqliteTable,
  text,
  integer,
  real,
  primaryKey,
  uniqueIndex,
  index,
} from 'drizzle-orm/sqlite-core';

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

export const libraries = sqliteTable('libraries', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  collectionType: text('collection_type').notNull(), // 'movies' | 'tvshows'
  storageId: text('storage_id').notNull(),
  rootFolderId: text('root_folder_id').notNull().default('root'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const mediaItems = sqliteTable(
  'media_items',
  {
    id: text('id').primaryKey(),
    libraryId: text('library_id')
      .notNull()
      .references(() => libraries.id, { onDelete: 'cascade' }),
    parentId: text('parent_id'),
    seriesId: text('series_id'),
    seasonId: text('season_id'),
    type: text('type').notNull(), // 'CollectionFolder' | 'Movie' | 'Series' | 'Season' | 'Episode'
    title: text('title').notNull(),
    originalTitle: text('original_title'),
    sortTitle: text('sort_title').notNull(),
    overview: text('overview'),
    year: integer('year'),
    premiereDate: text('premiere_date'),
    tmdbId: integer('tmdb_id'),
    imdbId: text('imdb_id'),
    communityRating: real('community_rating'),
    genresJson: text('genres_json'),
    peopleJson: text('people_json'),
    studiosJson: text('studios_json'),
    posterPath: text('poster_path'),
    backdropPath: text('backdrop_path'),
    stillPath: text('still_path'),
    seasonNumber: integer('season_number'),
    episodeNumber: integer('episode_number'),
    runtimeTicks: integer('runtime_ticks'),
    dateAdded: text('date_added').notNull(),
    updatedAt: text('updated_at').notNull(),
    tmdbCollectionId: integer('tmdb_collection_id'),
  },
  (table) => [
    index('idx_media_items_library_type').on(table.libraryId, table.type),
    index('idx_media_items_parent').on(table.parentId),
    index('idx_media_items_series').on(table.seriesId),
    index('idx_media_items_season').on(table.seasonId),
    index('idx_media_items_tmdb').on(table.libraryId, table.type, table.tmdbId),
    index('idx_media_items_tmdb_collection').on(table.tmdbCollectionId),
  ],
);

export const mediaFiles = sqliteTable(
  'media_files',
  {
    id: text('id').primaryKey(),
    mediaItemId: text('media_item_id')
      .notNull()
      .references(() => mediaItems.id, { onDelete: 'cascade' }),
    storageId: text('storage_id').notNull(),
    remoteId: text('remote_id').notNull(),
    remotePath: text('remote_path').notNull(),
    fileName: text('file_name').notNull(),
    size: integer('size').notNull().default(0),
    container: text('container').notNull(),
    mediaInfoJson: text('media_info_json'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_media_files_storage_remote').on(table.storageId, table.remoteId),
    index('idx_media_files_item').on(table.mediaItemId),
    index('idx_media_files_path').on(table.storageId, table.remotePath),
  ],
);

export const mediaSubtitles = sqliteTable(
  'media_subtitles',
  {
    id: text('id').primaryKey(),
    mediaItemId: text('media_item_id').references(() => mediaItems.id, {
      onDelete: 'set null',
    }),
    mediaFileId: text('media_file_id').references(() => mediaFiles.id, {
      onDelete: 'cascade',
    }),
    storageId: text('storage_id').notNull(),
    remoteId: text('remote_id').notNull(),
    remotePath: text('remote_path').notNull(),
    fileName: text('file_name').notNull(),
    language: text('language').notNull().default('und'),
    displayTitle: text('display_title').notNull(),
    codec: text('codec').notNull(),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    isForced: integer('is_forced', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_media_subtitles_storage_remote').on(table.storageId, table.remoteId),
    index('idx_media_subtitles_item').on(table.mediaItemId),
    index('idx_media_subtitles_file').on(table.mediaFileId),
  ],
);

export const userPlayback = sqliteTable(
  'user_playback',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    itemId: text('item_id')
      .notNull()
      .references(() => mediaItems.id, { onDelete: 'cascade' }),
    positionTicks: integer('position_ticks').notNull().default(0),
    isPlayed: integer('is_played', { mode: 'boolean' }).notNull().default(false),
    isFavorite: integer('is_favorite', { mode: 'boolean' }).notNull().default(false),
    playCount: integer('play_count').notNull().default(0),
    lastPlayedAt: text('last_played_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.itemId] }),
    index('idx_user_playback_user').on(table.userId),
  ],
);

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

export const apiKeys = sqliteTable('api_keys', {
  token: text('token').primaryKey(),
  appName: text('app_name').notNull(),
  createdAt: text('created_at').notNull(),
});

export const userPreferences = sqliteTable(
  'user_preferences',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    prefKey: text('pref_key').notNull(), // e.g. 'display:usersettings' or 'config'
    dataJson: text('data_json').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.prefKey] })],
);

export const customLists = sqliteTable(
  'custom_lists',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(), // 'Playlist' | 'BoxSet'
    ownerUserId: text('owner_user_id').references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    overview: text('overview'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    tmdbCollectionId: integer('tmdb_collection_id'),
    posterPath: text('poster_path'),
    backdropPath: text('backdrop_path'),
    source: text('source').notNull().default('manual'), // 'manual' | 'tmdb'
  },
  (table) => [
    index('idx_custom_lists_kind').on(table.kind),
    uniqueIndex('uq_custom_lists_tmdb_collection').on(table.tmdbCollectionId),
  ],
);

export const customListItems = sqliteTable(
  'custom_list_items',
  {
    id: text('id').primaryKey(), // EntryId used by Jellyfin PlaylistItemId
    listId: text('list_id')
      .notNull()
      .references(() => customLists.id, { onDelete: 'cascade' }),
    itemId: text('item_id')
      .notNull()
      .references(() => mediaItems.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    addedAt: text('added_at').notNull(),
  },
  (table) => [
    index('idx_custom_list_items_list').on(table.listId),
    index('idx_custom_list_items_item').on(table.itemId),
  ],
);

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

export const playbackHistory = sqliteTable(
  'playback_history',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    itemId: text('item_id')
      .notNull()
      .references(() => mediaItems.id, { onDelete: 'cascade' }),
    itemTitle: text('item_title').notNull(),
    itemType: text('item_type').notNull(),
    client: text('client'),
    deviceName: text('device_name'),
    playedSeconds: integer('played_seconds').notNull().default(0),
    completed: integer('completed', { mode: 'boolean' }).notNull().default(false),
    stoppedAt: text('stopped_at').notNull(),
  },
  (table) => [
    index('idx_playback_history_user').on(table.userId),
    index('idx_playback_history_stopped').on(table.stoppedAt),
  ],
);

export const liveTvSources = sqliteTable('live_tv_sources', {
  id: text('id').primaryKey(),
  kind: text('kind').notNull(), // 'm3u' | 'xmltv'
  name: text('name').notNull(),
  url: text('url').notNull(),
  userAgent: text('user_agent'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  lastSyncedAt: text('last_synced_at'),
  lastError: text('last_error'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const liveTvChannels = sqliteTable(
  'live_tv_channels',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => liveTvSources.id, { onDelete: 'cascade' }),
    tvgId: text('tvg_id'),
    number: text('number'),
    name: text('name').notNull(),
    groupName: text('group_name'),
    logoUrl: text('logo_url'),
    streamUrl: text('stream_url').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_live_tv_channels_source').on(table.sourceId),
    index('idx_live_tv_channels_tvg').on(table.tvgId),
  ],
);

export const liveTvPrograms = sqliteTable(
  'live_tv_programs',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => liveTvSources.id, { onDelete: 'cascade' }),
    channelTvgId: text('channel_tvg_id').notNull(),
    title: text('title').notNull(),
    overview: text('overview'),
    startDate: text('start_date').notNull(),
    endDate: text('end_date').notNull(),
    category: text('category'),
    iconUrl: text('icon_url'),
  },
  (table) => [
    index('idx_live_tv_programs_source').on(table.sourceId),
    index('idx_live_tv_programs_channel_time').on(table.channelTvgId, table.startDate, table.endDate),
  ],
);

export type LiveTvSourceRow = typeof liveTvSources.$inferSelect;
export type LiveTvChannelRow = typeof liveTvChannels.$inferSelect;
export type LiveTvProgramRow = typeof liveTvPrograms.$inferSelect;

export type UserRow = typeof users.$inferSelect;
export type LibraryRow = typeof libraries.$inferSelect;
export type MediaItemRow = typeof mediaItems.$inferSelect;
export type MediaFileRow = typeof mediaFiles.$inferSelect;
export type MediaSubtitleRow = typeof mediaSubtitles.$inferSelect;
export type UserPlaybackRow = typeof userPlayback.$inferSelect;
export type SyncStateRow = typeof syncState.$inferSelect;
export type ApiKeyRow = typeof apiKeys.$inferSelect;
export type CustomListRow = typeof customLists.$inferSelect;
export type AppSettingRow = typeof appSettings.$inferSelect;
export type StorageConfigRow = typeof storageConfigs.$inferSelect;
