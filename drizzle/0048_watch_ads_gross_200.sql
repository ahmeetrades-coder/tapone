-- Watch Ads reward $0.003 -> $0.001 (owner order 2026-12-11):
-- the gross value of ONE completed video view drops from 600 to
-- 200 millicents ($0.006 -> $0.002 gross), so the 50% user share
-- drops from $0.003 to $0.001 per view. The DB row overrides the
-- code default, so changing only DEFAULT_SETTINGS would NOT change
-- the live amount — this flips the saved row. Only touches the row
-- if it still holds the untouched default 600: a value the owner
-- deliberately customised in Admin is never overwritten. If no row
-- exists, nothing happens and the new code default 200 applies.
UPDATE settings SET value='200' WHERE key='watch_ads_gross_millicents' AND value='600';
