CREATE TABLE `account_delete_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`reason` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`requested_at` integer NOT NULL,
	`delete_after` integer NOT NULL,
	`decided_at` integer,
	`admin_note` text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_delete_requests_pending_user_idx` ON `account_delete_requests` (`user_id`) WHERE `status` = 'pending';
--> statement-breakpoint
CREATE INDEX `account_delete_requests_status_idx` ON `account_delete_requests` (`status`, `delete_after`);
