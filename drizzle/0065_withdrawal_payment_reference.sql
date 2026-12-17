-- Missing D / retest #46 (owner order 2026-12-17): withdrawal
-- approval records the external payment reference (transaction /
-- receipt number) as proof of payment; one reference can settle
-- exactly one withdrawal, so the same payment can never be used
-- to approve two withdrawals.
ALTER TABLE withdrawals ADD COLUMN payment_reference TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS withdrawals_payment_reference_idx ON withdrawals (payment_reference) WHERE payment_reference <> '';
