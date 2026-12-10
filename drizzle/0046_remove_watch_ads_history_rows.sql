-- Watch Ads History rows (owner order 2026-12-11): the +$0.01
-- whole-cent payout rows confused users (they read as $0.01 per ad;
-- the real per-ad share is $0.003 and the balance only holds whole
-- cents). New rows have already stopped — completeWatchAd no longer
-- inserts them — and this deletes the OLD rows: every user,
-- including the owner's $0.01 row.
-- Balances (balance_cents), lifetime earnings (total_earned_cents),
-- watch_ads_paid_cents and the postbacks audit rows are NOT touched:
-- only History (transactions) rows go.
DELETE FROM transactions WHERE kind = 'offer_credit' AND note = 'Watch Ads';
