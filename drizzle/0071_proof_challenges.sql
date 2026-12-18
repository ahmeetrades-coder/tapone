-- Proof challenges (owner order 2026-12-18 #18 + #19):
-- Click Ads credit needs a server-issued one-time challenge, a
-- server-observed ad-open (smartlink redirect hit), a server-timed
-- away stamp and a mid-away heartbeat, in that order. Face scan
-- needs a server-issued challenge with a random direction order;
-- each step is recorded server-side as it happens.
ALTER TABLE click_ad_clicks ADD COLUMN challenge_hash TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE click_ad_clicks ADD COLUMN ad_opened_at INTEGER;
--> statement-breakpoint
ALTER TABLE click_ad_clicks ADD COLUMN away_heartbeat_at INTEGER;
--> statement-breakpoint
ALTER TABLE click_ad_clicks ADD COLUMN proof_step INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE click_ad_clicks ADD COLUMN device_hash TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS face_scan_challenges (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  challenge_hash TEXT NOT NULL DEFAULT '',
  step_order TEXT NOT NULL DEFAULT '[]',
  steps_json TEXT NOT NULL DEFAULT '[]',
  baseline_json TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  ip TEXT NOT NULL DEFAULT '',
  device_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS face_scan_challenges_user_idx ON face_scan_challenges (user_id, status);
