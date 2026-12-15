import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// Every table the Jellyfin core owns starts with `jf_` so a host can keep them in its own
// database next to its own tables. Columns named `user_id` / `owner_user_id` hold the host's
// user id and `storage_id` the host's storage id; the core owns neither, so they carry no
// foreign key.
//
// Every instant is UTC epoch milliseconds. A row with `deleted_at` set is a tombstone: queries
// and unique indexes cover live rows only. The live TV tables are in `./livetv/schema`, for
// hosts that turn live TV on.

// Named `lifecycle` so each table spreads the same three columns.
export const lifecycle = () => ({
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

const oneOf = (column: AnySQLiteColumn, values: readonly string[]) =>
  sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(', '))})`;

export const COLLECTION_TYPES = ['movies', 'tvshows', 'music', 'books'] as const;
export type CollectionType = (typeof COLLECTION_TYPES)[number];

// Jellyfin's own item kinds, as clients receive them in `Type`.
export const ITEM_TYPES = [
  'Movie',
  'Series',
  'Season',
  'Episode',
  'MusicArtist',
  'MusicAlbum',
  'Audio',
  'Person',
  'Book',
  'AudioBook',
] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

// Jellyfin's `Status` of a work that comes out over time.
export const ITEM_STATUSES = ['Continuing', 'Ended', 'Unreleased'] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const LIST_KINDS = ['Playlist', 'BoxSet'] as const;
export type ListKind = (typeof LIST_KINDS)[number];

export const LIST_SOURCES = ['manual', 'tmdb', 'smart'] as const;
export type ListSource = (typeof LIST_SOURCES)[number];

// What an item shows and nothing filters on. Image paths are TMDB image paths such as
// `/abc.jpg`, or absolute URLs.
export interface ItemDetails {
  originalTitle?: string;
  overview?: string;
  genres?: string[];
  // Jellyfin `People` entries (cast and crew).
  people?: Array<Record<string, unknown>>;
  // Jellyfin `Studios` entries.
  studios?: Array<Record<string, unknown>>;
  // Who made it, by name: a film's directors, a track's artists, a book's authors.
  creators?: string[];
  posterPath?: string;
  backdropPath?: string;
  stillPath?: string;
}

export interface ListDetails {
  overview?: string;
  posterPath?: string;
  backdropPath?: string;
  // The media a client created the playlist for.
  mediaType?: 'Audio' | 'Video';
}

export const libraries = sqliteTable(
  'jf_libraries',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    collectionType: text('collection_type', { enum: COLLECTION_TYPES }).notNull(),
    // The storage and folder a scanner reads the library from. Null when the host files items
    // into it itself, from any storage.
    storageId: text('storage_id'),
    rootFolderId: text('root_folder_id'),
    ...lifecycle(),
  },
  (table) => [check('ck_jf_libraries_collection_type', oneOf(table.collectionType, COLLECTION_TYPES))],
);

// One work of any kind. An item with no file, and no descendant with one, is virtual: it
// exists for what members and the host attach to it, and Jellyfin clients are not shown it.
export const mediaItems = sqliteTable(
  'jf_media_items',
  {
    id: text('id').primaryKey(),
    // Null for an item no library holds, such as a Person.
    libraryId: text('library_id').references(() => libraries.id, { onDelete: 'cascade' }),
    // The season of an episode, the series of a season, the album of a track, the artist of an
    // album. Null at the top.
    parentId: text('parent_id').references((): AnySQLiteColumn => mediaItems.id, {
      onDelete: 'cascade',
    }),
    // Cache of the top of the parent chain (an episode's series, a track's album artist), so
    // one query reads a whole tree. Null at the top. Rebuilt by walking `parent_id`.
    rootId: text('root_id').references((): AnySQLiteColumn => mediaItems.id, {
      onDelete: 'cascade',
    }),
    type: text('type', { enum: ITEM_TYPES }).notNull(),
    title: text('title').notNull(),
    sortTitle: text('sort_title').notNull(),
    year: integer('year'),
    // The calendar day it came out or airs, as `YYYY-MM-DD`.
    premiereDate: text('premiere_date'),
    status: text('status', { enum: ITEM_STATUSES }),
    communityRating: real('community_rating'),
    runtimeTicks: integer('runtime_ticks'),
    // Jellyfin's IndexNumber: the number of a season, an episode or a track.
    indexNumber: integer('index_number'),
    // Jellyfin's ParentIndexNumber: an episode's season number, a track's disc number.
    parentIndexNumber: integer('parent_index_number'),
    // The TMDB collection a film belongs to, which the collections plugin groups films by.
    tmdbCollectionId: integer('tmdb_collection_id'),
    details: text('details', { mode: 'json' }).$type<ItemDetails>().notNull(),
    // When the library came to hold it; null while it is virtual. A cache of "it has a live
    // file, or a live descendant does", kept by MediaCatalog and rebuilt by
    // `MediaCatalog.rebuildHeld`.
    addedAt: integer('added_at'),
    // When its card was last refreshed from its source.
    refreshedAt: integer('refreshed_at'),
    ...lifecycle(),
  },
  (table) => [
    check('ck_jf_media_items_type', oneOf(table.type, ITEM_TYPES)),
    check(
      'ck_jf_media_items_status',
      sql`${table.status} is null or ${oneOf(table.status, ITEM_STATUSES)}`,
    ),
    // Browsing a library by item type.
    index('idx_jf_media_items_library_type').on(table.libraryId, table.type),
    // One season per number under a series, one episode per number under a season, and one
    // track per disc and number under an album. Two indexes, because SQLite counts every
    // null as different and a track may have no disc.
    uniqueIndex('uq_jf_media_items_parent_number')
      .on(table.parentId, table.indexNumber)
      .where(
        sql`${table.deletedAt} is null and ${table.indexNumber} is not null and ${table.type} <> 'Audio'`,
      ),
    uniqueIndex('uq_jf_media_items_album_track')
      .on(table.parentId, table.parentIndexNumber, table.indexNumber)
      .where(
        sql`${table.deletedAt} is null and ${table.indexNumber} is not null and ${table.parentIndexNumber} is not null and ${table.type} = 'Audio'`,
      ),
    // The children of an item.
    index('idx_jf_media_items_parent').on(table.parentId),
    // Every episode of a series, every track of an artist.
    index('idx_jf_media_items_root').on(table.rootId, table.type),
    // The films of one TMDB collection.
    index('idx_jf_media_items_tmdb_collection').on(table.tmdbCollectionId),
  ],
);

// An item's id at an outside source. `provider` names one id namespace of a source, such as
// `tmdb-movie` or `musicbrainz-release-group`, so an id resolves to at most one item.
export const mediaItemExternalIds = sqliteTable(
  'jf_media_item_external_ids',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => mediaItems.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    externalId: text('external_id').notNull(),
    ...lifecycle(),
  },
  (table) => [
    // Resolving a media key to its item.
    uniqueIndex('uq_jf_media_item_external_ids_provider_external')
      .on(table.provider, table.externalId)
      .where(sql`${table.deletedAt} is null`),
    // The outside ids of an item, for its ProviderIds.
    index('idx_jf_media_item_external_ids_item').on(table.itemId),
  ],
);

// What a scanner or the host knows about a file's streams. Shown to clients, never filtered.
export interface EmbeddedCover {
  offset: number;
  length: number;
  contentType: 'image/jpeg' | 'image/png';
}

export interface MediaInfo {
  embeddedCover?: EmbeddedCover;
  // The item runtime that was read from this particular file.
  audioRuntimeTicks?: number;
  bitrate?: number;
  audioCodec?: string;
  videoCodec?: string;
  sampleRate?: number;
  channels?: number;
}

export const mediaFiles = sqliteTable(
  'jf_media_files',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id')
      .notNull()
      .references(() => mediaItems.id, { onDelete: 'cascade' }),
    storageId: text('storage_id').notNull(),
    remoteId: text('remote_id').notNull(),
    remotePath: text('remote_path').notNull(),
    fileName: text('file_name').notNull(),
    size: integer('size').notNull().default(0),
    container: text('container').notNull(),
    mediaInfo: text('media_info', { mode: 'json' }).$type<MediaInfo>(),
    ...lifecycle(),
  },
  (table) => [
    // One row per stored object.
    uniqueIndex('uq_jf_media_files_storage_remote')
      .on(table.storageId, table.remoteId)
      .where(sql`${table.deletedAt} is null`),
    // The files of an item.
    index('idx_jf_media_files_item').on(table.itemId),
    // Finding a file by its path, when a storage reports a deletion by path.
    index('idx_jf_media_files_path').on(table.storageId, table.remotePath),
  ],
);

export const mediaSubtitles = sqliteTable(
  'jf_media_subtitles',
  {
    id: text('id').primaryKey(),
    itemId: text('item_id').references(() => mediaItems.id, { onDelete: 'set null' }),
    fileId: text('file_id').references(() => mediaFiles.id, { onDelete: 'cascade' }),
    storageId: text('storage_id').notNull(),
    remoteId: text('remote_id').notNull(),
    remotePath: text('remote_path').notNull(),
    fileName: text('file_name').notNull(),
    language: text('language').notNull().default('und'),
    displayTitle: text('display_title').notNull(),
    codec: text('codec').notNull(),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    isForced: integer('is_forced', { mode: 'boolean' }).notNull().default(false),
    ...lifecycle(),
  },
  (table) => [
    // One row per stored object.
    uniqueIndex('uq_jf_media_subtitles_storage_remote')
      .on(table.storageId, table.remoteId)
      .where(sql`${table.deletedAt} is null`),
    // The subtitles of a video file.
    index('idx_jf_media_subtitles_file').on(table.fileId),
  ],
);

// A user's state on an item. Favourite and played are Jellyfin's; a host may show them under
// its own words, such as saved and watched.
export const userPlayback = sqliteTable(
  'jf_user_playback',
  {
    userId: text('user_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => mediaItems.id, { onDelete: 'cascade' }),
    positionTicks: integer('position_ticks').notNull().default(0),
    // Where the user is in a text: an EPUB CFI, or a PDF page number.
    textPosition: text('text_position'),
    isPlayed: integer('is_played', { mode: 'boolean' }).notNull().default(false),
    // When the user made it a favourite; null when it is not one.
    favoritedAt: integer('favorited_at'),
    playCount: integer('play_count').notNull().default(0),
    lastPlayedAt: integer('last_played_at'),
    ...lifecycle(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.itemId] }),
    // Who has state on an item, when the item is removed.
    index('idx_jf_user_playback_item').on(table.itemId),
  ],
);

export const userPreferences = sqliteTable(
  'jf_user_preferences',
  {
    userId: text('user_id').notNull(),
    prefKey: text('pref_key').notNull(), // e.g. 'display:usersettings' or 'config'
    dataJson: text('data_json').notNull(),
    ...lifecycle(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.prefKey] })],
);

export const customLists = sqliteTable(
  'jf_custom_lists',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: LIST_KINDS }).notNull(),
    ownerUserId: text('owner_user_id'),
    name: text('name').notNull(),
    source: text('source', { enum: LIST_SOURCES }).notNull().default('manual'),
    tmdbCollectionId: integer('tmdb_collection_id'),
    details: text('details', { mode: 'json' }).$type<ListDetails>().notNull(),
    ...lifecycle(),
  },
  (table) => [
    check('ck_jf_custom_lists_kind', oneOf(table.kind, LIST_KINDS)),
    check('ck_jf_custom_lists_source', oneOf(table.source, LIST_SOURCES)),
    // One collection per TMDB collection.
    uniqueIndex('uq_jf_custom_lists_tmdb_collection')
      .on(table.tmdbCollectionId)
      .where(sql`${table.deletedAt} is null`),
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
    ...lifecycle(),
  },
  (table) => [
    // The entries of a list.
    index('idx_jf_custom_list_items_list').on(table.listId),
    // The lists an item is in.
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
    // The item's title and type when it was played, which the report keeps as played.
    itemTitle: text('item_title').notNull(),
    itemType: text('item_type').notNull(),
    client: text('client'),
    deviceName: text('device_name'),
    playedSeconds: integer('played_seconds').notNull().default(0),
    isCompleted: integer('is_completed', { mode: 'boolean' }).notNull().default(false),
    stoppedAt: integer('stopped_at').notNull(),
    ...lifecycle(),
  },
  (table) => [
    // A user's history.
    index('idx_jf_playback_history_user').on(table.userId),
    // The playback report, newest first.
    index('idx_jf_playback_history_stopped').on(table.stoppedAt),
  ],
);

// Installed / enabled state and configuration of each built-in plugin. A null flag or config
// means the plugin's own default applies.
export const plugins = sqliteTable('jf_plugins', {
  pluginId: text('plugin_id').primaryKey(),
  isInstalled: integer('is_installed', { mode: 'boolean' }),
  isEnabled: integer('is_enabled', { mode: 'boolean' }),
  configJson: text('config_json'),
  ...lifecycle(),
});

export type LibraryRow = typeof libraries.$inferSelect;
export type MediaItemRow = typeof mediaItems.$inferSelect;
export type MediaItemExternalIdRow = typeof mediaItemExternalIds.$inferSelect;
export type MediaFileRow = typeof mediaFiles.$inferSelect;
export type MediaSubtitleRow = typeof mediaSubtitles.$inferSelect;
export type UserPlaybackRow = typeof userPlayback.$inferSelect;
export type CustomListRow = typeof customLists.$inferSelect;
export type PluginRow = typeof plugins.$inferSelect;
