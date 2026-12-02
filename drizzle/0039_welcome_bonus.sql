-- Welcome bonus popup (owner order 2026-12-02): every NEW user gets a
-- one-time $1.00 bonus popup right after signup + login. The pending
-- flag lives on the user row (server-side), so closing the site or
-- switching device cannot lose it — the popup comes back on every
-- dashboard visit until the user clicks Continue and claimWelcomeBonus
-- flips the flag off. Old users NEVER get it: both columns default to
-- 0, and only the two signup paths (Google + email) set
-- welcome_bonus_pending = 1 at account creation. welcome_bonus_claimed
-- records that the bonus was paid, so a repeat claim can answer
-- "already claimed" without crediting twice.
ALTER TABLE users ADD COLUMN welcome_bonus_pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN welcome_bonus_claimed INTEGER NOT NULL DEFAULT 0;
