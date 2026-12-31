CREATE TABLE `contents` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL CHECK (`kind` IN ('text','blob')),
	`size` integer NOT NULL CHECK (`size` >= 0),
	`text` text,
	`created_at` integer NOT NULL,
	CHECK ((`kind` = 'text') = (`text` IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE `content_parts` (
	`content_id` text NOT NULL REFERENCES `contents`(`id`) ON DELETE CASCADE,
	`idx` integer NOT NULL CHECK (`idx` >= 0),
	`blob_key` text NOT NULL,
	`size` integer NOT NULL CHECK (`size` > 0),
	PRIMARY KEY (`content_id`, `idx`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `content_parts_blob_key` ON `content_parts` (`blob_key`);
--> statement-breakpoint
CREATE TABLE `items` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text REFERENCES `items`(`id`) ON DELETE RESTRICT,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`kind` text NOT NULL CHECK (`kind` IN ('file','folder')),
	`mime` text,
	`content_id` text REFERENCES `contents`(`id`) ON DELETE RESTRICT,
	`version` integer NOT NULL DEFAULT 1 CHECK (`version` >= 1),
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`trashed_at` integer,
	`original_parent_id` text REFERENCES `items`(`id`) ON DELETE SET NULL,
	CHECK ((`kind` = 'file') = (`content_id` IS NOT NULL)),
	CHECK ((`parent_id` IS NULL) = (`id` IN ('root','trash'))),
	CHECK ((`parent_id` IS 'trash') = (`trashed_at` IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `items_parent_name` ON `items` (`parent_id`, `name_key`) WHERE `parent_id` <> 'trash';
--> statement-breakpoint
CREATE INDEX `items_parent` ON `items` (`parent_id`);
--> statement-breakpoint
CREATE INDEX `items_content` ON `items` (`content_id`);
--> statement-breakpoint
INSERT INTO `items` (`id`, `parent_id`, `name`, `name_key`, `kind`, `created_at`, `updated_at`)
VALUES ('root', NULL, 'Workspace', 'workspace', 'folder', 0, 0), ('trash', NULL, 'Trash', 'trash', 'folder', 0, 0);
--> statement-breakpoint
CREATE TABLE `uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text REFERENCES `items`(`id`) ON DELETE SET NULL,
	`name` text NOT NULL,
	`size` integer NOT NULL CHECK (`size` >= 0),
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `upload_parts` (
	`upload_id` text NOT NULL REFERENCES `uploads`(`id`) ON DELETE CASCADE,
	`idx` integer NOT NULL CHECK (`idx` >= 0),
	`blob_key` text,
	`text` text,
	`size` integer NOT NULL CHECK (`size` > 0),
	PRIMARY KEY (`upload_id`, `idx`),
	CHECK ((`blob_key` IS NULL) <> (`text` IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `upload_parts_blob_key` ON `upload_parts` (`blob_key`);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL CHECK (json_valid(`value`))
);
--> statement-breakpoint
CREATE TABLE `terminal_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`line` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL,
	`action` text NOT NULL,
	`target` text NOT NULL,
	`result` text NOT NULL CHECK (`result` IN ('ok','refused','error'))
);
