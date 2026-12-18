// Fix1031b problems 15-19 (deterministic, mocked providers).
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";
import { containsChatContact } from "../server/src/policy";
import { __resetProxycheckStateForTests } from "../server/src/vpnDetect";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "tapone-fix1031b-")), "t.db");
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FALLBACK_API_URL;
delete process.env.EMAIL_FALLBACK_API_KEY;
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
function seedUser(id: number) {
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,face_verified,country_code,last_seen_at,created_at)
    VALUES (${id},'U-${id}','user${id}','user${id}@example.com','REF${id}','OT-${id}',20000,5000,1,1,'PK',${Date.now()},${Date.now()})`);
  sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(`sessb-${id}`)}',${id},${Date.now()},${Date.now()})`);
}
beforeAll(async () => {
  A.clearSettingsCacheForTests();
  sqlite.exec("DELETE FROM settings WHERE key LIKE 'admin_%'");
  seedUser(1); seedUser(2); seedUser(3);
  sqlite.exec("UPDATE users SET is_chat_manager = 1 WHERE id = 3");
  ownerToken = (await call("adminLogin", { username: "admin", password: "test-owner-password-123" })).token;
});

describe("15 email queue", () => {
  test("atomic claim: dohri koshish mein sirf ek jeetay", async () => {
    const now = Date.now();
    sqlite.exec(`INSERT INTO email_deliveries (id,kind,to_email,subject,status,attempts,body_text,body_html,created_at,updated_at)
      VALUES (101,'other','a@example.com','Hi','queued',0,'body','body',${now},${now})`);
    const [x, y] = await Promise.all([
      A.claimEmailDelivery(db as never, 101, ["queued"]),
      A.claimEmailDelivery(db as never, 101, ["queued"]),
    ]);
    expect([x, y].filter(Boolean).length).toBe(1);
  });
  test("dedupe sirf in-flight: asal doosri email jaye", async () => {
    let runs = 0;
    const run = async () => { runs++; await new Promise((r) => setTimeout(r, 20)); return true; };
    await Promise.all([A.runEmailOnce("k1", run), A.runEmailOnce("k1", run)]);
    expect(runs).toBe(1);
    await A.runEmailOnce("k1", run); // baad wali asal email
    expect(runs).toBe(2);
  });
  test("Admin atki queued email haath se bhej sakay (canResend + claim)", async () => {
    const now = Date.now();
    sqlite.exec(`INSERT INTO email_deliveries (id,kind,to_email,subject,status,attempts,body_text,body_html,created_at,updated_at)
      VALUES (102,'other','b@example.com','Queued hi','queued',0,'body','body',${now},${now})`);
    const list = await call("adminEmailDeliveries", { adminToken: ownerToken });
    expect(list.deliveries.find((d: any) => d.id === 102).canResend).toBe(true);
    const r = await call("adminResendEmail", { adminToken: ownerToken, deliveryId: 102 });
    expect(r.ok).toBe(false); // RESEND key nahi — magar claim+try hua
    const row = sqlite.query("SELECT status,attempts FROM email_deliveries WHERE id=102").get() as any;
    expect(row.status).toBe("failed"); expect(row.attempts).toBe(1);
    // sent email dobara claim nahi hoti
    sqlite.exec("UPDATE email_deliveries SET status='sent' WHERE id=102");
    await expect(call("adminResendEmail", { adminToken: ownerToken, deliveryId: 102 })).rejects.toThrow();
  });
  test("stale sending recovery + timer + retention wired", async () => {
    const now = Date.now();
    sqlite.exec(`INSERT INTO email_deliveries (id,kind,to_email,subject,status,attempts,body_text,body_html,created_at,updated_at)
      VALUES (103,'other','c@example.com','Stuck','sending',1,'body','body',${now - 3600000},${now - 3600000})`);
    await A.flushEmailQueue(db as never);
    const row = sqlite.query("SELECT status FROM email_deliveries WHERE id=103").get() as any;
    expect(row.status).toBe("failed"); // requeue -> claim -> try (key nahi)
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("emailTimer");
    expect(server).toContain("5 * 60 * 1000");
    const actions = readFileSync("server/src/actions.ts", "utf8");
    expect(actions).toContain('deleteChunked(db, "email_deliveries"');
    expect(actions).toContain('deleteChunked(db, "chat_reports"');
  });
});

describe("16 chat", () => {
  test("Arabic hindson wala phone ruke, aam baat chale", () => {
    expect(containsChatContact("٠٣٠٠١٢٣٤٥٦٧ par ao")).toBe(true);
    expect(containsChatContact("۰۳۰۰ ۱۲۳۴۵۶۷")).toBe(true);
    expect(containsChatContact("٠ ٣ ٠ ٠ ١ ٢ ٣ ٤ ٥ ٦ ٧")).toBe(true);
    expect(containsChatContact("mera level ١٠٠٠٠ ho gaya")).toBe(false);
  });
  test("manager owner ka block na palte, na khole; block list sab ko nahi", async () => {
    await call("adminBlockChatUser", { adminToken: ownerToken, userId: 1 });
    await expect(call("managerUnblockChatUser", { token: "sessb-3", userId: 1 })).rejects.toThrow(/TapOne/);
    await expect(call("managerBlockChatUser", { token: "sessb-3", userId: 1, days: 1 })).rejects.toThrow(/TapOne/);
    const row = sqlite.query("SELECT blocked_by,expires_at FROM chat_blocks WHERE user_id=1").get() as any;
    expect(row.blocked_by).toBe(-1); expect(row.expires_at).toBeNull();
    // manager apna block khol sakta hai
    await call("managerBlockChatUser", { token: "sessb-3", userId: 2, days: 1 });
    const asUser = await call("getLiveChat", { token: "sessb-2" });
    expect(asUser.blocked.map((b: any) => b.userId)).toEqual([2]); // sirf apni
    const asManager = await call("getLiveChat", { token: "sessb-3" });
    expect(asManager.blocked.map((b: any) => b.userId).sort()).toEqual([1, 2]);
    await call("managerUnblockChatUser", { token: "sessb-3", userId: 2 });
    await call("adminUnblockChatUser", { adminToken: ownerToken, userId: 1 });
  });
  test("Admin 100 se zyada purane message pagination se", async () => {
    const now = Date.now();
    for (let i = 0; i < 105; i++)
      sqlite.exec(`INSERT INTO chat_messages (id,user_id,role,body,created_at) VALUES (${1000 + i},1,'user','msg ${i}',${now - (105 - i) * 1000})`);
    const page1 = await call("adminGetLiveChat", { adminToken: ownerToken });
    expect(page1.messages.length).toBe(100);
    expect(page1.hasMore).toBe(true);
    const page2 = await call("adminGetLiveChat", { adminToken: ownerToken, beforeId: page1.messages[0].id, limit: 100 });
    expect(page2.messages.length).toBe(5);
    expect(page2.hasMore).toBe(false);
    const ids = new Set([...page1.messages, ...page2.messages].map((m: any) => m.id));
    expect(ids.size).toBe(105);
  });
});

describe("17 partner ledger", () => {
  test("case-insensitive ek hisaab, idempotency, edit/delete", async () => {
    sqlite.exec(`INSERT INTO postbacks (network,txn_id,user_id,payout,credited_cents,status,created_at)
      VALUES ('PubScale','b1',1,10.00,500,'credited',${Date.now()})`);
    const add = { adminToken: ownerToken, partner: "pubscale", amountCents: 300, note: "", idempotencyKey: "key-b-1" };
    const r1 = await call("adminAddPartnerReceipt", add);
    const r2 = await call("adminAddPartnerReceipt", add); // dohri click
    expect(r2.id).toBe(r1.id);
    expect((sqlite.query("SELECT count(*) n FROM partner_receipts").get() as any).n).toBe(1);
    let ledger = await call("adminPartnerLedger", { adminToken: ownerToken });
    expect(ledger.partners.length).toBe(1);
    expect(ledger.partners[0].earnedCents).toBe(1000);
    expect(ledger.partners[0].receivedCents).toBe(300);
    expect(ledger.partners[0].remainingCents).toBe(700);
    await call("adminUpdatePartnerReceipt", { adminToken: ownerToken, id: r1.id, partner: "PUBSCALE", amountCents: 400, note: "theek" });
    ledger = await call("adminPartnerLedger", { adminToken: ownerToken });
    expect(ledger.partners.length).toBe(1);
    expect(ledger.partners[0].receivedCents).toBe(400);
    await call("adminDeletePartnerReceipt", { adminToken: ownerToken, id: r1.id });
    ledger = await call("adminPartnerLedger", { adminToken: ownerToken });
    expect(ledger.partners[0].receivedCents).toBe(0);
    await expect(call("adminDeletePartnerReceipt", { adminToken: ownerToken, id: r1.id })).rejects.toThrow();
  });
});

describe("18 VPN pending", () => {
  const resolveFn = async () => ["93.184.216.34"];
  const mock = (ip: string, pc: "clean" | "quota") => (async (url: string) => {
    const u = String(url);
    if (u.includes("ipwho.is")) return Response.json({ success: true, ip, country_code: "PK", country: "Pakistan",
      connection: { asn: 17557, org: "Pakistan Telecommunication Company Limited", isp: "PTCL" } });
    if (pc === "quota") return Response.json({ status: "denied", message: "Your daily query limit has been exceeded" });
    return Response.json({ status: "ok", [ip]: { proxy: "no", type: "Residential" } });
  }) as typeof fetch;
  test("known ISP par bhi asal check: quota khatam = pending, saaf jhoot nahi", async () => {
    __resetProxycheckStateForTests();
    const geo = await A.lookupGeo("198.51.100.201", { fetchFn: mock("198.51.100.201", "quota"), resolveFn });
    expect(geo.vpnSuspected).toBe(false);
    expect(geo.vpnStrongChecked).toBe(false); // pending
    const fields = A.vpnFieldsForObservation({ vpnSuspected: 0, vpnChecked: 0, ip: "198.51.100.201" }, geo, true);
    expect(fields.vpnChecked).toBeLessThan(3);
  });
  test("asal check saaf aaye tab hi strong clean", async () => {
    __resetProxycheckStateForTests();
    const geo = await A.lookupGeo("198.51.100.202", { fetchFn: mock("198.51.100.202", "clean"), resolveFn });
    expect(geo.vpnStrongChecked).toBe(true);
    expect(geo.vpnSuspected).toBe(false);
  });
  test("recheck quota fields + Admin quota text", async () => {
    const r = await A.recheckPendingVpnUsers(db as never, 100);
    expect(typeof r.quotaUsed).toBe("number");
    expect(r.quotaLimit).toBeGreaterThan(0);
    const admin = readFileSync("client/src/Admin.tsx", "utf8");
    expect(admin).toContain("VPN-check quota today:");
    expect(admin).not.toContain("quota sirf shak walay IP par");
  });
});

describe("19 purani tab + helper buttons", () => {
  test("stale tab save mana, naya data na ude", async () => {
    const ov = await call("adminGetOverview", { adminToken: ownerToken });
    const v = ov.settings.settingsVersion;
    const saved = await call("adminUpdateSettings", { adminToken: ownerToken, minWithdrawCents: 600, confirmMoneyChanges: true, expectedSettingsVersion: v });
    expect(saved.settingsVersion).toBe(v + 1);
    await expect(call("adminUpdateSettings", { adminToken: ownerToken, minWithdrawCents: 500, confirmMoneyChanges: true, expectedSettingsVersion: v }))
      .rejects.toThrow(/another Admin tab/);
    const ov2 = await call("adminGetOverview", { adminToken: ownerToken });
    expect(ov2.settings.minWithdrawCents).toBe(600);
    expect(ov2.settings.settingsVersion).toBe(v + 1);
  });
  test("helper ke hamesha-error button hide hain", () => {
    const admin = readFileSync("client/src/Admin.tsx", "utf8");
    expect(admin).toContain('{actor?.role === "owner" && <EmailDeliveriesSection');
    expect(admin).toContain('enabled: actor?.role === "owner"');
    expect(admin).toContain('{actor?.role === "owner" && (p.isManager ? (');
    expect(admin).toContain("expectedSettingsVersion: settingsVersionRef.current");
  });
});
