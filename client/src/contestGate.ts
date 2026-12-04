// Contest unlock gate for the Daily Contest and Affiliate Contest
// (owner orders 2026-11-28 + 2026-12-04). Both contest sections stay
// LOCKED until the user's LIFETIME total earnings reach the amount
// the owner sets in Admin → Settings → Money (default $1.00).
// Cumulative — it does not matter how long it takes (a minute or
// ten days); earnings keep counting toward the amount. The unlock
// is permanent: once a user unlocks, the server stores a flag
// (users.contest_unlocked) that never clears, so raising the gate
// later never re-locks them. The gate amount and the flag come from
// the server (getDailyContest / getAffiliateContest return
// unlockCents + contestUnlocked) — nothing here is the source of
// truth any more. DEFAULT_CONTEST_UNLOCK_CENTS is only the fallback
// when the server sends nothing usable.
//
// Pure functions only — no React, no DOM — so the scratch-DB smoke
// test can import and check them directly.

export const DEFAULT_CONTEST_UNLOCK_CENTS = 100;

export function isContestUnlocked(
  lifetimeEarnedCents: number,
  unlockCents: number,
  contestUnlocked?: boolean | number,
): boolean {
  if (contestUnlocked === true || contestUnlocked === 1) return true;
  const threshold = unlockCents > 0 ? unlockCents : DEFAULT_CONTEST_UNLOCK_CENTS;
  return lifetimeEarnedCents >= threshold;
}

export function contestUnlockProgress(
  lifetimeEarnedCents: number,
  unlockCents: number,
): {
  earnedCents: number;
  remainingCents: number;
  percent: number;
} {
  const earnedCents = Math.max(0, lifetimeEarnedCents);
  const threshold = unlockCents > 0 ? unlockCents : DEFAULT_CONTEST_UNLOCK_CENTS;
  return {
    earnedCents,
    remainingCents: Math.max(0, threshold - earnedCents),
    percent: Math.min(100, (earnedCents / threshold) * 100),
  };
}
