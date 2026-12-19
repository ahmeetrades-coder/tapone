-- Audit #8: helper ka TapOne account link (apna withdrawal/face
-- khud decide karne ki rok naam par nahi, account par ho).
ALTER TABLE `admin_helpers` ADD `linked_user_id` integer;
--> statement-breakpoint
CREATE INDEX `admin_helpers_linked_user_idx` ON `admin_helpers` (`linked_user_id`);
