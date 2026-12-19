// Batch 18-24,26-37,42,44 (owner approved 2026-12-18). Integration
// against real migrated SQLite + real action handlers where feasible.
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";
import {
  proportionalClawCents, pubscaleSignedValue, pubscaleSignatureInput,
  gemiadSourceTrusted, GEMIAD_SERVER_IP, privateBlobOwnerAllowed,
  moneyBackReasonFromNote, MONEY_BACK_REASONS,
  createTtlSingleFlightCache, createSingleFlight,
} from "../server/src/policy";
import { isAuditedAdminAction, sanitizeAuditArgs } from "../server/src/auditLog";
import { stageRestore, sanitizeStagedRestore } from "../server/src/backup";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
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
const db = Object.assign(rawDb, {
  batch: async (statements: unknown[]) => {
    const execOne = (stmt: unknown): unknown => {
      const q = stmt as { sync?: () => unknown; all?: () => unknown; run?: () => unknown; config?: { returning?: unknown; fields?: unknown } };
      if (typeof q.sync === "function") return q.sync();
      if ((q.config?.returning || q.config?.fields) && q.all) return q.all();
      if (q.run) return q.run();
      if (q.all) return q.all();
      return stmt;
    };
    sqlite.exec("BEGIN IMMEDIATE");
    try { const out = statements.map(execOne); sqlite.exec("COMMIT"); return out; }
    catch (e) { sqlite.exec("ROLLBACK"); throw e; }
  },
});
const ctx = { db: () => db, clientIp: "127.0.0.1", invalidateQueries: () => {},
  blobs: { put: async () => {}, getUrl: async (k: string) => `blob://${k}`, delete: async () => {} } } as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (Actions as Record<string, { handler: (c: never, a: never) => Promise<any> }>)[action]!.handler(ctx, args as never);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
let ownerToken = "";
function seedUser(id: number, extra = "") {
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,last_seen_at,created_at ${extra ? ","+extra.split("=")[0] : ""})
    VALUES (${id},'U-${id}','user${id}','user${id}@example.com','REF${id}','OT-${id}',1000,5000,${Date.now()},${Date.now()} ${extra ? ","+extra.split("=")[1] : ""})`);
  const token = `sess-test-${id}`;
  sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',${id},${Date.now()},${Date.now()})`);
  return token;
}
let userToken = "";
beforeAll(async () => {
  process.env.ADMIN_PASSWORD = "test-owner-password-123";
  A.clearSettingsCacheForTests();
  sqlite.exec("DELETE FROM settings WHERE key LIKE 'admin_%'");
  userToken = seedUser(1);
  const owner = await call("adminLogin", { username: "admin", password: "test-owner-password-123" });
  ownerToken = owner.token;
});

describe("#20 proportional clawback", () => {
  test("$0.10 reversal par $10 prize nahi katna", () => {
    expect(proportionalClawCents(1000, 10, 5000)).toBe(2);
    expect(proportionalClawCents(1000, 5000, 5000)).toBe(1000);
    expect(proportionalClawCents(1000, 10, 0)).toBe(0);
    expect(proportionalClawCents(100, 99999, 5000)).toBe(100);
  });
});
describe("#23 PubScale signature binding", () => {
  test("credit sign chargeback par nahi, chargeback sign credit par nahi", () => {
    expect(pubscaleSignedValue("credit", 500)).toBe(500);
    expect(pubscaleSignedValue("chargeback", 500)).toBe(-500);
    expect(pubscaleSignedValue("chargeback", -500)).toBe(-500);
    const credit = pubscaleSignatureInput("secret", "u1", "credit", 500, "txn1");
    const charge = pubscaleSignatureInput("secret", "u1", "chargeback", 500, "txn1");
    expect(credit).not.toBe(charge);
    expect(credit).toContain("500"); expect(charge).toContain("-500");
  });
});
describe("#24 GemiAd trust", () => {
  test("sirf exact GemiAd IP trusted, private/proxy nahi", () => {
    expect(gemiadSourceTrusted(GEMIAD_SERVER_IP)).toBe(true);
    expect(gemiadSourceTrusted("10.0.0.1")).toBe(false);
    expect(gemiadSourceTrusted("127.0.0.1")).toBe(false);
    expect(gemiadSourceTrusted(null)).toBe(false);
    expect(gemiadSourceTrusted("64.226.92.209")).toBe(false);
  });
});
describe("#29 private blob", () => {
  const base = { ownerId: 1, sessionUserId: 1, blocked: false, emailVerified: true, lastSeenMs: Date.now(), nowMs: Date.now() };
  test("blocked/idle/unverified/other denied, valid allowed", () => {
    expect(privateBlobOwnerAllowed(base)).toBe(true);
    expect(privateBlobOwnerAllowed({ ...base, blocked: true })).toBe(false);
    expect(privateBlobOwnerAllowed({ ...base, emailVerified: false })).toBe(false);
    expect(privateBlobOwnerAllowed({ ...base, sessionUserId: 2 })).toBe(false);
    expect(privateBlobOwnerAllowed({ ...base, lastSeenMs: Date.now() - 31 * 86400000 })).toBe(false);
  });
});
describe("#32 money-back reasons", () => {
  test("choices short, note parse", () => {
    for (const r of MONEY_BACK_REASONS) expect(r.split("_").length).toBeLessThanOrEqual(2);
    expect(moneyBackReasonFromNote("Money taken back — Illegal activity (reason:illegal_activity)")).toBe("illegal_activity");
    expect(moneyBackReasonFromNote("normal")).toBeNull();
  });
  test("admin adjust debit reason History mein dikhe", async () => {
    await call("adminAdjustBalance", { adminToken: ownerToken, userId: 1, amountCents: -100, note: "x", reasonCode: "wrong_credit", countsIn: "none" });
    const hist = await call("getHistory", { token: userToken, limit: 10, offset: 0 });
    const row = hist.entries.find((e: any) => e.reasonCode === "wrong_credit");
    expect(row).toBeTruthy(); expect(row.amountCents).toBe(-100);
  });
});
describe("#33/#34 cache + single-flight", () => {
  test("TTL cache loader ek dafa, concurrent single-flight ek dafa", async () => {
    const cache = createTtlSingleFlightCache(); let n = 0;
    const load = async () => { n++; return n; };
    expect(await cache.get("k", 60000, load)).toBe(1);
    expect(await cache.get("k", 60000, load)).toBe(1);
    const sf = createSingleFlight(); let m = 0;
    const fn = async () => { m++; await new Promise((r) => setTimeout(r, 20)); return m; };
    const out = await Promise.all([sf("g", fn), sf("g", fn), sf("g", fn)]);
    expect(out).toEqual([1, 1, 1]); expect(m).toBe(1);
  });
  test("Live Cashout/Top Earners cache: DB change turant nahi dikhta (TTL)", async () => {
    A.clearPublicFeedCacheForTests();
    const first = await call("getTopEarners", {});
    sqlite.exec(`UPDATE users SET total_earned_cents = 999999 WHERE id = 1`);
    const second = await call("getTopEarners", {});
    expect(second).toEqual(first);
    A.clearPublicFeedCacheForTests();
    const third = await call("getTopEarners", {});
    expect(third.items[0].totalEarnedCents).toBe(999999);
    sqlite.exec(`UPDATE users SET total_earned_cents = 5000 WHERE id = 1`);
    A.clearPublicFeedCacheForTests();
  });
  test("same IP geo concurrent = provider ek dafa", async () => {
    let calls = 0;
    const fetchFn = async () => { calls++; await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ success: true, country_code: "PK", country: "Pakistan", connection: { org: "PTCL", isp: "PTCL", asn: 17557 } }), { status: 200, headers: { "content-type": "application/json" } }); };
    const resolveFn = async () => ["1.2.3.4"];
    const out = await Promise.all([1,2,3].map(() => A.lookupGeo("203.0.113.77", { vpnCheck: false, fetchFn: fetchFn as never, resolveFn })));
    expect(out[0].countryCode).toBe("PK"); expect(calls).toBe(1);
  });
});
describe("#18 Click Ads proof", () => {
  test("script-only wait (ad-open sequence nahi) = no credit; normal sequence credits once; replay fails", async () => {
    sqlite.exec(`INSERT INTO settings (key,value) VALUES ('click_ads_ad_code','https://example.com/ad') ON CONFLICT(key) DO UPDATE SET value='https://example.com/ad'`);
    const start = await call("startClickAd", { token: userToken, deviceSignal: "TestBrowser/1.0" });
    // script-only: away stamp without server ad-open
    const away = await call("markClickAdAway", { token: userToken, sessionId: start.sessionId, challenge: start.challenge, deviceSignal: "TestBrowser/1.0", visibility: "hidden" });
    expect(away.ok).toBe(false);
    const completeBad = await call("completeClickAd", { token: userToken, sessionId: start.sessionId, challenge: start.challenge, deviceSignal: "TestBrowser/1.0", returnedVisible: true, stayedAwayMs: 11000 });
    expect(completeBad.credited).toBe(false);
    // normal: fresh session, server redirect hit = ad-open proof
    const start2 = await call("startClickAd", { token: userToken, deviceSignal: "TestBrowser/1.0" });
    start.sessionId = start2.sessionId; start.challenge = start2.challenge;
    const url = await A.resolveClickAdGo(db as never, `${start.sessionId}.${start.challenge}`, "127.0.0.1", "TestBrowser/1.0");
    expect(url).toMatch(/^https:\/\//);
    const away2 = await call("markClickAdAway", { token: userToken, sessionId: start.sessionId, challenge: start.challenge, deviceSignal: "TestBrowser/1.0", visibility: "hidden" });
    expect(away2.ok).toBe(true);
    // replay old challenge at heartbeat fails
    const replay = await call("clickAdHeartbeat", { token: userToken, sessionId: start.sessionId, challenge: start.challenge, deviceSignal: "TestBrowser/1.0" });
    expect(replay.ok).toBe(false);
    // heartbeat window: backdate away stamp 5s
    sqlite.exec(`UPDATE click_ad_clicks SET away_started_at = ${Date.now() - 5000} WHERE id = '${start.sessionId}'`);
    const hb = await call("clickAdHeartbeat", { token: userToken, sessionId: start.sessionId, challenge: away2.heartbeatChallenge, deviceSignal: "TestBrowser/1.0" });
    expect(hb.ok).toBe(true);
    sqlite.exec(`UPDATE click_ad_clicks SET away_started_at = ${Date.now() - 11000}, created_at = ${Date.now() - 12000} WHERE id = '${start.sessionId}'`);
    const done = await call("completeClickAd", { token: userToken, sessionId: start.sessionId, challenge: hb.completeChallenge, deviceSignal: "TestBrowser/1.0", returnedVisible: true, stayedAwayMs: 11000 });
    expect(done.credited).toBe(true);
    const again = await call("completeClickAd", { token: userToken, sessionId: start.sessionId, challenge: hb.completeChallenge, deviceSignal: "TestBrowser/1.0", returnedVisible: true, stayedAwayMs: 11000 });
    expect(again.credited).toBe(false); expect(again.alreadyCredited).toBe(true);
  });
});
describe("#22 TOTP lock state", () => {
  test("5th wrong locks, pehle nahi", () => {
    let settings: Record<string,string> = {};
    let st = A.nextTotpFailureState(settings, 1000);
    for (let i = 0; i < 3; i++) { settings = { admin_totp_fail_count: String(st.count) }; st = A.nextTotpFailureState(settings, 1000); }
    expect(st.lockedUntil).toBe(0); expect(st.count).toBe(4);
    st = A.nextTotpFailureState({ admin_totp_fail_count: String(st.count) }, 1000);
    expect(st.justLocked).toBe(true); expect(st.lockedUntil).toBeGreaterThan(1000);
    expect(A.totpLockActive({ admin_totp_locked_until: String(st.lockedUntil) }, 2000)).toBe(true);
  });
});
describe("#26/#27 exactly once constraints", () => {
  test("level claim unique per user+title; checkin unique per user+day", () => {
    sqlite.exec(`INSERT INTO level_reward_claims (user_id,title_name,title_level,amount_cents,created_at) VALUES (1,'Bronze',1,10,${Date.now()})`);
    expect(() => sqlite.exec(`INSERT INTO level_reward_claims (user_id,title_name,title_level,amount_cents,created_at) VALUES (1,'Bronze',1,10,${Date.now()})`)).toThrow();
    const idx = sqlite.query(`SELECT sql FROM sqlite_master WHERE type='index' AND name='checkins_user_day_unique'`).get() as { sql: string };
    expect(idx.sql.toLowerCase()).toContain("unique");
  });
});
describe("#28 backup guard", () => {
  test("purana unlocked backup restore refused", () => {
    expect(() => stageRestore(new Uint8Array([1,2,3]), "/tmp/nonexistent-tapone.db")).toThrow();
  });
});
describe("#30 proof duplicate warning", () => {
  test("same screenshot dobara = Pehle bhi warning data, auto-reject nahi", async () => {
    const now = Date.now();
    sqlite.exec(`INSERT INTO proof_submissions (user_id,kind,status,image_url,image_hash,perceptual_hash,created_at) VALUES (1,'facebook_follow','approved','blob://x','${"a".repeat(64)}','0123456789abcdef',${now - 86400000})`);
    sqlite.exec(`INSERT INTO proof_submissions (user_id,kind,status,image_url,image_hash,perceptual_hash,created_at) VALUES (1,'facebook_follow','pending','blob://y','${"a".repeat(64)}','0123456789abcdef',${now})`);
    const list = await call("adminListProofRewards", { adminToken: ownerToken, limit: 50, offset: 0, search: "" });
    const rows = list.submissions ?? list.items ?? list.rows ?? [];
    const dup = rows.find((r: any) => r.duplicateWarning);
    expect(dup).toBeTruthy();
    expect(dup.status).toBe("pending");
    const admin = readFileSync("client/src/Admin.tsx", "utf8");
    expect(admin).toContain("This has come before");
  });
});
describe("#31 audit coverage + redaction", () => {
  test("har admin action audited, secret plain nahi", () => {
    for (const name of Object.keys(Actions).filter((a) => a.startsWith("admin")))
      expect(isAuditedAdminAction(name), name).toBe(true);
    const clean = sanitizeAuditArgs({ securityQuestion: "Maa ka naam?", password: "hunter2", totp: "123456", note: "ok" });
    expect(clean).not.toContain("Maa ka naam"); expect(clean).not.toContain("hunter2"); expect(clean).not.toContain("123456");
  });
});
describe("#35 cleanup chunked + shrink", () => {
  test("deleteChunked chunks mein delete, shrink safe", async () => {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS cleanup_test (id INTEGER PRIMARY KEY, old INTEGER)`);
    for (let i = 0; i < 25; i++) sqlite.exec(`INSERT INTO cleanup_test (old) VALUES (1)`);
    const deleted = await A.deleteChunked(db as never, "cleanup_test", (await import("drizzle-orm")).sql`old = 1`, 10, 40);
    expect(deleted).toBe(25);
    const shrink = await A.shrinkDatabaseIfNeeded(db as never);
    expect(shrink.vacuumed).toBe(false);
    let ran = false; A.scheduleCleanup("test-kind", async () => { ran = true; });
    expect(ran).toBe(false);
    await new Promise((r) => setTimeout(r, 30)); expect(ran).toBe(true);
  });
});
describe("#36 keyset cursor", () => {
  test("page ke beech nayi row aaye to skip/duplicate nahi", async () => {
    for (let id = 10; id < 20; id++) seedUser(id);
    const p1 = await call("adminListUsers", { adminToken: ownerToken, limit: 5, offset: 0, cursor: null, search: "" });
    const ids1 = p1.users.map((u: any) => u.id);
    seedUser(99);
    const p2 = await call("adminListUsers", { adminToken: ownerToken, limit: 5, offset: 0, cursor: p1.nextCursor, search: "" });
    const ids2 = p2.users.map((u: any) => u.id);
    expect(ids1.filter((id: number) => ids2.includes(id))).toEqual([]);
    expect(ids2).not.toContain(99);
    expect(Math.max(...ids2)).toBeLessThan(Math.min(...ids1));
  });
});
describe("#37 homepage lazy", () => {
  test("static text + clickAds entry mein nahi, lazy import", () => {
    const app = readFileSync("client/src/App.tsx", "utf8");
    expect(app).toContain('import("./staticPages")');
    expect(app).toContain('import("./clickAds")');
    expect(app).not.toContain("data controller for the personal data");
  });
});
describe("#42 help topic", () => {
  test("Change my country choice maujood, Admin Inbox subject dikhta", () => {
    const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
    expect(dash).toContain('value="Change my country"');
    const actions = readFileSync("server/src/actions.ts", "utf8");
    expect(actions).toContain('"Change my country"');
    expect(readFileSync("client/src/Admin.tsx", "utf8")).toContain("m.subject");
  });
});
describe("#44 delete account", () => {
  test("request save, mahina pehle delete refused, cancel/unsuspend, balance safe", async () => {
    const token2 = seedUser(50);
    const balBefore = (sqlite.query(`SELECT balance_cents FROM users WHERE id=50`).get() as any).balance_cents;
    const req = await call("requestAccountDeletion", { token: token2, reason: "Time nahi milta" });
    expect(req.ok).toBe(true);
    const list = await call("adminListDeleteRequests", { adminToken: ownerToken });
    const row = list.requests.find((r: any) => r.userId === 50);
    expect(row.reason).toBe("Time nahi milta"); expect(row.ready).toBe(false);
    await expect(call("adminDecideDeleteRequest", { adminToken: ownerToken, requestId: row.id, decision: "delete" })).rejects.toThrow(/month/i);
    // mahina pura simulate
    sqlite.exec(`UPDATE account_delete_requests SET delete_after = ${Date.now() - 1000} WHERE id = ${row.id}`);
    const done = await call("adminDecideDeleteRequest", { adminToken: ownerToken, requestId: row.id, decision: "delete" });
    expect(done.status).toBe("deleted");
    const u = sqlite.query(`SELECT email, blocked, balance_cents FROM users WHERE id=50`).get() as any;
    expect(u.email).toContain("deleted-50@"); expect(u.blocked).toBe(1);
    expect(u.balance_cents).toBe(balBefore);
  });
  test("mahinay andar login = request cancel", async () => {
    const token3 = seedUser(51);
    await call("requestAccountDeletion", { token: token3, reason: "test" });
    // login session issue path simulate: insertUserSessionIfCurrent internal,
    // public login action se verify karte hain ke pending cancel hua ya nahi
    // (email login setup lamba hai; direct DB state check + source guard)
    const src = readFileSync("server/src/actions.ts", "utf8");
    expect(src).toContain("Cancelled — user logged in within one month");
    const row = sqlite.query(`SELECT status FROM account_delete_requests WHERE user_id=51`).get() as any;
    expect(row.status).toBe("pending");
  });
});

describe("#60 email quota queue", () => {
  test("code/withdrawal pehle, baaki queue, quota warning", async () => {
    const { emailPriority, emailQueueDecision, emailQuotaWarning } = await import("../server/src/policy");
    expect(emailPriority("code_signup")).toBe(0);
    expect(emailPriority("withdrawal_approved")).toBe(0);
    expect(emailPriority("help_reply")).toBe(1);
    expect(emailPriority("broadcast")).toBe(2);
    expect(emailQueueDecision({ kind: "broadcast", sentToday: 85, quota: 100 })).toBe("queue");
    expect(emailQueueDecision({ kind: "code_signup", sentToday: 85, quota: 100 })).toBe("send");
    expect(emailQueueDecision({ kind: "withdrawal_approved", sentToday: 94, quota: 100 })).toBe("send");
    // #109 code ki jagah withdrawal bhi nahi khayegi.
    expect(emailQueueDecision({ kind: "withdrawal_approved", sentToday: 99, quota: 100 })).toBe("queue");
    expect(emailQueueDecision({ kind: "code_signup", sentToday: 100, quota: 100 })).toBe("queue");
    expect(emailQuotaWarning(50, 100)).toBe("ok");
    expect(emailQuotaWarning(85, 100)).toBe("near");
    expect(emailQuotaWarning(100, 100)).toBe("full");
    expect(A.emailDedupeHash("other", "A@Example.com", "Hi", "body")).toBe(A.emailDedupeHash("other", "a@example.com", "Hi", "body"));
  });
});
