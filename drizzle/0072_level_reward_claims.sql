-- Level reward exactly-once (#26, owner order 2026-12-18): a
-- unique claim row per user+title, written in the SAME batch as
-- the balance increment and the ledger row. Crash anywhere rolls
-- the whole batch back; retry after crash pays exactly once.
CREATE TABLE IF NOT EXISTS level_reward_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title_name TEXT NOT NULL,
  title_level INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS level_reward_claims_user_title_idx
  ON level_reward_claims (user_id, title_name);
--> statement-breakpoint
INSERT OR IGNORE INTO level_reward_claims (user_id, title_name, title_level, amount_cents, created_at)
  SELECT users.id, je.value, 0, 0, users.created_at
  FROM users, json_each(users.title_rewards_paid_json) AS je
  WHERE je.type = 'text';
