import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// Every table the Jellyfin core owns starts with `jf_` so a host can keep them in its own
// database next to its own tables. Columns named `user_id` / `owner_user_id` hold the
// host's user id; the core never owns users, so they carry no foreign key.

export const libraries = sqliteTable('jf_libraries', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  collectionType: text('collection_type').notNull(), // 'movies' | 'tvshows'
  storageId: text('storage_id').notNull(),
  rootFolderId: text('root_folder_id').notNull().default('root'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const mediaItems = sqliteTable(
  'jf_media_items',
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
    index('idx_jf_media_items_library_type').on(table.libraryId, table.type),
    index('idx_jf_media_items_parent').on(table.parentId),
    index('idx_jf_media_items_series').on(table.seriesId),
    index('idx_jf_media_items_season').on(table.seasonId),
    index('idx_jf_media_items_tmdb').on(table.libraryId, table.type, table.tmdbId),
    index('idx_jf_media_items_tmdb_collection').on(table.tmdbCollectionId),
  ],
);

export const mediaFiles = sqliteTable(
  'jf_media_files',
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
    uniqueIndex('uq_jf_media_files_storage_remote').on(table.storageId, table.remoteId),
    index('idx_jf_media_files_item').on(table.mediaItemId),
    index('idx_jf_media_files_path').on(table.storageId, table.remotePath),
  ],
);

export const mediaSubtitles = sqliteTable(
  'jf_media_subtitles',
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
    uniqueIndex('uq_jf_media_subtitles_storage_remote').on(table.storageId, table.remoteId),
    index('idx_jf_media_subtitles_item').on(table.mediaItemId),
    index('idx_jf_media_subtitles_file').on(table.mediaFileId),
  ],
);

export const userPlayback = sqliteTable(
  'jf_user_playback',
  {
    userId: text('user_id').notNull(),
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
    index('idx_jf_user_playback_user').on(table.userId),
  ],
);

export const userPreferences = sqliteTable(
  'jf_user_preferences',
  {
    userId: text('user_id').notNull(),
    prefKey: text('pref_key').notNull(), // e.g. 'display:usersettings' or 'config'
    dataJson: text('data_json').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.prefKey] })],
);

export const customLists = sqliteTable(
  'jf_custom_lists',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(), // 'Playlist' | 'BoxSet'
    ownerUserId: text('owner_user_id'),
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
    index('idx_jf_custom_lists_kind').on(table.kind),
    uniqueIndex('uq_jf_custom_lists_tmdb_collection').on(table.tmdbCollectionId),
  ],
);

export const customListItems = sqliteTable(
  'jf_custom_list_items',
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
    index('idx_jf_custom_list_items_list').on(table.listId),
    index('idx_jf_custom_list_items_item').on(table.itemId),
  ],
);

export const playbackHistory = sqliteTable(
  'jf_playback_history',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull(),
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
    index('idx_jf_playback_history_user').on(table.userId),
    index('idx_jf_playback_history_stopped').on(table.stoppedAt),
  ],
);

export const liveTvSources = sqliteTable('jf_live_tv_sources', {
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
  'jf_live_tv_channels',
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
    index('idx_jf_live_tv_channels_source').on(table.sourceId),
    index('idx_jf_live_tv_channels_tvg').on(table.tvgId),
  ],
);

export const liveTvPrograms = sqliteTable(
  'jf_live_tv_programs',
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
    index('idx_jf_live_tv_programs_source').on(table.sourceId),
    index('idx_jf_live_tv_programs_channel_time').on(
      table.channelTvgId,
      table.startDate,
      table.endDate,
    ),
  ],
);

// Installed / enabled state and configuration of each built-in plugin. A null flag or config
// means the plugin's own default applies.
export const plugins = sqliteTable('jf_plugins', {
  pluginId: text('plugin_id').primaryKey(),
  isInstalled: integer('is_installed', { mode: 'boolean' }),
  isEnabled: integer('is_enabled', { mode: 'boolean' }),
  configJson: text('config_json'),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export type LibraryRow = typeof libraries.$inferSelect;
export type MediaItemRow = typeof mediaItems.$inferSelect;
export type MediaFileRow = typeof mediaFiles.$inferSelect;
export type MediaSubtitleRow = typeof mediaSubtitles.$inferSelect;
export type UserPlaybackRow = typeof userPlayback.$inferSelect;
export type CustomListRow = typeof customLists.$inferSelect;
export type LiveTvSourceRow = typeof liveTvSources.$inferSelect;
export type LiveTvChannelRow = typeof liveTvChannels.$inferSelect;
export type LiveTvProgramRow = typeof liveTvPrograms.$inferSelect;
export type PluginRow = typeof plugins.$inferSelect;
