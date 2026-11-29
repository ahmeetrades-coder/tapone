-- Admin manual adjustments (owner order 2026-11-29, "Admin adjust"
-- patch): one durable row per admin add / reduce / set-to-zero, so a
-- manual adjustment is never a silent in-memory tweak and never a
-- fake account, fake withdrawal, or fake earning row. See
-- server/src/schema.ts (adminAdjustments) for the per-kind semantics.
-- The index is the read path: each consumer sums one user's rows for
-- one kind + one period (check-in replay, Daily Contest standings,
-- Affiliate Contest standings, affiliate-earnings totals).
CREATE TABLE admin_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  period_key TEXT NOT NULL DEFAULT '',
  delta_cents INTEGER NOT NULL DEFAULT 0,
  delta_count INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX admin_adjustments_user_kind_period_idx ON admin_adjustments (user_id, kind, period_key);
