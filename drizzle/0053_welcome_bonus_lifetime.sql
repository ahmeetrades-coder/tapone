-- Welcome bonus counts in lifetime earnings (owner order 2026-12-16):
-- past claims were balance-only, so add each user's recorded
-- welcome_bonus transaction total to total_earned_cents once. Users
-- who never claimed have no such transaction and are untouched.
-- Audit fix #35: the __migration_once guard makes this file itself
-- rerun-safe — even if the migration bookkeeping were lost and the
-- file ran again, the guard row already says done and nobody is
-- counted twice. (The runner also wraps the file in one transaction
-- with its bookkeeping row, so a crash rolls everything back.)
CREATE TABLE IF NOT EXISTS __migration_once (
  name TEXT PRIMARY KEY,
  done INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT OR IGNORE INTO __migration_once (name, done)
VALUES ('0053_welcome_bonus_lifetime', 0);
--> statement-breakpoint
UPDATE users
SET total_earned_cents = total_earned_cents + COALESCE((
  SELECT SUM(amount_cents) FROM transactions
  WHERE transactions.user_id = users.id
    AND transactions.kind = 'welcome_bonus'
), 0)
WHERE EXISTS (
  SELECT 1 FROM __migration_once
  WHERE name = '0053_welcome_bonus_lifetime' AND done = 0
)
AND EXISTS (
  SELECT 1 FROM transactions
  WHERE transactions.user_id = users.id
    AND transactions.kind = 'welcome_bonus'
);
--> statement-breakpoint
UPDATE __migration_once SET done = 1
WHERE name = '0053_welcome_bonus_lifetime';
