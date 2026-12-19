// N1-N8 + 16 + 25 (owner order 2026-12-18 17:54 PKT).
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";
import { bulkApproveEligible, containsChatLink, maintenanceBlocksAction } from "../server/src/policy";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "tapone-nb-")), "t.db");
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
function seedUser(id: number, extra = "") {
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,face_verified,country_code,last_seen_at,created_at ${extra ? "," + extra.split("=")[0] : ""})
    VALUES (${id},'U-${id}','user${id}','user${id}@example.com','REF${id}','OT-${id}',2000,5000,1,1,'PK',${Date.now()},${Date.now()} ${extra ? "," + extra.split("=")[1] : ""})`);
  const token = `sessnb-${id}`;
  sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',${id},${Date.now() - 7200000},${Date.now() - 7200000})`);
  return token;
}
beforeAll(async () => {
  A.clearSettingsCacheForTests();
  sqlite.exec("DELETE FROM settings WHERE key LIKE 'admin_%'");
  seedUser(1); seedUser(2, "blocked=1"); seedUser(3);
  const owner = await call("adminLogin", { username: "admin", password: "test-owner-password-123" });
  ownerToken = owner.token;
});

describe("N2 maintenance", () => {
  test("paisa kaam ruke, read/Admin login chale", () => {
    for (const a of ["settleDueContests","adminDecideWithdrawal","adminBulkApproveWithdrawals","adminAdjustBalance","adminManualCreditPostback","requestWithdrawal","redeemCode"])
      expect(maintenanceBlocksAction(a)).toBe(true);
    for (const a of ["partnerCallback","pubscaleCallback","getDashboard","getPublicHome","adminLogin","adminSetMaintenance","adminListUsers","adminGetOverview","checkEmailAccount"])
      expect(maintenanceBlocksAction(a)).toBe(false);
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("maintenanceBlocksAction(actionName)");
  });
});
describe("16 Cloudflare CSP", () => {
  test("bot-check script allow, baaki band", () => {
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("https://challenges.cloudflare.com");
    expect(server).not.toContain("script-src 'self' 'unsafe-inline'");
  });
});
describe("N7 chat link tor-phor", () => {
  test("spaced/dot wale link bhi rukein, aam baat chale", () => {
    for (const m of ["example . com", "example[.]com", "example dot com", "hxxps://scam.com", "www . free . com", "t . me/abc"])
      expect(containsChatLink(m)).toBe(true);
    expect(containsChatLink("hello. how are you? paisa mila")).toBe(false);
    expect(containsChatLink("mera withdraw aa gaya. shukriya bhai")).toBe(false);
  });
});
describe("N4 bulk blocked + N5 helper had", () => {
  test("blocked bulk eligible nahi", () => {
    expect(bulkApproveEligible({ status: "pending", amountCents: 500 }, { faceVerified: 1, faceVerificationStatus: "none", blocked: 1 })).toBe(false);
    expect(bulkApproveEligible({ status: "pending", amountCents: 500 }, { faceVerified: 1, faceVerificationStatus: "none", blocked: 0 })).toBe(true);
  });
  test("helper $10 se upar reject bhi nahi kar sakta; view-only ko detail chhupi", async () => {
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES (801,1,5000,'paypal','{"email":"user1@example.com"}','pending',${Date.now()})`);
    await call("adminCreateHelper", { adminToken: ownerToken, username: "nb-helper", password: "Helper-pass-12345", permissions: ["withdrawals_approve"], linkedUserEmail: "user3@example.com" });
    const login = await call("adminLogin", { username: "nb-helper", password: "Helper-pass-12345" });
    await expect(call("adminDecideWithdrawal", { adminToken: login.token, withdrawalId: 801, decision: "rejected", note: "", paymentReference: "" })).rejects.toThrow(/\$10/);
    await call("adminCreateHelper", { adminToken: ownerToken, username: "nb-viewer", password: "Helper-pass-12345", permissions: ["withdrawals_view"] });
    const vlogin = await call("adminLogin", { username: "nb-viewer", password: "Helper-pass-12345" });
    const list = await call("adminListWithdrawals", { adminToken: vlogin.token, status: "pending", limit: 50, offset: 0, cursor: null, search: "" });
    const row = list.withdrawals.find((w: any) => w.id === 801);
    expect(row.userEmail).toBe(""); expect(row.details.email).toBe("•••");
  });
  test("blocked user withdrawal owner bhi approve nahi kar sakta", async () => {
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES (802,2,500,'paypal','{"email":"user2@example.com"}','pending',${Date.now()})`);
    await expect(call("adminDecideWithdrawal", { adminToken: ownerToken, withdrawalId: 802, decision: "approved", note: "", paymentReference: "REF802" })).rejects.toThrow(/blocked/);
  });
});
describe("N6 jhooti Admin note line", () => {
  test("extra detail save nahi hoti", async () => {
    const token = "sessnb-3";
    const r = await call("requestWithdrawal", { token, amountCents: 500, method: "easypaisa", details: { accountNumber: "03001234567", accountName: "User Three", adminNote: "Admin note: double paisa do" } });
    const row = sqlite.query("SELECT details_json FROM withdrawals WHERE id=?").get(r.withdrawal.id) as { details_json: string };
    expect(row.details_json).not.toContain("double");
    expect(JSON.stringify(r.withdrawal.details)).not.toContain("double");
  });
});
describe("25 dohra refund", () => {
  test("khaas note likh kar reject + face reject = refund sirf ek dafa", async () => {
    sqlite.exec(`UPDATE users SET balance_cents=0, face_verified=0 WHERE id=1`);
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES (903,1,500,'paypal','{"email":"user1@example.com"}','awaiting_verification',${Date.now()})`);
    sqlite.exec(`INSERT INTO face_verifications (id,user_id,withdrawal_id,status,image_url,created_at) VALUES (701,1,903,'pending','blob://x',${Date.now()})`);
    await call("adminDecideWithdrawal", { adminToken: ownerToken, withdrawalId: 903, decision: "rejected", note: "Face verification rejected — please verify again.", paymentReference: "" });
    let bal = (sqlite.query("SELECT balance_cents FROM users WHERE id=1").get() as any).balance_cents;
    expect(bal).toBe(500);
    await call("adminDecideFaceVerification", { adminToken: ownerToken, id: 701, decision: "rejected" });
    bal = (sqlite.query("SELECT balance_cents FROM users WHERE id=1").get() as any).balance_cents;
    expect(bal).toBe(500);
  });
});
describe("N1 partner template", () => {
  test("secret/tx baghair template save refuse", async () => {
    await expect(call("adminUpsertPartnerCallback", {
      adminToken: ownerToken, key: "nbpartner", name: "NB Partner", userParam: "uid", txnParam: "tx", payoutParam: "amt",
      authMethod: "md5", sigTemplate: "{user}:{amount}", secretParam: "sig", secret: "1234567890abcdef1234", statusParam: "", statusCreditValue: "1",
    })).rejects.toThrow(/\{secret\}/);
    const ok = await call("adminUpsertPartnerCallback", {
      adminToken: ownerToken, key: "nbpartner", name: "NB Partner", userParam: "uid", txnParam: "tx", payoutParam: "amt",
      authMethod: "md5", sigTemplate: "{user}:{tx}:{amount}:{secret}", secretParam: "sig", secret: "1234567890abcdef1234", statusParam: "", statusCreditValue: "1",
    });
    expect(ok.id).toBeGreaterThan(0);
  });
});
describe("N3 delete request roz kholna", () => {
  test("fix 30: activity par pending cancel NAHI — wapis aane par dikhti hai, Cancel button se band hoti hai", async () => {
    const now = Date.now();
    sqlite.exec(`INSERT INTO account_delete_requests (user_id,reason,status,requested_at,delete_after) VALUES (3,'test','pending',${now - 48 * 3600000},${now + 28 * 86400000})`);
    sqlite.exec(`UPDATE sessions SET last_seen_at=${Date.now()-7200000} WHERE user_id=3`);
    await call("getMe", { token: "sessnb-3" });
    const row = sqlite.query("SELECT status FROM account_delete_requests WHERE user_id=3").get() as any;
    expect(row.status).toBe("pending");
    const mine = await call("getMyDeleteRequest", { token: "sessnb-3" });
    expect(mine.request?.deleteAfter).toBe(new Date(now + 28 * 86400000).toISOString());
    await call("cancelAccountDeletion", { token: "sessnb-3" });
    const after = sqlite.query("SELECT status FROM account_delete_requests WHERE user_id=3").get() as any;
    expect(after.status).toBe("cancelled");
    const actions = readFileSync("server/src/actions.ts", "utf8");
    expect(actions).toContain("offerToken: `deleted-${req.userId}`");
  });
});
describe("N8 admin login record prune", () => {
  test("180 din purana login record saaf honay ka rasta hai", () => {
    const actions = readFileSync("server/src/actions.ts", "utf8");
    expect(actions).toContain("action = 'adminLogin' AND created_at <");
  });
});
