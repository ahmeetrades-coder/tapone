-- Contest unlock gate, Admin-adjustable (owner order 2026-12-04).
--
-- Adds users.contest_unlocked (INTEGER, default 0): 1 once the user
-- has unlocked the Daily + Affiliate contests — stays 1 forever,
-- even if the owner later raises the gate amount in Admin. The
-- backfill below unlocks every user whose lifetime earnings already
-- reach the $1.00 threshold in force right now, so nobody who
-- already unlocked loses it when the gate becomes adjustable.
ALTER TABLE users ADD COLUMN contest_unlocked INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE users SET contest_unlocked = 1 WHERE total_earned_cents >= 100;
--> statement-breakpoint
