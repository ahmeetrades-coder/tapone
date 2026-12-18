-- Scale indexes (owner order 2026-12-18, 1 lakh -> 1 crore users
-- audit): seeded 100k-user benchmark showed these queries sorting
-- or scanning; each index below removes that scan. Index-only
-- migration: no data touched, safe on the live DB.
CREATE INDEX IF NOT EXISTS `users_verified_id_idx` ON `users` (`email_verified`,`id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `users_vpn_pending_idx` ON `users` (`vpn_checked`,`vpn_suspected`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `postbacks_status_id_idx` ON `postbacks` (`status`,`id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `withdrawals_status_amount_idx` ON `withdrawals` (`status`,`amount_cents`);
