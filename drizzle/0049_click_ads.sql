-- Click Ads (owner order 2026-12-12): the Adsterra pop-under
-- Click Ads section replaces the old video-ad section everywhere.
--
-- click_ad_clicks is one row per ad click: the server mints a
-- session when the user taps "Click Ad" and flips it to
-- "credited" when the user returns after 10+ seconds (returning
-- sooner flips it to "rejected", no credit) — the flip is what
-- makes a refresh, double tap or replayed request unable to
-- credit the same click twice. ip is the connection IP the click
-- started from: the 20-completed-clicks-per-hour cap is counted
-- by IP, not account. Amounts are MILLICENTS (thousandths of a
-- cent) because the per-click user share is sub-cent ($0.001 at
-- the default gross); whole cents are only ever paid into the
-- balance once 1,000 millicents accumulate.
-- users.click_ads_paid_cents is the high-water mark of whole
-- cents already paid out, so the same millicents are never paid
-- twice. It starts at 0: Click Ads earnings are fresh, and whole
-- cents already paid into balances by the old section stay paid.
CREATE TABLE click_ad_clicks (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  gross_millicents INTEGER NOT NULL DEFAULT 0,
  user_millicents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  credited_at INTEGER
);
--> statement-breakpoint
CREATE INDEX click_ad_clicks_ip_idx ON click_ad_clicks (ip, status, credited_at);
--> statement-breakpoint
CREATE INDEX click_ad_clicks_user_idx ON click_ad_clicks (user_id, status);
--> statement-breakpoint
ALTER TABLE users ADD COLUMN click_ads_paid_cents INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
DROP TABLE IF EXISTS watch_ad_views;
--> statement-breakpoint
ALTER TABLE users DROP COLUMN watch_ads_paid_cents;
--> statement-breakpoint
-- Carry the owner's saved gross value over to the new setting key
-- (a deliberately customised amount is never lost), then remove
-- the old key.
INSERT INTO settings (key, value)
  SELECT 'click_ads_gross_millicents', value FROM settings
  WHERE key = 'watch_ads_gross_millicents'
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
--> statement-breakpoint
DELETE FROM settings WHERE key = 'watch_ads_gross_millicents';
