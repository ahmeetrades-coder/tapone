-- Watch Ads (owner order 2026-12-10, HilltopAds VAST video ads).
--
-- watch_ad_views is one row per ad view: the server mints a session
-- when it hands the user a fresh ad and flips it to "credited" when
-- the video finishes — the flip is what makes a refresh, double tap
-- or replayed request unable to credit the same view twice. Amounts
-- are MILLICENTS (thousandths of a cent) because the per-view user
-- share is sub-cent ($0.003 at the default gross); whole cents are
-- only ever paid into the balance once 1,000 millicents accumulate.
-- users.watch_ads_paid_cents is the high-water mark of whole cents
-- already paid out, so the same millicents are never paid twice.
CREATE TABLE watch_ad_views (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  ad_id TEXT NOT NULL DEFAULT '',
  gross_millicents INTEGER NOT NULL DEFAULT 0,
  user_millicents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  credited_at INTEGER
);
--> statement-breakpoint
CREATE INDEX watch_ad_views_user_idx ON watch_ad_views (user_id, status);
--> statement-breakpoint
ALTER TABLE users ADD COLUMN watch_ads_paid_cents INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
