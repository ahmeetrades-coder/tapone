ALTER TABLE `email_deliveries` ADD `priority` integer DEFAULT 2 NOT NULL;
--> statement-breakpoint
ALTER TABLE `email_deliveries` ADD `dedupe_hash` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE INDEX `email_deliveries_dedupe_idx` ON `email_deliveries` (`dedupe_hash`, `created_at`);
--> statement-breakpoint
CREATE INDEX `email_deliveries_queue_idx` ON `email_deliveries` (`status`, `priority`, `id`);
