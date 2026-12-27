CREATE TABLE `activity_signals` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`kind` text,
	`item_id` text,
	`item_type` text,
	`source_id` text,
	`with_ids` text,
	`name` text,
	`date` text,
	`day_of_week` text,
	`minute` text,
	`planned_minute` text,
	`end_minute` text,
	`approximate` text,
	`recorded_at` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `activity_signals_user_id_idx` ON `activity_signals` (`user_id`);--> statement-breakpoint
CREATE TABLE `ai_usage` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`total` text,
	`months` text,
	`days` text,
	`sources` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_usage_user_id_idx` ON `ai_usage` (`user_id`);--> statement-breakpoint
CREATE TABLE `api_tokens` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`token_hash` text,
	`name` text,
	`prefix` text,
	`last_used_at` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `api_tokens_user_id_idx` ON `api_tokens` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_tokens_token_hash_unique` ON `api_tokens` (`token_hash`);--> statement-breakpoint
CREATE TABLE `availability_rules` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`kind` text,
	`days` text,
	`start_time` text,
	`end_time` text,
	`activity` text,
	`note` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `availability_rules_user_id_idx` ON `availability_rules` (`user_id`);--> statement-breakpoint
CREATE TABLE `data_keys` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`wrapped` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `events` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`list_id` integer,
	`linked_at` text,
	`title` text,
	`notes` text,
	`location` text,
	`first_date` text,
	`time` text,
	`duration_minutes` text,
	`frequency` text,
	`days_of_week` text,
	`until_date` text,
	`resolved_days` text,
	`reminder_time` text,
	`remind_before` text,
	`snoozed_until` text,
	`reminders_sent` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`list_id`) REFERENCES `lists`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `events_user_id_idx` ON `events` (`user_id`);--> statement-breakpoint
CREATE INDEX `events_list_id_idx` ON `events` (`list_id`);--> statement-breakpoint
CREATE TABLE `items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`kind` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `items_user_id_idx` ON `items` (`user_id`);--> statement-breakpoint
CREATE TABLE `lists` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`kind` text NOT NULL,
	`area_id` integer,
	`linked_at` text,
	`title` text,
	`notes` text,
	`status` text,
	`completed_at` text,
	`deadline` text,
	`target_date` text,
	`headings` text,
	`tags` text,
	`hide_from_today` text,
	`icon` text,
	`color` text,
	`sort_order` text,
	`archived_at` text,
	`archive_keep` integer,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`area_id`) REFERENCES `lists`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "lists_kind" CHECK("lists"."kind" in ('area', 'project')),
	CONSTRAINT "lists_no_nested_area" CHECK("lists"."kind" = 'project' or "lists"."area_id" is null)
);
--> statement-breakpoint
CREATE INDEX `lists_user_id_idx` ON `lists` (`user_id`);--> statement-breakpoint
CREATE INDEX `lists_area_id_idx` ON `lists` (`area_id`);--> statement-breakpoint
CREATE TABLE `memories` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`text` text,
	`category` text,
	`source` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `memories_user_id_idx` ON `memories` (`user_id`);--> statement-breakpoint
CREATE TABLE `push_devices` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`endpoint` text,
	`keys` text,
	`label` text,
	`saved_at` text,
	`retry` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `push_devices_user_id_idx` ON `push_devices` (`user_id`);--> statement-breakpoint
CREATE TABLE `sync_ops` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`op` text,
	`local` integer,
	`status` text,
	`body` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sync_ops_user_id_op_idx` ON `sync_ops` (`user_id`,`op`);--> statement-breakpoint
CREATE INDEX `sync_ops_user_id_local_idx` ON `sync_ops` (`user_id`,`local`);--> statement-breakpoint
CREATE TABLE `time_blocks` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`todo_id` integer,
	`linked_at` text,
	`date` text,
	`start_time` text,
	`end_time` text,
	`firmness` text,
	`auto_scheduled` text,
	`happened` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`todo_id`) REFERENCES `todos`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `time_blocks_user_id_idx` ON `time_blocks` (`user_id`);--> statement-breakpoint
CREATE INDEX `time_blocks_todo_id_idx` ON `time_blocks` (`todo_id`);--> statement-breakpoint
CREATE TABLE `todos` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`list_id` integer,
	`linked_at` text,
	`title` text,
	`notes` text,
	`status` text,
	`completed_at` text,
	`when_date` text,
	`deadline` text,
	`evening` text,
	`someday` text,
	`priority` text,
	`minutes` text,
	`took_minutes` text,
	`took_at` text,
	`heading_id` text,
	`tags` text,
	`checklist` text,
	`repeat_rule` text,
	`series_id` text,
	`next_round_on` text,
	`skipped` text,
	`prayer_key` text,
	`done_dates` text,
	`reminder_time` text,
	`remind_before` text,
	`snoozed_until` text,
	`reminders_sent` text,
	`remind_at` text,
	`no_auto_remind` text,
	`sort_order` text,
	`archived_at` text,
	`archive_keep` integer,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`list_id`) REFERENCES `lists`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `todos_user_id_idx` ON `todos` (`user_id`);--> statement-breakpoint
CREATE INDEX `todos_list_id_idx` ON `todos` (`list_id`);--> statement-breakpoint
CREATE TABLE `user_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`extra` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`remind_summary_sent_on` text,
	FOREIGN KEY (`id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_settings_user_id_unique` ON `user_settings` (`user_id`);