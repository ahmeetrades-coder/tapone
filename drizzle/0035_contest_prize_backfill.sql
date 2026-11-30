-- One-time backfill tables: past contest prizes -> lifetime earnings
-- (owner order 2026-11-30). backfill_runs is the once-only marker
-- (key = 'contest_prize_lifetime_v1') plus the audit summary;
-- contest_prize_backfill is one row per user backfilled, written in
-- the same batch as that user's total update, so a re-run after an
-- interrupted first run can never add the same prize twice. See
-- server/src/schema.ts (backfillRuns, contestPrizeBackfill) and
-- backfillContestPrizeLifetime in server/src/actions.ts. The backfill
-- itself runs at server boot (server/src/server.ts), NOT in this
-- migration, because it must run checkLevelUps (TypeScript) for
-- affected users. This file only creates the tables; it moves no
-- money and no totals.
CREATE TABLE backfill_runs (
  key TEXT PRIMARY KEY NOT NULL,
  ran_at INTEGER NOT NULL,
  total_cents INTEGER NOT NULL DEFAULT 0,
  user_count INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT NOT NULL DEFAULT '[]'
);
--> statement-breakpoint
CREATE TABLE contest_prize_backfill (
  user_id INTEGER PRIMARY KEY,
  amount_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
