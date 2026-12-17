-- One held withdrawal per user (owner fix #70, 2026-12-17): two
-- simultaneous withdrawal requests from an unverified user could
-- both pass the "already held?" check and create two
-- awaiting_verification holds. A unique partial index makes the
-- second insert fail; the action refunds that deduction and returns
-- the existing held withdrawal instead.
-- Legacy duplicates (if any) are resolved first: the earliest held
-- withdrawal stays held, later duplicates are rejected and their
-- amount is refunded to the balance with a History row, so no money
-- is ever stuck.
-- Audit fix #35: the __migration_once guard makes the refund half
-- rerun-safe — if this file ever ran again after completing, the
-- guard says done and no second refund can land. (The runner also
-- wraps the file in one transaction with its bookkeeping row, so a
-- crash between the refund and the reject rolls both back.)
CREATE TABLE IF NOT EXISTS __migration_once (
  name TEXT PRIMARY KEY,
  done INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT OR IGNORE INTO __migration_once (name, done)
VALUES ('0058_one_held_withdrawal', 0);
--> statement-breakpoint
INSERT INTO transactions (user_id, kind, amount_cents, note, created_at)
SELECT w.user_id, 'withdrawal_refund', w.amount_cents,
       'Withdrawal refunded — duplicate held request removed', CAST(strftime('%s','now') AS INTEGER) * 1000
FROM withdrawals w
WHERE w.status = 'awaiting_verification'
  AND EXISTS (
    SELECT 1 FROM __migration_once
    WHERE name = '0058_one_held_withdrawal' AND done = 0
  )
  AND EXISTS (
    SELECT 1 FROM withdrawals earlier
    WHERE earlier.user_id = w.user_id
      AND earlier.status = 'awaiting_verification'
      AND earlier.id < w.id
  );
--> statement-breakpoint
UPDATE users
SET balance_cents = balance_cents + COALESCE((
  SELECT SUM(w.amount_cents) FROM withdrawals w
  WHERE w.user_id = users.id
    AND w.status = 'awaiting_verification'
    AND EXISTS (
      SELECT 1 FROM withdrawals earlier
      WHERE earlier.user_id = w.user_id
        AND earlier.status = 'awaiting_verification'
        AND earlier.id < w.id
    )
), 0)
WHERE EXISTS (
  SELECT 1 FROM __migration_once
  WHERE name = '0058_one_held_withdrawal' AND done = 0
)
AND EXISTS (
  SELECT 1 FROM withdrawals w
  WHERE w.user_id = users.id
    AND w.status = 'awaiting_verification'
    AND EXISTS (
      SELECT 1 FROM withdrawals earlier
      WHERE earlier.user_id = w.user_id
        AND earlier.status = 'awaiting_verification'
        AND earlier.id < w.id
    )
);
--> statement-breakpoint
UPDATE withdrawals
SET status = 'rejected',
    admin_note = 'Duplicate held withdrawal removed — amount returned to balance.',
    decided_at = CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE status = 'awaiting_verification'
  AND EXISTS (
    SELECT 1 FROM __migration_once
    WHERE name = '0058_one_held_withdrawal' AND done = 0
  )
  AND EXISTS (
    SELECT 1 FROM withdrawals earlier
    WHERE earlier.user_id = withdrawals.user_id
      AND earlier.status = 'awaiting_verification'
      AND earlier.id < withdrawals.id
  );
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS withdrawals_one_held_per_user_idx
  ON withdrawals (user_id) WHERE status = 'awaiting_verification';
--> statement-breakpoint
UPDATE __migration_once SET done = 1
WHERE name = '0058_one_held_withdrawal';
