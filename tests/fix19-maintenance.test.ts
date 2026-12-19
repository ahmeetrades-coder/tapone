// Fix19 #5/#6 (owner order 2026-12-18): maintenance ON par
// read-path paisa bhi ruke (contest prize, check-in bonus,
// Click Ads jama sub-cent, level reward — dashboard/home read
// par bhi na bante, switch band honay par mile), aur slow
// email paisa/login line na roke (lanes: money/auth/admin
// serial mehfooz, email/read alag).
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "tapone-f19-")), "t.db");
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
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

const now = Date.now();
function seedUser(id: number, balance: number, totalEarned: number, createdAt: number) {
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,face_verified,country_code,contest_unlocked,last_seen_at,created_at)
    VALUES (${id},'U-${id}','user${id}','user${id}@example.com','REF${id}','OT-${id}',${balance},${totalEarned},1,1,'PK',1,${now},${createdAt})`);
  const token = `sessf19-${id}`;
  sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',${id},${now},${now})`);
  return token;
}
const balanceOf = (id: number) =>
  (sqlite.query("SELECT balance_cents FROM users WHERE id=?").get(id) as any).balance_cents as number;
const txnCount = (id: number, kind: string) =>
  (sqlite.query("SELECT count(*) AS n FROM transactions WHERE user_id=? AND kind=?").get(id, kind) as any).n as number;
function setSetting(key: string, value: string) {
  sqlite.exec(`INSERT INTO settings (key,value) VALUES ('${key}','${value}') ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
}
const utcDayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
function mondayKey(ms: number) {
  const d = new Date(ms);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  return utcDayKey(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday));
}

let ownerToken = "";
let contestToken = "", checkinToken = "", levelToken = "", clickToken = "";
const yesterdayKey = utcDayKey(now - 86400000);
const lastWeekKey = mondayKey(now - 7 * 86400000);

beforeAll(async () => {
  A.clearSettingsCacheForTests();
  sqlite.exec("DELETE FROM settings WHERE key LIKE 'admin_%'");
  // Contest winner: kal (UTC) $5 kamaya, prize due hai.
  contestToken = seedUser(1, 500, 500, now - 3 * 86400000);
  const yesterdayNoonUtc = Date.parse(`${yesterdayKey}T12:00:00Z`);
  sqlite.exec(`INSERT INTO transactions (user_id,kind,amount_cents,note,created_at) VALUES (1,'offer_credit',500,'seed',${yesterdayNoonUtc})`);
  // Check-in: 2 ghantay pehle account, 1 ghanta pehle $1 kamaya
  // (Day 1 goal $1 pura, bonus $0.20 due).
  checkinToken = seedUser(2, 100, 100, now - 2 * 3600000);
  sqlite.exec(`INSERT INTO transactions (user_id,kind,amount_cents,note,created_at) VALUES (2,'offer_credit',100,'seed',${now - 3600000})`);
  // Level: lifetime $5 = Level 5, Bronze reward $5 due.
  levelToken = seedUser(3, 0, 500, now - 86400000);
  // Click Ads: 1000 millicents jama = 1 whole cent due.
  clickToken = seedUser(4, 0, 0, now - 86400000);
  sqlite.exec(`INSERT INTO click_ad_clicks (id,user_id,ip,gross_millicents,user_millicents,status,created_at,credited_at)
    VALUES ('f19-click-1',4,'127.0.0.1',2000,1000,'credited',${now - 3600000},${now - 3600000})`);

  setSetting("daily_contest_start_day", yesterdayKey);
  setSetting("affiliate_contest_start_week", lastWeekKey);
  A.clearSettingsCacheForTests();
  const owner = await call("adminLogin", { username: "admin", password: "test-owner-password-123" });
  ownerToken = owner.token;
  // Maintenance ON (Admin switch se hi, jaisay owner karega).
  await call("adminSetMaintenance", { adminToken: ownerToken, enabled: true });
});

describe("Fix19 #5 maintenance mein read-path paisa ruka", () => {
  test("dashboard read par contest prize settle/credit nahi hota", async () => {
    await call("getDashboard", { token: contestToken });
    await call("getDailyContest", { token: contestToken });
    await call("getAffiliateContest", { token: contestToken });
    expect(txnCount(1, "contest_prize")).toBe(0);
    expect(balanceOf(1)).toBe(500);
    const daily = sqlite.query("SELECT count(*) AS n FROM daily_contest_settlements WHERE day_key=?").get(yesterdayKey) as any;
    expect(daily.n).toBe(0);
    const weekly = sqlite.query("SELECT count(*) AS n FROM affiliate_contest_settlements WHERE week_key=?").get(lastWeekKey) as any;
    expect(weekly.n).toBe(0);
  });
  test("check-in read par bonus nahi bantaa", async () => {
    await call("getCheckin", { token: checkinToken });
    expect(txnCount(2, "checkin_bonus")).toBe(0);
    expect(balanceOf(2)).toBe(100);
  });
  test("level read par level reward nahi bantaa", async () => {
    await call("getLevel", { token: levelToken });
    expect(txnCount(3, "level_reward")).toBe(0);
    expect(balanceOf(3)).toBe(0);
  });
  test("Click Ads read par jama sub-cent whole cent nahi bantaa", async () => {
    await call("getClickAdsStatus", { token: clickToken });
    await call("getClickAdsStats", { token: clickToken });
    expect(txnCount(4, "click_ads")).toBe(0);
    expect(balanceOf(4)).toBe(0);
    const paid = sqlite.query("SELECT click_ads_paid_cents AS p FROM users WHERE id=4").get() as any;
    expect(paid.p).toBe(0);
  });
  test("switch band karna Admin se chalta hai, phir har ruka paisa milta hai", async () => {
    await call("adminSetMaintenance", { adminToken: ownerToken, enabled: false });
    // Contest prize + affiliate week settle (dashboard read).
    await call("getDashboard", { token: contestToken });
    expect(txnCount(1, "contest_prize")).toBe(1);
    expect(balanceOf(1)).toBeGreaterThan(500);
    const weekly = sqlite.query("SELECT count(*) AS n FROM affiliate_contest_settlements WHERE week_key=?").get(lastWeekKey) as any;
    expect(weekly.n).toBe(1);
    // Check-in bonus $0.20.
    await call("getCheckin", { token: checkinToken });
    expect(txnCount(2, "checkin_bonus")).toBe(1);
    expect(balanceOf(2)).toBe(120);
    // Level reward $5 (Bronze).
    await call("getLevel", { token: levelToken });
    expect(txnCount(3, "level_reward")).toBe(1);
    expect(balanceOf(3)).toBe(500);
    // Click Ads jama cent.
    await call("getClickAdsStatus", { token: clickToken });
    expect(txnCount(4, "click_ads")).toBe(1);
    expect(balanceOf(4)).toBe(1);
    // Dobara read = dobara paisa nahi.
    await call("getDashboard", { token: contestToken });
    await call("getCheckin", { token: checkinToken });
    await call("getLevel", { token: levelToken });
    await call("getClickAdsStatus", { token: clickToken });
    expect(txnCount(1, "contest_prize")).toBe(1);
    expect(txnCount(2, "checkin_bonus")).toBe(1);
    expect(txnCount(3, "level_reward")).toBe(1);
    expect(txnCount(4, "click_ads")).toBe(1);
  });
});

describe("Fix19 #6 lanes — slow email paisa/login line nahi rokti", () => {
  test("action lane classification: money default serial, email/auth/admin alag", () => {
    expect(A.actionLaneFor("requestWithdrawal")).toBe("money");
    expect(A.actionLaneFor("partnerCallback")).toBe("money");
    expect(A.actionLaneFor("adminDecideWithdrawal")).toBe("money");
    expect(A.actionLaneFor("redeemCode")).toBe("money");
    expect(A.actionLaneFor("koiNayaAction")).toBe("money");
    expect(A.actionLaneFor("signInWithEmail")).toBe("auth");
    expect(A.actionLaneFor("signInWithGoogle")).toBe("google"); // audit #15: Google network-wala kaam apni lane mein
    expect(A.actionLaneFor("adminLogin")).toBe("admin");
    expect(A.actionLaneFor("adminSetMaintenance")).toBe("admin");
    expect(A.actionLaneFor("resendEmailCode")).toBe("email");
    expect(A.actionLaneFor("signUpWithEmail")).toBe("email");
    expect(A.actionLaneFor("sendHelpMessage")).toBe("email");
    expect(A.actionLaneFor("adminBackfillVpnFlags")).toBe("email");
    expect(A.actionLaneFor("getDashboard")).toBe("read");
    expect(A.actionLaneFor("listSurveyFeed")).toBe("read");
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("createActionLaneRunner()");
    expect(server).toContain("actionLaneFor(actionName)");
  });

  test("atki email ke saath login + withdrawal aage badhay (deterministic mock)", async () => {
    const lanes = A.createActionLaneRunner();
    const order: string[] = [];
    let releaseEmail!: () => void;
    const emailGate = new Promise<void>((r) => { releaseEmail = r; });
    // Slow email: gate khulnay tak atki rahegi (koi timer nahi).
    const email = lanes.run("email", async () => {
      order.push("email-start");
      await emailGate;
      order.push("email-end");
      return "email";
    });
    const login = lanes.run("auth", async () => { order.push("login"); return "login"; });
    const withdrawal = lanes.run("money", async () => { order.push("withdrawal"); return "withdrawal"; });
    const postback = lanes.run("money", async () => { order.push("postback"); return "postback"; });
    // Email atki hai, phir bhi login/withdrawal/postback mukammal.
    expect(await login).toBe("login");
    expect(await withdrawal).toBe("withdrawal");
    expect(await postback).toBe("postback");
    expect(order).toEqual(["email-start", "login", "withdrawal", "postback"]);
    releaseEmail();
    expect(await email).toBe("email");
    expect(order[order.length - 1]).toBe("email-end");
  });

  test("money lane serial hai — doosra paisa kaam pehle ke baad hi shuru", async () => {
    const lanes = A.createActionLaneRunner();
    const order: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => { releaseFirst = r; });
    const first = lanes.run("money", async () => {
      order.push("first-start");
      await gate;
      order.push("first-end");
    });
    const second = lanes.run("money", async () => { order.push("second-start"); });
    // Microtask flush: second abhi shuru nahi hua hoga.
    await Promise.resolve(); await Promise.resolve();
    expect(order).toEqual(["first-start"]);
    releaseFirst();
    await first; await second;
    expect(order).toEqual(["first-start", "first-end", "second-start"]);
  });

  test("email lane bounded hai — ek waqt mein 4 se zyada nahi", async () => {
    const lanes = A.createActionLaneRunner();
    let active = 0, maxActive = 0;
    let releaseAll!: () => void;
    const gate = new Promise<void>((r) => { releaseAll = r; });
    const runs = Array.from({ length: 7 }, () =>
      lanes.run("email", async () => {
        active += 1; maxActive = Math.max(maxActive, active);
        await gate;
        active -= 1;
      }),
    );
    await Promise.resolve(); await Promise.resolve();
    expect(active).toBe(4);
    releaseAll();
    await Promise.all(runs);
    expect(maxActive).toBe(4);
  });

  test("time-limit: line mein khara kaam cancel, chal raha kaam lane jagah rakhta hai", async () => {
    const lanes = A.createActionLaneRunner({ email: 1 });
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => { releaseFirst = r; });
    let firstDone = false, secondRan = false;
    const first = lanes.run("email", async () => { await gate; firstDone = true; return "first"; },
      { timeoutMs: 20 });
    const second = lanes.run("email", async () => { secondRan = true; return "second"; },
      { timeoutMs: 20 });
    // Dono caller ko time-limit jawab; pehla kaam phir bhi
    // chal raha hai (jagah rakhi), doosra line se nikal gaya.
    const firstErr = first.catch((e: Error) => e);
    const secondErr = second.catch((e: Error) => e);
    expect((await firstErr).message).toMatch(/took too long/);
    expect((await secondErr).message).toMatch(/took too long/);
    expect(firstDone).toBe(false);
    releaseFirst();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(firstDone).toBe(true);
    expect(secondRan).toBe(false);
  });

  test("notification email peechay jati hai — money kaam us par nahi rukta", async () => {
    let releaseEmail!: () => void;
    const gate = new Promise<void>((r) => { releaseEmail = r; });
    let emailDone = false;
    A.queueNotificationEmail(async () => { await gate; emailDone = true; });
    const lanes = A.createActionLaneRunner();
    const result = await lanes.run("money", async () => "withdrawal-done");
    expect(result).toBe("withdrawal-done");
    expect(emailDone).toBe(false);
    releaseEmail();
    for (let i = 0; i < 10 && !emailDone; i++) await Promise.resolve();
    expect(emailDone).toBe(true);
  });
});
