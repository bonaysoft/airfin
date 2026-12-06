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
