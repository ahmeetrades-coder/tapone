// Fix1031 #21: Admin alert dedupe DB mein, memory mein nahi.
// Pehle dedupe sirf ek in-process Map tha — har restart/redeploy
// par wohi alert (bell + email) dobara chala jata tha. Ab claim
// settings table ki ek row hai: key alert key ka hash (asal key
// kabhi store nahi hoti), value UTC din. Claim atomic hai
// (INSERT ... ON CONFLICT ... WHERE purana din <> aaj), is liye
// do process/restart ek saath bhi ek hi din mein doosra alert
// nahi bhej sakte. Ye rows settings load se excluded hain
// (actions.ts loadSettings) aur retention inhein saaf karti hai,
// is liye settings phoolti nahi.
import { createHash } from "node:crypto";

export const ALERT_DEDUPE_PREFIX = "admin_alert_dedupe_";

export function alertDedupeSettingKey(alertKey: string): string {
  return (
    ALERT_DEDUPE_PREFIX +
    createHash("sha256").update(alertKey).digest("hex").slice(0, 32)
  );
}

export function alertDayUtc(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/** Atomic claim SQL (positional ? params: setting key, day, day).
 *  RETURNING row aaya = claim jeeta, aaj pehli dafa hai. */
export const ALERT_CLAIM_SQL = `INSERT INTO settings (key, value) VALUES (?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value
  WHERE settings.value <> ?
  RETURNING key`;

type SyncDb = {
  query: (sql: string) => {
    get: (...params: string[]) => unknown;
    run: (...params: string[]) => unknown;
  };
};

/** Sync claim for server.ts (bun:sqlite handle). True = alert bhejo. */
export function claimAdminAlertDaySync(
  sqlite: SyncDb,
  alertKey: string,
  day = alertDayUtc(),
): boolean {
  const row = sqlite
    .query(ALERT_CLAIM_SQL)
    .get(alertDedupeSettingKey(alertKey), day, day);
  return row != null;
}

/** Bell insert fail ho jaye to claim wapis, taake retry ho sake. */
export function releaseAdminAlertDaySync(
  sqlite: SyncDb,
  alertKey: string,
  day = alertDayUtc(),
): void {
  try {
    sqlite
      .query("DELETE FROM settings WHERE key = ? AND value = ?")
      .run(alertDedupeSettingKey(alertKey), day);
  } catch {
    /* best-effort */
  }
}
