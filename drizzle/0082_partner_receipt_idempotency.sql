-- Fix1031b #17: partner receipt dohri click se dohri entry na
-- banaye — client ki idempotency key par unique index (khali key
-- wali purani rows is se bahar hain).
ALTER TABLE `partner_receipts` ADD `idempotency_key` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `partner_receipts_idempotency_idx` ON `partner_receipts` (`idempotency_key`) WHERE `idempotency_key` <> '';
