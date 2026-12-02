-- Per-user display currency (owner order 2026-12-02).
--
-- Adds users.currency (TEXT, default 'USD'). Every account opens in
-- USD until the user picks their account country's currency from
-- Profile -> Currency. Amounts stay STORED in USD cents — this column
-- only changes how amounts are DISPLAYED to that user. Old rows
-- default to 'USD', so nothing changes for existing users until they
-- pick a currency themselves.
ALTER TABLE users ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD';
--> statement-breakpoint
