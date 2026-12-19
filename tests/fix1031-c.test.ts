// Fix1031 problems 20-22: scale deewarein, alert dedupe DB mein,
// health degraded sach, workflow bundle build, TRANSFER env mukammal.
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";
import { claimAdminAlertDaySync } from "../server/src/alertDedupe";
import { healthParts, usageWarning } from "../server/src/backup";
import { chatPollIntervalMs } from "../client/src/chatPoll";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "c".repeat(64);
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "tapone-1031c-")), "t.db");
delete process.env.RESEND_API_KEY;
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
const ctx = { db: () => db, clientIp: "127.0.0.3", invalidateQueries: () => {},
  blobs: { put: async () => {}, getUrl: async (k: string) => `blob://${k}`, delete: async () => {} } } as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (Actions as Record<string, { handler: (c: never, a: never) => Promise<any> }>)[action]!.handler(ctx, args as never);
let ownerToken = "";
const now = Date.now();

beforeAll(async () => {
  A.clearSettingsCacheForTests();
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,face_verified,country_code,last_seen_at,created_at)
    VALUES (1,'U-1031','user1031','u1031@example.com','REF1031','OT-1031',20000,5000,1,1,'PK',${now},${now})`);
  ownerToken = (await call("adminLogin", { username: "admin", password: "test-owner-password-123" })).token;
});

describe("20 overview: history cached, live counts fresh", () => {
  test("credited total cache se, pending har dafa fresh", async () => {
    A.clearSettingsCacheForTests();
    sqlite.exec(`INSERT INTO postbacks (network,txn_id,user_id,payout,credited_cents,status,created_at) VALUES ('testnet','c1',1,2.00,100,'credited',${now})`);
    sqlite.exec(`INSERT INTO withdrawals (user_id,amount_cents,method,details_json,status,created_at) VALUES (1,500,'paypal','{}','pending',${now})`);
    const first = await call("adminGetOverview", { adminToken: ownerToken });
    expect(first.stats.creditedCents).toBe(100);
    expect(first.stats.pendingWithdrawals).toBe(1);
    // Nayi history + nayi pending: history cached (poori gin-ti
    // har poll nahi), pending badge foran sahi.
    sqlite.exec(`INSERT INTO postbacks (network,txn_id,user_id,payout,credited_cents,status,created_at) VALUES ('testnet','c2',1,1.00,50,'credited',${now})`);
    sqlite.exec(`INSERT INTO withdrawals (user_id,amount_cents,method,details_json,status,created_at) VALUES (1,700,'paypal','{}','pending',${now})`);
    const second = await call("adminGetOverview", { adminToken: ownerToken });
    expect(second.stats.creditedCents).toBe(100); // 5-min heavy cache
    expect(second.stats.pendingWithdrawals).toBe(2); // live fresh
    expect(second.stats.pendingCents).toBe(1200);
    A.clearSettingsCacheForTests();
    const third = await call("adminGetOverview", { adminToken: ownerToken });
    expect(third.stats.creditedCents).toBe(150); // cache khulne par sahi total
    expect(A.OVERVIEW_HEAVY_TTL_MS).toBeGreaterThanOrEqual(60_000);
  });
});

describe("20 settings: har 2 second saari nahi, login record jama nahi", () => {
  test("TTL 30s, direct-DB tabdeeli cache ke andar purani, clear par nayi", async () => {
    expect(A.SETTINGS_CACHE_TTL_MS).toBeGreaterThanOrEqual(30_000);
    A.clearSettingsCacheForTests();
    const before = await call("adminGetOverview", { adminToken: ownerToken });
    sqlite.exec(`INSERT INTO settings (key,value) VALUES ('min_withdraw_cents','999') ON CONFLICT(key) DO UPDATE SET value='999'`);
    const cached = await call("adminGetOverview", { adminToken: ownerToken });
    expect(cached.settings.minWithdrawCents).toBe(before.settings.minWithdrawCents);
    A.clearSettingsCacheForTests();
    const fresh = await call("adminGetOverview", { adminToken: ownerToken });
    expect(fresh.settings.minWithdrawCents).toBe(999);
    sqlite.exec(`DELETE FROM settings WHERE key='min_withdraw_cents'`);
    A.clearSettingsCacheForTests();
  });

  test("step-up row settings map se bahar phir bhi parhi jati hai; logout par saaf", async () => {
    const actions = readFileSync("server/src/actions.ts", "utf8");
    expect(actions).toContain('notLike(schema.settings.key, "admin_stepup_%")');
    expect(actions).toContain('notLike(schema.settings.key, "admin_alert_dedupe_%")');
    const stepUpKey = "admin_stepup_" + createHash("sha256").update(ownerToken).digest("hex").slice(0, 24);
    sqlite.exec(`INSERT INTO settings (key,value) VALUES ('admin_totp_secret','JBSWY3DPEHPK3PXP') ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
    sqlite.exec(`INSERT INTO settings (key,value) VALUES ('${stepUpKey}','${Date.now() - 2 * 60 * 60 * 1000}:${createHash("sha256").update("JBSWY3DPEHPK3PXP").digest("hex").slice(0, 24)}') ON CONFLICT(key) DO UPDATE SET value=excluded.value`); // Audit #3: secret-bound proof
    A.clearSettingsCacheForTests();
    const created = await call("adminCreateHelper", {
      adminToken: ownerToken, username: "fix1031-helper",
      password: "helper-password-123", permissions: ["overview"],
    });
    expect(created.id).toBeGreaterThan(0);
    sqlite.exec(`DELETE FROM settings WHERE key='${stepUpKey}'`);
    await expect(call("adminCreateHelper", {
      adminToken: ownerToken, username: "fix1031-helper-2",
      password: "helper-password-123", permissions: [],
    })).rejects.toThrow(/Step-up verification required/);
    sqlite.exec(`DELETE FROM settings WHERE key='admin_totp_secret'`);
    A.clearSettingsCacheForTests();
    await call("adminDeleteHelper", { adminToken: ownerToken, helperId: created.id });
  });
});

describe("20 usage warning + chat polling", () => {
  test("warning asal quota/free par, data size par jhoot nahi", () => {
    const GB = 1073741824, MB = 1048576;
    expect(usageWarning({ dataBytes: 500 * MB, diskFreeBytes: 10 * GB, diskTotalBytes: 20 * GB }).warning).toBe("ok");
    expect(usageWarning({ dataBytes: 850 * MB, diskFreeBytes: 10 * GB, diskTotalBytes: 20 * GB, quotaBytes: 1000 * MB }).warning).toBe("near");
    expect(usageWarning({ dataBytes: 950 * MB, diskFreeBytes: 10 * GB, diskTotalBytes: 20 * GB, quotaBytes: 1000 * MB }).warning).toBe("critical");
    expect(usageWarning({ dataBytes: 900 * MB, diskFreeBytes: 800 * MB, diskTotalBytes: 20 * GB }).warning).toBe("near");
    expect(usageWarning({ dataBytes: 10 * MB, diskFreeBytes: 100 * MB, diskTotalBytes: 20 * GB }).warning).toBe("critical");
    expect(usageWarning({ dataBytes: 10 * MB, diskFreeBytes: null, diskTotalBytes: null }).warning).toBe("near");
  });
  test("chat backoff/visibility, active par base waisa hi", () => {
    const base = { open: true, hidden: false, error: false, baseMs: 5000 };
    expect(chatPollIntervalMs({ ...base, idleMs: 0 })).toBe(5000);
    expect(chatPollIntervalMs({ ...base, idleMs: 60_000 })).toBe(10_000);
    expect(chatPollIntervalMs({ ...base, idleMs: 180_000 })).toBe(20_000);
    expect(chatPollIntervalMs({ ...base, idleMs: 600_000 })).toBe(30_000);
    expect(chatPollIntervalMs({ ...base, idleMs: 0, hidden: true })).toBe(false);
    expect(chatPollIntervalMs({ ...base, idleMs: 0, open: false })).toBe(false);
    expect(chatPollIntervalMs({ ...base, idleMs: 0, error: true })).toBe(30_000);
    const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
    expect(dash).toContain("refetchIntervalInBackground: false");
    expect(dash).not.toContain("refetchInterval: open ? 5000 : false");
  });
});

describe("21 alert dedupe DB mein + health degraded", () => {
  test("wohri alert dobara nahi, restart (sync claim) par bhi nahi", async () => {
    const msg = "Fix1031 test alert unique";
    expect(await A.alertAdmin(db as never, "fix1031:test", "health_alert", msg)).toBe(true);
    expect(await A.alertAdmin(db as never, "fix1031:test", "health_alert", msg)).toBe(false);
    // Restart ka scene: memory khaali, DB wahi — sync claim bhi band.
    expect(claimAdminAlertDaySync(sqlite as never, "fix1031:test")).toBe(false);
    expect(claimAdminAlertDaySync(sqlite as never, "fix1031:other")).toBe(true);
    const rows = sqlite.query("SELECT count(*) n FROM admin_notifications WHERE user_name = ?").get(msg) as { n: number };
    expect(rows.n).toBe(1);
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("claimAdminAlertDaySync");
    expect(server).toContain('"degraded"');
  });
  test("disk/email/backup band = degraded, sab theek = ok", () => {
    const GB = 1073741824, MB = 1048576;
    const ok = { diskFreeBytes: 10 * GB, dataBytes: 100 * MB, emailConfigured: true, backupConfigured: true, backupStale: false };
    expect(healthParts(ok)).toEqual({ disk: "ok", email: "ok", backup: "ok" });
    expect(healthParts({ ...ok, emailConfigured: false }).email).toBe("degraded");
    expect(healthParts({ ...ok, backupConfigured: false }).backup).toBe("degraded");
    expect(healthParts({ ...ok, backupStale: true }).backup).toBe("degraded");
    expect(healthParts({ ...ok, diskFreeBytes: 100 * MB }).disk).toBe("degraded");
    expect(healthParts({ ...ok, diskFreeBytes: null }).disk).toBe("degraded");
    // Near warning akeli degraded nahi (site band nahi hoti).
    expect(healthParts({ ...ok, dataBytes: 900 * MB, diskFreeBytes: 800 * MB }).disk).toBe("ok");
  });
});

describe("22 workflow build + TRANSFER env", () => {
  test("workflow bundle build check karta hai (client+server)", () => {
    const wf = readFileSync(".github/workflows/test.yml", "utf8");
    expect(wf).toContain("bun run build");
    expect(wf).toContain("HATCH_SPACES_BUILD_DRIVER");
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(pkg.scripts.build).toContain("build:server");
    expect(pkg.scripts.build).toContain("build:client");
  });
  test("TRANSFER mein code ke saaray env naam, value koi nahi, purani scale line gayi", () => {
    const transfer = readFileSync("TRANSFER.md", "utf8");
    const names = new Set<string>();
    for (const file of readdirSync("server/src").filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(join("server/src", file), "utf8");
      for (const m of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) names.add(m[1]!);
      for (const m of src.matchAll(/(?:envHttpsUrl|envEmail|retentionDays)\(\s*"([A-Z][A-Z0-9_]+)"/g)) names.add(m[1]!);
    }
    expect(names.size).toBeGreaterThan(20);
    for (const name of names) expect(transfer, name).toContain(name);
    // Value kabhi nahi: NAME= kuch bhi likha na ho.
    expect(transfer).not.toMatch(/[A-Z][A-Z0-9_]{3,}=\S/);
    expect(transfer).not.toContain("10–20 lakh");
    expect(transfer).toContain("Restore ho jaye to ye env hata dein");
  });
});
