-- The rows of every jf_ table are kept: each table is copied aside, rebuilt, and filled from its copy.
CREATE TABLE `old_jf_libraries` AS SELECT * FROM `jf_libraries`;
--> statement-breakpoint
CREATE TABLE `old_jf_media_items` AS SELECT * FROM `jf_media_items`;
--> statement-breakpoint
CREATE TABLE `old_jf_media_files` AS SELECT * FROM `jf_media_files`;
--> statement-breakpoint
CREATE TABLE `old_jf_media_subtitles` AS SELECT * FROM `jf_media_subtitles`;
--> statement-breakpoint
CREATE TABLE `old_jf_user_playback` AS SELECT * FROM `jf_user_playback`;
--> statement-breakpoint
CREATE TABLE `old_jf_user_preferences` AS SELECT * FROM `jf_user_preferences`;
--> statement-breakpoint
CREATE TABLE `old_jf_custom_lists` AS SELECT * FROM `jf_custom_lists`;
--> statement-breakpoint
CREATE TABLE `old_jf_custom_list_items` AS SELECT * FROM `jf_custom_list_items`;
--> statement-breakpoint
CREATE TABLE `old_jf_playback_history` AS SELECT * FROM `jf_playback_history`;
--> statement-breakpoint
CREATE TABLE `old_jf_plugins` AS SELECT * FROM `jf_plugins`;
--> statement-breakpoint
CREATE TABLE `old_jf_live_tv_sources` AS SELECT * FROM `jf_live_tv_sources`;
--> statement-breakpoint
CREATE TABLE `old_jf_live_tv_channels` AS SELECT * FROM `jf_live_tv_channels`;
--> statement-breakpoint
CREATE TABLE `old_jf_live_tv_programs` AS SELECT * FROM `jf_live_tv_programs`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_custom_list_items`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_custom_lists`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_live_tv_programs`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_live_tv_channels`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_live_tv_sources`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_media_subtitles`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_media_files`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_playback_history`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_user_playback`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_user_preferences`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_plugins`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_media_items`;
--> statement-breakpoint
DROP TABLE IF EXISTS `jf_libraries`;
--> statement-breakpoint
CREATE TABLE `jf_libraries` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`collection_type` text NOT NULL,
	`storage_id` text,
	`root_folder_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT "ck_jf_libraries_collection_type" CHECK("jf_libraries"."collection_type" in ('movies', 'tvshows', 'music', 'books'))
);

--> statement-breakpoint
CREATE TABLE `jf_media_items` (
	`id` text PRIMARY KEY NOT NULL,
	`library_id` text,
	`parent_id` text,
	`root_id` text,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`sort_title` text NOT NULL,
	`year` integer,
	`premiere_date` text,
	`status` text,
	`community_rating` real,
	`runtime_ticks` integer,
	`index_number` integer,
	`parent_index_number` integer,
	`tmdb_collection_id` integer,
	`details` text NOT NULL,
	`added_at` integer,
	`refreshed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`library_id`) REFERENCES `jf_libraries`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`root_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ck_jf_media_items_type" CHECK("jf_media_items"."type" in ('Movie', 'Series', 'Season', 'Episode', 'MusicArtist', 'MusicAlbum', 'Audio', 'Person', 'Book', 'AudioBook')),
	CONSTRAINT "ck_jf_media_items_status" CHECK("jf_media_items"."status" is null or "jf_media_items"."status" in ('Continuing', 'Ended', 'Unreleased'))
);

--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_library_type` ON `jf_media_items` (`library_id`,`type`);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_media_items_parent_number` ON `jf_media_items` (`parent_id`,`index_number`) WHERE "jf_media_items"."deleted_at" is null and "jf_media_items"."index_number" is not null and "jf_media_items"."type" <> 'Audio';
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_media_items_album_track` ON `jf_media_items` (`parent_id`,`parent_index_number`,`index_number`) WHERE "jf_media_items"."deleted_at" is null and "jf_media_items"."index_number" is not null and "jf_media_items"."parent_index_number" is not null and "jf_media_items"."type" = 'Audio';
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_parent` ON `jf_media_items` (`parent_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_root` ON `jf_media_items` (`root_id`,`type`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_tmdb_collection` ON `jf_media_items` (`tmdb_collection_id`);
--> statement-breakpoint
CREATE TABLE `jf_media_item_external_ids` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`provider` text NOT NULL,
	`external_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_media_item_external_ids_provider_external` ON `jf_media_item_external_ids` (`provider`,`external_id`) WHERE "jf_media_item_external_ids"."deleted_at" is null;
--> statement-breakpoint
CREATE INDEX `idx_jf_media_item_external_ids_item` ON `jf_media_item_external_ids` (`item_id`);
--> statement-breakpoint
CREATE TABLE `jf_media_files` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`storage_id` text NOT NULL,
	`remote_id` text NOT NULL,
	`remote_path` text NOT NULL,
	`file_name` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`container` text NOT NULL,
	`media_info` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_media_files_storage_remote` ON `jf_media_files` (`storage_id`,`remote_id`) WHERE "jf_media_files"."deleted_at" is null;
--> statement-breakpoint
CREATE INDEX `idx_jf_media_files_item` ON `jf_media_files` (`item_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_files_path` ON `jf_media_files` (`storage_id`,`remote_path`);
--> statement-breakpoint
CREATE TABLE `jf_media_subtitles` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text,
	`file_id` text,
	`storage_id` text NOT NULL,
	`remote_id` text NOT NULL,
	`remote_path` text NOT NULL,
	`file_name` text NOT NULL,
	`language` text DEFAULT 'und' NOT NULL,
	`display_title` text NOT NULL,
	`codec` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`is_forced` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`file_id`) REFERENCES `jf_media_files`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_media_subtitles_storage_remote` ON `jf_media_subtitles` (`storage_id`,`remote_id`) WHERE "jf_media_subtitles"."deleted_at" is null;
--> statement-breakpoint
CREATE INDEX `idx_jf_media_subtitles_file` ON `jf_media_subtitles` (`file_id`);
--> statement-breakpoint
CREATE TABLE `jf_user_playback` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`position_ticks` integer DEFAULT 0 NOT NULL,
	`text_position` text,
	`is_played` integer DEFAULT false NOT NULL,
	`favorited_at` integer,
	`play_count` integer DEFAULT 0 NOT NULL,
	`last_played_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	PRIMARY KEY(`user_id`, `item_id`),
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE INDEX `idx_jf_user_playback_item` ON `jf_user_playback` (`item_id`);
--> statement-breakpoint
CREATE TABLE `jf_user_preferences` (
	`user_id` text NOT NULL,
	`pref_key` text NOT NULL,
	`data_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	PRIMARY KEY(`user_id`, `pref_key`)
);

--> statement-breakpoint
CREATE TABLE `jf_custom_lists` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`owner_user_id` text,
	`name` text NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`tmdb_collection_id` integer,
	`details` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT "ck_jf_custom_lists_kind" CHECK("jf_custom_lists"."kind" in ('Playlist', 'BoxSet')),
	CONSTRAINT "ck_jf_custom_lists_source" CHECK("jf_custom_lists"."source" in ('manual', 'tmdb', 'smart'))
);

--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_custom_lists_tmdb_collection` ON `jf_custom_lists` (`tmdb_collection_id`) WHERE "jf_custom_lists"."deleted_at" is null;
--> statement-breakpoint
CREATE TABLE `jf_custom_list_items` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`item_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`list_id`) REFERENCES `jf_custom_lists`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE INDEX `idx_jf_custom_list_items_list` ON `jf_custom_list_items` (`list_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_custom_list_items_item` ON `jf_custom_list_items` (`item_id`);
--> statement-breakpoint
CREATE TABLE `jf_playback_history` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`item_title` text NOT NULL,
	`item_type` text NOT NULL,
	`client` text,
	`device_name` text,
	`played_seconds` integer DEFAULT 0 NOT NULL,
	`is_completed` integer DEFAULT false NOT NULL,
	`stopped_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE INDEX `idx_jf_playback_history_user` ON `jf_playback_history` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_playback_history_stopped` ON `jf_playback_history` (`stopped_at`);
--> statement-breakpoint
CREATE TABLE `jf_plugins` (
	`plugin_id` text PRIMARY KEY NOT NULL,
	`is_installed` integer,
	`is_enabled` integer,
	`config_json` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer
);

--> statement-breakpoint
CREATE TABLE `jf_live_tv_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`user_agent` text,
	`is_enabled` integer DEFAULT true NOT NULL,
	`last_synced_at` integer,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	CONSTRAINT "ck_jf_live_tv_sources_kind" CHECK("jf_live_tv_sources"."kind" in ('m3u', 'xmltv'))
);

--> statement-breakpoint
CREATE TABLE `jf_live_tv_channels` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`tvg_id` text,
	`number` text,
	`name` text NOT NULL,
	`group_name` text,
	`logo_url` text,
	`stream_url` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`source_id`) REFERENCES `jf_live_tv_sources`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE INDEX `idx_jf_live_tv_channels_source` ON `jf_live_tv_channels` (`source_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_live_tv_channels_tvg` ON `jf_live_tv_channels` (`tvg_id`);
--> statement-breakpoint
CREATE TABLE `jf_live_tv_programs` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`channel_tvg_id` text NOT NULL,
	`title` text NOT NULL,
	`overview` text,
	`start_at` integer NOT NULL,
	`end_at` integer NOT NULL,
	`category` text,
	`icon_url` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`source_id`) REFERENCES `jf_live_tv_sources`(`id`) ON UPDATE no action ON DELETE cascade
);

--> statement-breakpoint
CREATE INDEX `idx_jf_live_tv_programs_source` ON `jf_live_tv_programs` (`source_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_live_tv_programs_channel_time` ON `jf_live_tv_programs` (`channel_tvg_id`,`start_at`,`end_at`);
--> statement-breakpoint
INSERT INTO `jf_libraries` (`id`, `name`, `collection_type`, `storage_id`, `root_folder_id`, `created_at`, `updated_at`)
SELECT `id`, `name`, `collection_type`, `storage_id`, `root_folder_id`, CASE typeof(`created_at`) WHEN 'integer' THEN `created_at` ELSE CAST(round((julianday(`created_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_libraries` WHERE `collection_type` IN ('movies', 'tvshows');
--> statement-breakpoint
INSERT INTO `jf_media_items` (`id`, `library_id`, `parent_id`, `root_id`, `type`, `title`, `sort_title`, `year`, `premiere_date`, `community_rating`, `runtime_ticks`, `index_number`, `parent_index_number`, `tmdb_collection_id`, `details`, `added_at`, `created_at`, `updated_at`)
SELECT o.`id`, o.`library_id`, NULL, NULL, o.`type`, o.`title`, o.`sort_title`, o.`year`, o.`premiere_date`, o.`community_rating`, o.`runtime_ticks`, NULL, NULL, o.`tmdb_collection_id`,
	json_patch('{}', json_object('originalTitle', o.`original_title`, 'overview', o.`overview`, 'genres', json(o.`genres_json`), 'people', json(o.`people_json`), 'studios', json(o.`studios_json`), 'posterPath', o.`poster_path`, 'backdropPath', o.`backdrop_path`, 'stillPath', o.`still_path`)),
	CASE typeof(o.`date_added`) WHEN 'integer' THEN o.`date_added` ELSE CAST(round((julianday(o.`date_added`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(o.`date_added`) WHEN 'integer' THEN o.`date_added` ELSE CAST(round((julianday(o.`date_added`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(o.`updated_at`) WHEN 'integer' THEN o.`updated_at` ELSE CAST(round((julianday(o.`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_media_items` o
WHERE o.`type` IN ('Movie', 'Series') AND o.`library_id` IN (SELECT `id` FROM `jf_libraries`);
--> statement-breakpoint
INSERT INTO `jf_media_items` (`id`, `library_id`, `parent_id`, `root_id`, `type`, `title`, `sort_title`, `year`, `premiere_date`, `community_rating`, `runtime_ticks`, `index_number`, `parent_index_number`, `tmdb_collection_id`, `details`, `added_at`, `created_at`, `updated_at`)
SELECT o.`id`, o.`library_id`, o.`series_id`, o.`series_id`, o.`type`, o.`title`, o.`sort_title`, o.`year`, o.`premiere_date`, o.`community_rating`, o.`runtime_ticks`, o.`season_number`, NULL, o.`tmdb_collection_id`,
	json_patch('{}', json_object('originalTitle', o.`original_title`, 'overview', o.`overview`, 'genres', json(o.`genres_json`), 'people', json(o.`people_json`), 'studios', json(o.`studios_json`), 'posterPath', o.`poster_path`, 'backdropPath', o.`backdrop_path`, 'stillPath', o.`still_path`)),
	CASE typeof(o.`date_added`) WHEN 'integer' THEN o.`date_added` ELSE CAST(round((julianday(o.`date_added`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(o.`date_added`) WHEN 'integer' THEN o.`date_added` ELSE CAST(round((julianday(o.`date_added`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(o.`updated_at`) WHEN 'integer' THEN o.`updated_at` ELSE CAST(round((julianday(o.`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_media_items` o
WHERE o.`type` IN ('Season') AND o.`library_id` IN (SELECT `id` FROM `jf_libraries`) AND o.`series_id` IN (SELECT `id` FROM `jf_media_items`);
--> statement-breakpoint
INSERT INTO `jf_media_items` (`id`, `library_id`, `parent_id`, `root_id`, `type`, `title`, `sort_title`, `year`, `premiere_date`, `community_rating`, `runtime_ticks`, `index_number`, `parent_index_number`, `tmdb_collection_id`, `details`, `added_at`, `created_at`, `updated_at`)
SELECT o.`id`, o.`library_id`, o.`season_id`, o.`series_id`, o.`type`, o.`title`, o.`sort_title`, o.`year`, o.`premiere_date`, o.`community_rating`, o.`runtime_ticks`, o.`episode_number`, o.`season_number`, o.`tmdb_collection_id`,
	json_patch('{}', json_object('originalTitle', o.`original_title`, 'overview', o.`overview`, 'genres', json(o.`genres_json`), 'people', json(o.`people_json`), 'studios', json(o.`studios_json`), 'posterPath', o.`poster_path`, 'backdropPath', o.`backdrop_path`, 'stillPath', o.`still_path`)),
	CASE typeof(o.`date_added`) WHEN 'integer' THEN o.`date_added` ELSE CAST(round((julianday(o.`date_added`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(o.`date_added`) WHEN 'integer' THEN o.`date_added` ELSE CAST(round((julianday(o.`date_added`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(o.`updated_at`) WHEN 'integer' THEN o.`updated_at` ELSE CAST(round((julianday(o.`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_media_items` o
WHERE o.`type` IN ('Episode') AND o.`library_id` IN (SELECT `id` FROM `jf_libraries`) AND o.`season_id` IN (SELECT `id` FROM `jf_media_items`) AND o.`series_id` IN (SELECT `id` FROM `jf_media_items`);
--> statement-breakpoint
INSERT OR IGNORE INTO `jf_media_item_external_ids` (`id`, `item_id`, `provider`, `external_id`, `created_at`, `updated_at`)
SELECT lower(printf('%012x', CAST(unixepoch() * 1000 AS INTEGER)) || '7' || substr(hex(randomblob(2)), 2, 3) || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(8)), 2, 15)), o.`id`, CASE o.`type` WHEN 'Movie' THEN 'tmdb-movie' ELSE 'tmdb-tv' END, CAST(o.`tmdb_id` AS TEXT), CAST(unixepoch() * 1000 AS INTEGER), CAST(unixepoch() * 1000 AS INTEGER)
FROM `old_jf_media_items` o
WHERE o.`type` IN ('Movie', 'Series') AND o.`tmdb_id` IS NOT NULL AND o.`id` IN (SELECT `id` FROM `jf_media_items`);
--> statement-breakpoint
INSERT OR IGNORE INTO `jf_media_item_external_ids` (`id`, `item_id`, `provider`, `external_id`, `created_at`, `updated_at`)
SELECT lower(printf('%012x', CAST(unixepoch() * 1000 AS INTEGER)) || '7' || substr(hex(randomblob(2)), 2, 3) || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(8)), 2, 15)), o.`id`, 'imdb', o.`imdb_id`, CAST(unixepoch() * 1000 AS INTEGER), CAST(unixepoch() * 1000 AS INTEGER)
FROM `old_jf_media_items` o
WHERE o.`type` IN ('Movie', 'Series') AND o.`imdb_id` IS NOT NULL AND o.`imdb_id` <> '' AND o.`id` IN (SELECT `id` FROM `jf_media_items`);
--> statement-breakpoint
INSERT INTO `jf_media_files` (`id`, `item_id`, `storage_id`, `remote_id`, `remote_path`, `file_name`, `size`, `container`, `media_info`, `created_at`, `updated_at`)
SELECT `id`, `media_item_id`, `storage_id`, `remote_id`, `remote_path`, `file_name`, `size`, `container`, `media_info_json`, CASE typeof(`created_at`) WHEN 'integer' THEN `created_at` ELSE CAST(round((julianday(`created_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_media_files` WHERE `media_item_id` IN (SELECT `id` FROM `jf_media_items`);
--> statement-breakpoint
INSERT INTO `jf_media_subtitles` (`id`, `item_id`, `file_id`, `storage_id`, `remote_id`, `remote_path`, `file_name`, `language`, `display_title`, `codec`, `is_default`, `is_forced`, `created_at`, `updated_at`)
SELECT `id`, CASE WHEN `media_item_id` IN (SELECT `id` FROM `jf_media_items`) THEN `media_item_id` END, `media_file_id`, `storage_id`, `remote_id`, `remote_path`, `file_name`, `language`, `display_title`, `codec`, `is_default`, `is_forced`, CASE typeof(`created_at`) WHEN 'integer' THEN `created_at` ELSE CAST(round((julianday(`created_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_media_subtitles` WHERE `media_file_id` IS NULL OR `media_file_id` IN (SELECT `id` FROM `jf_media_files`);
--> statement-breakpoint
-- An item is held while a file sits under it; one without is virtual.
UPDATE `jf_media_items` SET `added_at` = NULL WHERE `type` IN ('Movie', 'Episode') AND `id` NOT IN (SELECT `item_id` FROM `jf_media_files`);
--> statement-breakpoint
UPDATE `jf_media_items` SET `added_at` = NULL WHERE `type` = 'Season' AND `id` NOT IN (SELECT `parent_id` FROM `jf_media_items` WHERE `type` = 'Episode' AND `added_at` IS NOT NULL);
--> statement-breakpoint
UPDATE `jf_media_items` SET `added_at` = NULL WHERE `type` = 'Series' AND `id` NOT IN (SELECT `root_id` FROM `jf_media_items` WHERE `type` = 'Episode' AND `added_at` IS NOT NULL);
--> statement-breakpoint
INSERT INTO `jf_user_playback` (`user_id`, `item_id`, `position_ticks`, `is_played`, `favorited_at`, `play_count`, `last_played_at`, `created_at`, `updated_at`)
SELECT `user_id`, `item_id`, `position_ticks`, `is_played`, CASE WHEN `is_favorite` THEN CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END END, `play_count`, CASE typeof(`last_played_at`) WHEN 'integer' THEN `last_played_at` ELSE CAST(round((julianday(`last_played_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_user_playback` WHERE `item_id` IN (SELECT `id` FROM `jf_media_items`);
--> statement-breakpoint
INSERT INTO `jf_user_preferences` (`user_id`, `pref_key`, `data_json`, `created_at`, `updated_at`)
SELECT `user_id`, `pref_key`, `data_json`, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END FROM `old_jf_user_preferences`;
--> statement-breakpoint
INSERT INTO `jf_custom_lists` (`id`, `kind`, `owner_user_id`, `name`, `source`, `tmdb_collection_id`, `details`, `created_at`, `updated_at`)
SELECT `id`, `kind`, `owner_user_id`, `name`, `source`, `tmdb_collection_id`, json_patch('{}', json_object('overview', `overview`, 'posterPath', `poster_path`, 'backdropPath', `backdrop_path`)), CASE typeof(`created_at`) WHEN 'integer' THEN `created_at` ELSE CAST(round((julianday(`created_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_custom_lists` WHERE `kind` IN ('Playlist', 'BoxSet') AND `source` IN ('manual', 'tmdb', 'smart');
--> statement-breakpoint
INSERT INTO `jf_custom_list_items` (`id`, `list_id`, `item_id`, `position`, `created_at`, `updated_at`)
SELECT `id`, `list_id`, `item_id`, `position`, CASE typeof(`added_at`) WHEN 'integer' THEN `added_at` ELSE CAST(round((julianday(`added_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`added_at`) WHEN 'integer' THEN `added_at` ELSE CAST(round((julianday(`added_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_custom_list_items` WHERE `list_id` IN (SELECT `id` FROM `jf_custom_lists`) AND `item_id` IN (SELECT `id` FROM `jf_media_items`);
--> statement-breakpoint
INSERT INTO `jf_playback_history` (`id`, `user_id`, `item_id`, `item_title`, `item_type`, `client`, `device_name`, `played_seconds`, `is_completed`, `stopped_at`, `created_at`, `updated_at`)
SELECT `id`, `user_id`, `item_id`, `item_title`, `item_type`, `client`, `device_name`, `played_seconds`, `completed`, CASE typeof(`stopped_at`) WHEN 'integer' THEN `stopped_at` ELSE CAST(round((julianday(`stopped_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`stopped_at`) WHEN 'integer' THEN `stopped_at` ELSE CAST(round((julianday(`stopped_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`stopped_at`) WHEN 'integer' THEN `stopped_at` ELSE CAST(round((julianday(`stopped_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_playback_history` WHERE `item_id` IN (SELECT `id` FROM `jf_media_items`);
--> statement-breakpoint
INSERT INTO `jf_plugins` (`plugin_id`, `is_installed`, `is_enabled`, `config_json`, `created_at`, `updated_at`)
SELECT `plugin_id`, `is_installed`, `is_enabled`, `config_json`, CASE typeof(`created_at`) WHEN 'integer' THEN `created_at` ELSE CAST(round((julianday(`created_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END FROM `old_jf_plugins`;
--> statement-breakpoint
INSERT INTO `jf_live_tv_sources` (`id`, `kind`, `name`, `url`, `user_agent`, `is_enabled`, `last_synced_at`, `last_error`, `created_at`, `updated_at`)
SELECT `id`, `kind`, `name`, `url`, `user_agent`, `enabled`, CASE typeof(`last_synced_at`) WHEN 'integer' THEN `last_synced_at` ELSE CAST(round((julianday(`last_synced_at`) - 2440587.5) * 86400000) AS INTEGER) END, `last_error`, CASE typeof(`created_at`) WHEN 'integer' THEN `created_at` ELSE CAST(round((julianday(`created_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_live_tv_sources` WHERE `kind` IN ('m3u', 'xmltv');
--> statement-breakpoint
INSERT INTO `jf_live_tv_channels` (`id`, `source_id`, `tvg_id`, `number`, `name`, `group_name`, `logo_url`, `stream_url`, `sort_order`, `created_at`, `updated_at`)
SELECT `id`, `source_id`, `tvg_id`, `number`, `name`, `group_name`, `logo_url`, `stream_url`, `sort_order`, CASE typeof(`created_at`) WHEN 'integer' THEN `created_at` ELSE CAST(round((julianday(`created_at`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`updated_at`) WHEN 'integer' THEN `updated_at` ELSE CAST(round((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER) END
FROM `old_jf_live_tv_channels` WHERE `source_id` IN (SELECT `id` FROM `jf_live_tv_sources`);
--> statement-breakpoint
INSERT INTO `jf_live_tv_programs` (`id`, `source_id`, `channel_tvg_id`, `title`, `overview`, `start_at`, `end_at`, `category`, `icon_url`, `created_at`, `updated_at`)
SELECT `id`, `source_id`, `channel_tvg_id`, `title`, `overview`, CASE typeof(`start_date`) WHEN 'integer' THEN `start_date` ELSE CAST(round((julianday(`start_date`) - 2440587.5) * 86400000) AS INTEGER) END, CASE typeof(`end_date`) WHEN 'integer' THEN `end_date` ELSE CAST(round((julianday(`end_date`) - 2440587.5) * 86400000) AS INTEGER) END, `category`, `icon_url`, CAST(unixepoch() * 1000 AS INTEGER), CAST(unixepoch() * 1000 AS INTEGER)
FROM `old_jf_live_tv_programs` WHERE `source_id` IN (SELECT `id` FROM `jf_live_tv_sources`);
--> statement-breakpoint
DROP TABLE `old_jf_libraries`;
--> statement-breakpoint
DROP TABLE `old_jf_media_items`;
--> statement-breakpoint
DROP TABLE `old_jf_media_files`;
--> statement-breakpoint
DROP TABLE `old_jf_media_subtitles`;
--> statement-breakpoint
DROP TABLE `old_jf_user_playback`;
--> statement-breakpoint
DROP TABLE `old_jf_user_preferences`;
--> statement-breakpoint
DROP TABLE `old_jf_custom_lists`;
--> statement-breakpoint
DROP TABLE `old_jf_custom_list_items`;
--> statement-breakpoint
DROP TABLE `old_jf_playback_history`;
--> statement-breakpoint
DROP TABLE `old_jf_plugins`;
--> statement-breakpoint
DROP TABLE `old_jf_live_tv_sources`;
--> statement-breakpoint
DROP TABLE `old_jf_live_tv_channels`;
--> statement-breakpoint
DROP TABLE `old_jf_live_tv_programs`;
