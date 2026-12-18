// Nayi 1-11,15,16,17 + 46 + 51 (owner order 2026-12-18; 12,13,14 nahi).
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";
import { containsChatContact, isReadLaneAction, MAX_WITHDRAW_CENTS } from "../server/src/policy";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "tapone-nayi-")), "t.db");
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
let ownerToken = "";
function seedUser(id: number, balance = 20000) {
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,face_verified,country_code,last_seen_at,created_at)
    VALUES (${id},'U-${id}','user${id}','user${id}@example.com','REF${id}','OT-${id}',${balance},5000,1,1,'PK',${Date.now()},${Date.now()})`);
  const token = `sessnayi-${id}`;
  sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',${id},${Date.now()},${Date.now()})`);
  return token;
}
const bal = (id: number) => (sqlite.query("SELECT balance_cents FROM users WHERE id=?").get(id) as any).balance_cents;
beforeAll(async () => {
  A.clearSettingsCacheForTests();
  sqlite.exec("DELETE FROM settings WHERE key LIKE 'admin_%'");
  seedUser(1); seedUser(2); seedUser(3);
  ownerToken = (await call("adminLogin", { username: "admin", password: "test-owner-password-123" })).token;
});

describe("Nayi10 chat contact + Nayi4 read lane + 46 max", () => {
  test("phone/@handle ruke, aam baat chale", () => {
    for (const m of ["0300 1234567 par ao", "@telegramuser", "0 3 0 0 1 2 3 4 5 6 7", "+92 300 1234567"])
      expect(containsChatContact(m)).toBe(true);
    for (const m of ["mera level 10000 ho gaya", "5 dollar withdraw kiya", "whatsapp par TapOne channel hai"])
      expect(containsChatContact(m)).toBe(false);
  });
  test("read lane sirf feed/get, paisa serial", () => {
    for (const a of ["listContent", "listSurveyFeed", "listGameFeed", "getDashboard", "adminListUsers"])
      expect(isReadLaneAction(a)).toBe(true);
    for (const a of ["requestWithdrawal", "partnerCallback", "redeemCode", "adminDecideWithdrawal"])
      expect(isReadLaneAction(a)).toBe(false);
    expect(readFileSync("server/src/server.ts", "utf8")).toContain("isReadLaneAction");
  });
  test("46: $100 chale, $100.01 ruke balance na kate", async () => {
    expect(MAX_WITHDRAW_CENTS).toBe(10000);
    const before = bal(1);
    await expect(call("requestWithdrawal", { token: "sessnayi-1", amountCents: 10001, method: "easypaisa", details: { accountNumber: "03001234567", accountName: "User One" } }))
      .rejects.toThrow(/Maximum withdrawal is \$100/);
    expect(bal(1)).toBe(before);
    const info = await call("getWithdrawInfo", { token: "sessnayi-1" });
    expect(info.maxWithdrawCents).toBe(10000);
  });
});

describe("Nayi11 nakli naam", () => {
  test("bypass rukein, badminton chale", () => {
    for (const n of ["adm1n", "tap0ne", "taponeofficial", "officialtapone", "realadmin", "theadmin", "adminahmed", "manager", "verified", "adminn", "аdmin", "admın"])
      expect(A.isReservedUsername(n)).toBe(true);
    for (const n of ["badminton", "ahmed123", "playerone", "sunnyday"])
      expect(A.isReservedUsername(n)).toBe(false);
  });
});

describe("Nayi16 redeem expiry", () => {
  test("expired code paisa nahi de, purana bina expiry chale", async () => {
    sqlite.exec(`INSERT INTO redeem_codes (id,code,amount_cents,max_uses,used_count,active,expires_at,created_at) VALUES (901,'EXPIRED1',100,10,0,1,${Date.now() - 1000},${Date.now()})`);
    sqlite.exec(`INSERT INTO redeem_codes (id,code,amount_cents,max_uses,used_count,active,expires_at,created_at) VALUES (902,'OLDCODE1',100,10,0,1,NULL,${Date.now()})`);
    const before = bal(2);
    await expect(call("redeemCode", { token: "sessnayi-2", code: "EXPIRED1" })).rejects.toThrow(/no longer active/);
    expect(bal(2)).toBe(before);
    const r = await call("redeemCode", { token: "sessnayi-2", code: "OLDCODE1" });
    expect(r.amountCents).toBe(100); expect(bal(2)).toBeGreaterThanOrEqual(before + 100);
    const created = await call("adminCreateRedeemCode", { adminToken: ownerToken, code: "EXP7DAY", amountCents: 50, maxUses: 5, expiresInDays: 7 });
    expect(created.code).toBe("EXP7DAY");
    const list = await call("adminListRedeemCodes", { adminToken: ownerToken, limit: 50, offset: 0, search: "EXP7DAY" });
    expect(list.codes[0].expiresAt).toBeTruthy();
  });
});

describe("Nayi10 report", () => {
  test("report snapshot, duplicate quiet, apna nahi", async () => {
    sqlite.exec(`INSERT INTO chat_messages (id,user_id,body,created_at) VALUES (951,2,'buri baat yahan',${Date.now()})`);
    const r = await call("reportChatMessage", { token: "sessnayi-1", messageId: 951 });
    expect(r.ok).toBe(true);
    const dup = await call("reportChatMessage", { token: "sessnayi-1", messageId: 951 });
    expect(dup.ok).toBe(true);
    const rows = sqlite.query("SELECT * FROM chat_reports WHERE message_id=951").all() as any[];
    expect(rows.length).toBe(1); expect(rows[0].body_snapshot).toContain("buri baat");
    await expect(call("reportChatMessage", { token: "sessnayi-2", messageId: 951 })).rejects.toThrow();
    sqlite.exec("DELETE FROM chat_messages WHERE id=951");
    const after = sqlite.query("SELECT body_snapshot FROM chat_reports WHERE message_id=951").get() as any;
    expect(after.body_snapshot).toContain("buri baat");
  });
});

describe("Nayi17 dead code + terms + workflow", () => {
  test("dead code gaya, terms ek jagah, workflow hai", () => {
    const actions = readFileSync("server/src/actions.ts", "utf8");
    for (const dead of ["stripCredentialParams", "unlockedUserIds", "affiliateContestTotals", "clearOverviewStatsCacheForTests"])
      expect(actions).not.toContain(`function ${dead}`);
    const app = readFileSync("client/src/App.tsx", "utf8");
    expect(app).not.toContain("function ContentCard");
    expect(app).not.toContain("function ThemeToggle");
    expect(readFileSync("client/src/staticPages.ts", "utf8")).toContain("server/src/staticContent");
    expect(readFileSync("server/src/infoPages.ts", "utf8")).toContain("staticContent");
    const wf = readFileSync(".github/workflows/test.yml", "utf8");
    expect(wf).toContain("bun test");
    expect(wf).not.toContain("fadehost");
  });
});

describe("51 password server maujood, email change nahi", () => {
  test("actions hain, Google refuse ka code hai", () => {
    const actions = readFileSync("server/src/actions.ts", "utf8");
    for (const a of ["changePassword: defineAction"])
      expect(actions).toContain(a);
    const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
    expect(dash).toContain("changePassword");
    expect(actions).not.toContain("requestEmailChange: defineAction");
    expect(dash).not.toContain("emailChangeOpen");
    expect(dash).toContain("Maximum withdrawal is {0} per request.");
  });
});
