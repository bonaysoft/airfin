CREATE TABLE `live_tv_channels` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`tvg_id` text,
	`number` text,
	`name` text NOT NULL,
	`group_name` text,
	`logo_url` text,
	`stream_url` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `live_tv_sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_live_tv_channels_source` ON `live_tv_channels` (`source_id`);--> statement-breakpoint
CREATE INDEX `idx_live_tv_channels_tvg` ON `live_tv_channels` (`tvg_id`);--> statement-breakpoint
CREATE TABLE `live_tv_programs` (
	`id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`channel_tvg_id` text NOT NULL,
	`title` text NOT NULL,
	`overview` text,
	`start_date` text NOT NULL,
	`end_date` text NOT NULL,
	`category` text,
	`icon_url` text,
	FOREIGN KEY (`source_id`) REFERENCES `live_tv_sources`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_live_tv_programs_source` ON `live_tv_programs` (`source_id`);--> statement-breakpoint
CREATE INDEX `idx_live_tv_programs_channel_time` ON `live_tv_programs` (`channel_tvg_id`,`start_date`,`end_date`);--> statement-breakpoint
CREATE TABLE `live_tv_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`user_agent` text,
	`enabled` integer DEFAULT true NOT NULL,
	`last_synced_at` text,
	`last_error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
