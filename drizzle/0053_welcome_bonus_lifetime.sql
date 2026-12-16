-- Welcome bonus counts in lifetime earnings (owner order 2026-12-16):
-- past claims were balance-only, so add each user's recorded
-- welcome_bonus transaction total to total_earned_cents once. This
-- migration runs once (migration bookkeeping), before any new claim
-- can run under the new code, so nobody is counted twice. Users who
-- never claimed have no such transaction and are untouched.
UPDATE users
SET total_earned_cents = total_earned_cents + COALESCE((
  SELECT SUM(amount_cents) FROM transactions
  WHERE transactions.user_id = users.id
    AND transactions.kind = 'welcome_bonus'
), 0)
WHERE EXISTS (
  SELECT 1 FROM transactions
  WHERE transactions.user_id = users.id
    AND transactions.kind = 'welcome_bonus'
);
