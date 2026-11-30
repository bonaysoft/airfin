ALTER TABLE `custom_lists` ADD `tmdb_collection_id` integer;--> statement-breakpoint
ALTER TABLE `custom_lists` ADD `poster_path` text;--> statement-breakpoint
ALTER TABLE `custom_lists` ADD `backdrop_path` text;--> statement-breakpoint
ALTER TABLE `custom_lists` ADD `source` text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_custom_lists_tmdb_collection` ON `custom_lists` (`tmdb_collection_id`);--> statement-breakpoint
ALTER TABLE `media_items` ADD `tmdb_collection_id` integer;--> statement-breakpoint
CREATE INDEX `idx_media_items_tmdb_collection` ON `media_items` (`tmdb_collection_id`);