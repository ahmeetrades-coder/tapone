// Audit #18 (owner approved 2026-12-19): blocked contest winner
// ka prize gum nahi hoga aur paid bhi nahi likha jayega — agla
// banda usi rank/prize par aayega. Daily + Affiliate dono.
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as schema from "../server/src/schema";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "tapone-c18-")), "t.db");
const A = await import("../server/src/actions");
const { Actions } = A;

const sqlite = new Database(":memory:");
for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()) {
  for (const stmt of readFileSync(join("drizzle", file), "utf8").split("--> statement-breakpoint")) {
    const t = stmt.trim(); if (!t) continue;
    try { sqlite.exec(t); } catch (e) { if (!/duplicate column name|already exists/i.test(String(e))) throw e; }
  }
}
const rawDb = drizzle(sqlite, { schema });
const db = Object.assign(rawDb, { batch: async (statements: unknown[]) => {
  const execOne = (stmt: unknown): unknown => {
    const q = stmt as { sync?: () => unknown; all?: () => unknown; run?: () => unknown; config?: { returning?: unknown; fields?: unknown } };
    if (typeof q.sync === "function") return q.sync();
    if ((q.config?.returning || q.config?.fields) && q.all) return q.all();
    if (q.run) return q.run(); if (q.all) return q.all(); return stmt;
  };
  sqlite.exec("BEGIN IMMEDIATE");
  try { const out = statements.map(execOne); sqlite.exec("COMMIT"); return out; }
  catch (e) { sqlite.exec("ROLLBACK"); throw e; }
} });
const ctx = { db: () => db, clientIp: "127.0.0.1", invalidateQueries: () => {},
  blobs: { put: async () => {}, getUrl: async (k: string) => `blob://${k}`, delete: async () => {} } } as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (Actions as Record<string, { handler: (c: never, a: never) => Promise<any> }>)[action]!.handler(ctx, args as never);

const now = Date.now();
const utcDayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
function mondayKey(ms: number) {
  const d = new Date(ms);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  return utcDayKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday));
}
const yesterdayKey = utcDayKey(now - 86400000);
const lastWeekKey = mondayKey(now - 7 * 86400000);

function seedUser(id: number, blocked: number, referredBy: number | null = null) {
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,blocked,country_code,contest_unlocked,referred_by_id,last_seen_at,created_at)
    VALUES (${id},'U-${id}','user${id}','user${id}@example.com','REF${id}','OT-${id}',0,0,1,${blocked},'PK',1,${referredBy ?? "NULL"},${now},${now - 30 * 86400000})`);
}
function setSetting(key: string, value: string) {
  sqlite.exec(`INSERT INTO settings (key,value) VALUES ('${key}','${value}') ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
}
const prizeRows = (kind: string) =>
  sqlite.query("SELECT user_id, amount_cents, note FROM transactions WHERE kind=? ORDER BY amount_cents DESC").all(kind) as any[];

beforeAll(async () => {
  A.clearSettingsCacheForTests();
  // Daily: blocked banda sab se zyada kamaya kal, phir do saaf banday.
  seedUser(1, 1); seedUser(2, 0); seedUser(3, 0);
  const yNoon = Date.parse(`${yesterdayKey}T12:00:00Z`);
  sqlite.exec(`INSERT INTO transactions (user_id,kind,amount_cents,note,created_at) VALUES
    (1,'offer_credit',900,'seed',${yNoon}), (2,'offer_credit',800,'seed',${yNoon + 1000}), (3,'offer_credit',700,'seed',${yNoon + 2000})`);
  // Affiliate: blocked referrer ke 2 valid invites, saaf referrer ka 1.
  seedUser(4, 1); seedUser(5, 0);
  seedUser(6, 0, 4); seedUser(7, 0, 4); seedUser(8, 0, 5);
  const wNoon = Date.parse(`${lastWeekKey}T12:00:00Z`) + 86400000;
  sqlite.exec(`INSERT INTO withdrawals (user_id,amount_cents,method,status,created_at,decided_at) VALUES
    (6,500,'easypaisa','approved',${wNoon},${wNoon}),
    (7,500,'easypaisa','approved',${wNoon + 1000},${wNoon + 1000}),
    (8,500,'easypaisa','approved',${wNoon + 2000},${wNoon + 2000})`);
  setSetting("daily_contest_start_day", yesterdayKey);
  setSetting("affiliate_contest_start_week", lastWeekKey);
  A.clearSettingsCacheForTests();
  await call("settleDueContests", {});
});

describe("#18 blocked winner prize gum nahi, agla banda rank par", () => {
  test("Daily: blocked Rank 1 wala bahar, agla Rank 1 prize $4.00 leta hai", () => {
    const rows = prizeRows("contest_prize");
    expect(rows.map((r) => [r.user_id, r.amount_cents])).toEqual([[2, 400], [3, 250]]);
    expect(rows[0].note).toContain("Rank #1");
    const s = sqlite.query("SELECT winners_json FROM daily_contest_settlements WHERE day_key=?").get(yesterdayKey) as any;
    const winners = JSON.parse(s.winners_json);
    expect(winners.map((w: any) => w.userId)).toEqual([2, 3]);
    expect(winners.reduce((sum: number, w: any) => sum + w.prizeCents, 0)).toBe(650);
  });
  test("Affiliate: blocked referrer bahar, saaf referrer Rank 1 prize $10.00 leta hai", () => {
    const rows = prizeRows("affiliate_contest_prize");
    expect(rows.map((r) => [r.user_id, r.amount_cents])).toEqual([[5, 1000]]);
    expect(rows[0].note).toContain("Rank #1");
    const s = sqlite.query("SELECT winners_json FROM affiliate_contest_settlements WHERE week_key=?").get(lastWeekKey) as any;
    const winners = JSON.parse(s.winners_json);
    expect(winners.map((w: any) => w.userId)).toEqual([5]);
  });
  test("dobara settle = dobara paisa nahi", async () => {
    await call("settleDueContests", {});
    expect(prizeRows("contest_prize").length).toBe(2);
    expect(prizeRows("affiliate_contest_prize").length).toBe(1);
  });
});

describe("#18 guard batch ke andar (settle hote waqt block)", () => {
  test("ek winner block niklay to poora batch rollback — marker/paisa kuch nahi", () => {
    const g = new Database(":memory:");
    g.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE users (id INTEGER PRIMARY KEY, blocked INTEGER, email_verified INTEGER, balance_cents INTEGER);
      CREATE TABLE settlements (day_key TEXT UNIQUE, winners_json TEXT);
      INSERT INTO users VALUES (1,1,1,0),(2,0,1,0);`);
    const guard = (ids: number[]) =>
      `INSERT INTO settings (key, value) SELECT 'contest_settle_guard', NULL
       WHERE (SELECT COUNT(*) FROM users WHERE id IN (${ids.join(",")})
         AND blocked = 0 AND email_verified = 1) <> ${ids.length}`;
    g.exec("BEGIN IMMEDIATE");
    expect(() => {
      g.exec(guard([1, 2]));
      g.exec("INSERT INTO settlements VALUES ('2026-12-18','[]')");
      g.exec("UPDATE users SET balance_cents = balance_cents + 400 WHERE id = 2");
    }).toThrow(/NOT NULL constraint failed: settings\.value/);
    g.exec("ROLLBACK");
    expect((g.query("SELECT count(*) AS n FROM settlements").get() as any).n).toBe(0);
    expect((g.query("SELECT balance_cents FROM users WHERE id=2").get() as any).balance_cents).toBe(0);
    // Saaray winner saaf hon to guard kuch nahi likhta, batch chalta hai.
    g.exec("BEGIN IMMEDIATE");
    g.exec(guard([2]));
    g.exec("INSERT INTO settlements VALUES ('2026-12-18','[]')");
    g.exec("COMMIT");
    expect((g.query("SELECT count(*) AS n FROM settings").get() as any).n).toBe(0);
    expect((g.query("SELECT count(*) AS n FROM settlements").get() as any).n).toBe(1);
  });
  test("dono contests guard + fresh dobara settle use karte hain", () => {
    const actions = readFileSync("server/src/actions.ts", "utf8");
    expect(actions.split("contestWinnersEligibleGuard(db, winners)").length - 1).toBe(2);
    expect(actions).toContain("settleDailyContestDayInner(db, dayKey, totalCents, attempt + 1)");
    expect(actions).toContain("settleAffiliateContestWeekInner(db, weekKey, totalCents, attempt + 1)");
    expect(actions).toContain("isContestWinnersGuardError(err) && attempt < 5");
  });
});
