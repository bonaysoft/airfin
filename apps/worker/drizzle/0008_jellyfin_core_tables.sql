-- Jellyfin core tables move under the `jf_` prefix. Renames keep rows in place and SQLite
-- rewrites the foreign keys that point at them. Tables that referenced `users` are rebuilt
-- without that foreign key, children dropped before parents so no cascade fires.
--> statement-breakpoint
ALTER TABLE `libraries` RENAME TO `jf_libraries`;
--> statement-breakpoint
ALTER TABLE `media_items` RENAME TO `jf_media_items`;
--> statement-breakpoint
ALTER TABLE `media_files` RENAME TO `jf_media_files`;
--> statement-breakpoint
ALTER TABLE `media_subtitles` RENAME TO `jf_media_subtitles`;
--> statement-breakpoint
ALTER TABLE `live_tv_sources` RENAME TO `jf_live_tv_sources`;
--> statement-breakpoint
ALTER TABLE `live_tv_channels` RENAME TO `jf_live_tv_channels`;
--> statement-breakpoint
ALTER TABLE `live_tv_programs` RENAME TO `jf_live_tv_programs`;
--> statement-breakpoint
DROP INDEX `idx_media_items_library_type`;
--> statement-breakpoint
DROP INDEX `idx_media_items_parent`;
--> statement-breakpoint
DROP INDEX `idx_media_items_series`;
--> statement-breakpoint
DROP INDEX `idx_media_items_season`;
--> statement-breakpoint
DROP INDEX `idx_media_items_tmdb`;
--> statement-breakpoint
DROP INDEX `idx_media_items_tmdb_collection`;
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_library_type` ON `jf_media_items` (`library_id`,`type`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_parent` ON `jf_media_items` (`parent_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_series` ON `jf_media_items` (`series_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_season` ON `jf_media_items` (`season_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_tmdb` ON `jf_media_items` (`library_id`,`type`,`tmdb_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_items_tmdb_collection` ON `jf_media_items` (`tmdb_collection_id`);
--> statement-breakpoint
DROP INDEX `uq_media_files_storage_remote`;
--> statement-breakpoint
DROP INDEX `idx_media_files_item`;
--> statement-breakpoint
DROP INDEX `idx_media_files_path`;
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_media_files_storage_remote` ON `jf_media_files` (`storage_id`,`remote_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_files_item` ON `jf_media_files` (`media_item_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_files_path` ON `jf_media_files` (`storage_id`,`remote_path`);
--> statement-breakpoint
DROP INDEX `uq_media_subtitles_storage_remote`;
--> statement-breakpoint
DROP INDEX `idx_media_subtitles_item`;
--> statement-breakpoint
DROP INDEX `idx_media_subtitles_file`;
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_media_subtitles_storage_remote` ON `jf_media_subtitles` (`storage_id`,`remote_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_subtitles_item` ON `jf_media_subtitles` (`media_item_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_media_subtitles_file` ON `jf_media_subtitles` (`media_file_id`);
--> statement-breakpoint
DROP INDEX `idx_live_tv_channels_source`;
--> statement-breakpoint
DROP INDEX `idx_live_tv_channels_tvg`;
--> statement-breakpoint
CREATE INDEX `idx_jf_live_tv_channels_source` ON `jf_live_tv_channels` (`source_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_live_tv_channels_tvg` ON `jf_live_tv_channels` (`tvg_id`);
--> statement-breakpoint
DROP INDEX `idx_live_tv_programs_source`;
--> statement-breakpoint
DROP INDEX `idx_live_tv_programs_channel_time`;
--> statement-breakpoint
CREATE INDEX `idx_jf_live_tv_programs_source` ON `jf_live_tv_programs` (`source_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_live_tv_programs_channel_time` ON `jf_live_tv_programs` (`channel_tvg_id`,`start_date`,`end_date`);
--> statement-breakpoint
CREATE TABLE `jf_user_playback` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`position_ticks` integer DEFAULT 0 NOT NULL,
	`is_played` integer DEFAULT false NOT NULL,
	`is_favorite` integer DEFAULT false NOT NULL,
	`play_count` integer DEFAULT 0 NOT NULL,
	`last_played_at` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `item_id`),
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `jf_user_playback` (`user_id`, `item_id`, `position_ticks`, `is_played`, `is_favorite`, `play_count`, `last_played_at`, `updated_at`) SELECT `user_id`, `item_id`, `position_ticks`, `is_played`, `is_favorite`, `play_count`, `last_played_at`, `updated_at` FROM `user_playback`;
--> statement-breakpoint
CREATE TABLE `jf_user_preferences` (
	`user_id` text NOT NULL,
	`pref_key` text NOT NULL,
	`data_json` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `pref_key`)
);
--> statement-breakpoint
INSERT INTO `jf_user_preferences` (`user_id`, `pref_key`, `data_json`, `updated_at`) SELECT `user_id`, `pref_key`, `data_json`, `updated_at` FROM `user_preferences`;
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
	`completed` integer DEFAULT false NOT NULL,
	`stopped_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `jf_playback_history` (`id`, `user_id`, `item_id`, `item_title`, `item_type`, `client`, `device_name`, `played_seconds`, `completed`, `stopped_at`) SELECT `id`, `user_id`, `item_id`, `item_title`, `item_type`, `client`, `device_name`, `played_seconds`, `completed`, `stopped_at` FROM `playback_history`;
--> statement-breakpoint
CREATE TABLE `jf_custom_lists` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`owner_user_id` text,
	`name` text NOT NULL,
	`overview` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`tmdb_collection_id` integer,
	`poster_path` text,
	`backdrop_path` text,
	`source` text DEFAULT 'manual' NOT NULL
);
--> statement-breakpoint
INSERT INTO `jf_custom_lists` (`id`, `kind`, `owner_user_id`, `name`, `overview`, `created_at`, `updated_at`, `tmdb_collection_id`, `poster_path`, `backdrop_path`, `source`) SELECT `id`, `kind`, `owner_user_id`, `name`, `overview`, `created_at`, `updated_at`, `tmdb_collection_id`, `poster_path`, `backdrop_path`, `source` FROM `custom_lists`;
--> statement-breakpoint
CREATE TABLE `jf_custom_list_items` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`item_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`added_at` text NOT NULL,
	FOREIGN KEY (`list_id`) REFERENCES `jf_custom_lists`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `jf_media_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `jf_custom_list_items` (`id`, `list_id`, `item_id`, `position`, `added_at`) SELECT `id`, `list_id`, `item_id`, `position`, `added_at` FROM `custom_list_items`;
--> statement-breakpoint
DROP TABLE `user_playback`;
--> statement-breakpoint
DROP TABLE `user_preferences`;
--> statement-breakpoint
DROP TABLE `playback_history`;
--> statement-breakpoint
DROP TABLE `custom_list_items`;
--> statement-breakpoint
DROP TABLE `custom_lists`;
--> statement-breakpoint
CREATE INDEX `idx_jf_user_playback_user` ON `jf_user_playback` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_playback_history_user` ON `jf_playback_history` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_playback_history_stopped` ON `jf_playback_history` (`stopped_at`);
--> statement-breakpoint
CREATE INDEX `idx_jf_custom_lists_kind` ON `jf_custom_lists` (`kind`);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_jf_custom_lists_tmdb_collection` ON `jf_custom_lists` (`tmdb_collection_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_custom_list_items_list` ON `jf_custom_list_items` (`list_id`);
--> statement-breakpoint
CREATE INDEX `idx_jf_custom_list_items_item` ON `jf_custom_list_items` (`item_id`);
--> statement-breakpoint
CREATE TABLE `jf_plugins` (
	`plugin_id` text PRIMARY KEY NOT NULL,
	`is_installed` integer,
	`is_enabled` integer,
	`config_json` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
-- Plugin state moves out of app_settings, where it was stored as `plugin:<id>` JSON.
INSERT INTO `jf_plugins` (`plugin_id`, `is_installed`, `is_enabled`, `config_json`, `created_at`, `updated_at`)
SELECT
	substr(`key`, 8),
	json_extract(`value`, '$.installed'),
	json_extract(`value`, '$.enabled'),
	json_extract(`value`, '$.config'),
	CAST(ROUND((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER),
	CAST(ROUND((julianday(`updated_at`) - 2440587.5) * 86400000) AS INTEGER)
FROM `app_settings`
WHERE `key` LIKE 'plugin:%';
--> statement-breakpoint
DELETE FROM `app_settings` WHERE `key` LIKE 'plugin:%';
