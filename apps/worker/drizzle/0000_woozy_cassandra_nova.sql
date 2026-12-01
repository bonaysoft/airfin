CREATE TABLE `libraries` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`collection_type` text NOT NULL,
	`storage_id` text NOT NULL,
	`root_folder_id` text DEFAULT 'root' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `media_files` (
	`id` text PRIMARY KEY NOT NULL,
	`media_item_id` text NOT NULL,
	`storage_id` text NOT NULL,
	`remote_id` text NOT NULL,
	`remote_path` text NOT NULL,
	`file_name` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`container` text NOT NULL,
	`media_info_json` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`media_item_id`) REFERENCES `media_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_media_files_storage_remote` ON `media_files` (`storage_id`,`remote_id`);--> statement-breakpoint
CREATE INDEX `idx_media_files_item` ON `media_files` (`media_item_id`);--> statement-breakpoint
CREATE INDEX `idx_media_files_path` ON `media_files` (`storage_id`,`remote_path`);--> statement-breakpoint
CREATE TABLE `media_items` (
	`id` text PRIMARY KEY NOT NULL,
	`library_id` text NOT NULL,
	`parent_id` text,
	`series_id` text,
	`season_id` text,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`original_title` text,
	`sort_title` text NOT NULL,
	`overview` text,
	`year` integer,
	`premiere_date` text,
	`tmdb_id` integer,
	`imdb_id` text,
	`community_rating` real,
	`genres_json` text,
	`people_json` text,
	`studios_json` text,
	`poster_path` text,
	`backdrop_path` text,
	`still_path` text,
	`season_number` integer,
	`episode_number` integer,
	`runtime_ticks` integer,
	`date_added` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `libraries`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_media_items_library_type` ON `media_items` (`library_id`,`type`);--> statement-breakpoint
CREATE INDEX `idx_media_items_parent` ON `media_items` (`parent_id`);--> statement-breakpoint
CREATE INDEX `idx_media_items_series` ON `media_items` (`series_id`);--> statement-breakpoint
CREATE INDEX `idx_media_items_season` ON `media_items` (`season_id`);--> statement-breakpoint
CREATE INDEX `idx_media_items_tmdb` ON `media_items` (`library_id`,`type`,`tmdb_id`);--> statement-breakpoint
CREATE TABLE `media_subtitles` (
	`id` text PRIMARY KEY NOT NULL,
	`media_item_id` text,
	`media_file_id` text,
	`storage_id` text NOT NULL,
	`remote_id` text NOT NULL,
	`remote_path` text NOT NULL,
	`file_name` text NOT NULL,
	`language` text DEFAULT 'und' NOT NULL,
	`display_title` text NOT NULL,
	`codec` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`is_forced` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`media_item_id`) REFERENCES `media_items`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`media_file_id`) REFERENCES `media_files`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_media_subtitles_storage_remote` ON `media_subtitles` (`storage_id`,`remote_id`);--> statement-breakpoint
CREATE INDEX `idx_media_subtitles_item` ON `media_subtitles` (`media_item_id`);--> statement-breakpoint
CREATE INDEX `idx_media_subtitles_file` ON `media_subtitles` (`media_file_id`);--> statement-breakpoint
CREATE TABLE `sync_state` (
	`storage_id` text PRIMARY KEY NOT NULL,
	`cursor` text,
	`status` text DEFAULT 'idle' NOT NULL,
	`last_synced_at` text,
	`last_error` text,
	`items_added` integer DEFAULT 0 NOT NULL,
	`items_updated` integer DEFAULT 0 NOT NULL,
	`items_deleted` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_playback` (
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`position_ticks` integer DEFAULT 0 NOT NULL,
	`is_played` integer DEFAULT false NOT NULL,
	`play_count` integer DEFAULT 0 NOT NULL,
	`last_played_at` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `item_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `media_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_user_playback_user` ON `user_playback` (`user_id`);--> statement-breakpoint
CREATE TABLE `user_sessions` (
	`token` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client` text,
	`device_name` text,
	`device_id` text,
	`app_version` text,
	`created_at` text NOT NULL,
	`last_active_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_user_sessions_user_id` ON `user_sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`password_hash` text NOT NULL,
	`password_salt` text NOT NULL,
	`is_admin` integer DEFAULT false NOT NULL,
	`allowed_library_ids` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);