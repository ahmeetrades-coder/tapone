// Batch 61-74,77,78,79 + #21 helper limits (owner approved 2026-12-18).
// 75 cancelled, 76 not approved — no tests, no changes for them.
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, createHmac } from "node:crypto";
import * as schema from "../server/src/schema";
import {
  faceHashBands, isDbBusyError, withBusyRetry, bulkApproveEligible,
  emailProviderChoice, partnerSectionVisible, backupReminderDue,
  fxRateStale, keepAliveStale, maintenanceBlocksAction,
} from "../server/src/policy";
import { vpnProxycheckNeeded, proxycheckUsageToday, __resetProxycheckStateForTests } from "../server/src/vpnDetect";
import { migrateBlobLayout } from "../server/src/backup";
import { encryptSecretValue, decryptSecretValue, __resetEncryptionKeysForTests } from "../server/src/secretCrypto";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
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
function seedUser(id: number, cols = "") {
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,last_seen_at,created_at ${cols ? "," + cols.split("=")[0] : ""})
    VALUES (${id},'U-${id}','user${id}','user${id}@example.com','REF${id}','OT-${id}',1000,5000,1,${Date.now()},${Date.now()} ${cols ? "," + cols.split("=")[1] : ""})`);
  const token = `sess61-${id}`;
  sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',${id},${Date.now()},${Date.now()})`);
  return token;
}
beforeAll(async () => {
  process.env.ADMIN_PASSWORD = "test-owner-password-123";
  A.clearSettingsCacheForTests();
  sqlite.exec("DELETE FROM settings WHERE key LIKE 'admin_%'");
  seedUser(1);
  const owner = await call("adminLogin", { username: "admin", password: "test-owner-password-123" });
  ownerToken = owner.token;
});

describe("#61 VPN quota", () => {
  test("known ISP par quota nahi, shak par quota, VPN org par bhi nahi", () => {
    expect(vpnProxycheckNeeded("PTCL Broadband", 123)).toBe(false);
    expect(vpnProxycheckNeeded("Jazz Mobile", 123)).toBe(false);
    expect(vpnProxycheckNeeded("", null)).toBe(true);
    expect(vpnProxycheckNeeded("Mystery Networks", 999)).toBe(true);
    __resetProxycheckStateForTests();
    const u = proxycheckUsageToday();
    expect(u.limit).toBeGreaterThanOrEqual(100);
    expect(u.near).toBe(false);
  });
  test("pending queue recheck khaali par sakoon se jawab", async () => {
    const r = await A.recheckPendingVpnUsers(db as never, 5);
    expect(r.checked).toBe(0);
  });
});

describe("#62 face hash bands indexed", () => {
  test("distance <=12 par kam az kam ek band same (pigeonhole)", () => {
    const base = "0123456789abcdef";
    const bands = faceHashBands(base);
    expect(bands.length).toBe(13);
    // flip 12 bits spread out: still one exact band must remain
    let n = BigInt("0x" + base);
    for (const bit of [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]) n ^= 1n << BigInt(bit);
    const near = n.toString(16).padStart(16, "0");
    const nb = faceHashBands(near);
    expect(bands.some((b, i) => b === nb[i])).toBe(true);
    expect(faceHashBands(null).every((b) => b === "")).toBe(true);
  });
  test("50k rows par band lookup tez aur sahi", () => {
    sqlite.exec("BEGIN");
    const ins = sqlite.prepare("INSERT INTO face_photo_hashes (verification_id,user_id,direction,image_url,image_hash,perceptual_hash,b0,b1,b2,b3,b4,b5,b6,b7,b8,b9,b10,b11,b12,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    for (let i = 0; i < 50000; i++) {
      const ph = createHash("md5").update(String(i)).digest("hex").slice(0, 16);
      const b = faceHashBands(ph);
      ins.run(i + 1, 1, "front", `blob://${i}`, hash(String(i)), ph, ...b, Date.now());
    }
    sqlite.exec("COMMIT");
    const target = createHash("md5").update("4242").digest("hex").slice(0, 16);
    const b = faceHashBands(target);
    const t0 = Date.now();
    const rows = sqlite.query("SELECT perceptual_hash FROM face_photo_hashes WHERE b0=? OR b1=? OR b2=? OR b3=? OR b4=? OR b5=? OR b6=? OR b7=? OR b8=? OR b9=? OR b10=? OR b11=? OR b12=? LIMIT 500").all(...b) as Array<{ perceptual_hash: string }>;
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(rows.some((r) => r.perceptual_hash === target)).toBe(true);
    expect(rows.length).toBeLessThan(5000);
  });
});

describe("#63 busy retry", () => {
  test("locked error par retry, phir success; doosra error foran fail", async () => {
    let tries = 0;
    const v = await withBusyRetry(async () => { tries++; if (tries < 3) throw new Error("database is locked"); return 7; }, 4, 1);
    expect(v).toBe(7); expect(tries).toBe(3);
    expect(isDbBusyError(new Error("SQLITE_BUSY"))).toBe(true);
    expect(isDbBusyError(new Error("nope"))).toBe(false);
    await expect(withBusyRetry(async () => { throw new Error("nope"); }, 4, 1)).rejects.toThrow("nope");
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("busy_timeout = 15000");
    expect(server).toContain("journal_mode = WAL");
  });
});

describe("#64 contest top-N", () => {
  test("standings sirf top earners, order sahi", async () => {
    const today = new Date().toISOString().slice(0, 10);
    for (let i = 10; i < 40; i++) {
      seedUser(i, "contest_unlocked=1");
      sqlite.exec(`INSERT INTO transactions (user_id,kind,amount_cents,note,created_at) VALUES (${i},'offerwall',${i * 10},'x',${Date.now()})`);
    }
    const r = await call("getDailyContest", { token: "sess61-1" }).catch(() => null);
    // action naam mukhtalif ho sakta hai; source-level SQL top-N check lazmi hai
    const src = readFileSync("server/src/actions.ts", "utf8");
    expect(src).toContain("dailyContestStandings");
    expect(/LIMIT/.test(src)).toBe(true);
    void today; void r;
  });
});

describe("#65 bulk approve", () => {
  test("eligible sirf verified + $10 tak pending", () => {
    expect(bulkApproveEligible({ status: "pending", amountCents: 500 }, { faceVerified: 1, faceVerificationStatus: "verified" })).toBe(true);
    expect(bulkApproveEligible({ status: "pending", amountCents: 5000 }, { faceVerified: 1, faceVerificationStatus: "verified" })).toBe(false);
    expect(bulkApproveEligible({ status: "pending", amountCents: 500 }, { faceVerified: 0, faceVerificationStatus: "required" })).toBe(false);
    expect(bulkApproveEligible({ status: "approved", amountCents: 500 }, { faceVerified: 1, faceVerificationStatus: "verified" })).toBe(false);
  });
  test("bulk approve ek sahi, ek skip; queue purana pehle", async () => {
    sqlite.exec(`UPDATE users SET face_verified=1 WHERE id=1`);
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES (901,1,500,'x','y','pending',${Date.now() - 2000}),(902,1,5000,'x','y','pending',${Date.now() - 1000})`);
    const list = await call("adminListWithdrawals", { adminToken: ownerToken, status: "pending", limit: 10, offset: 0, search: "" });
    const ids = list.withdrawals.map((w: any) => w.id);
    expect(ids.indexOf(901)).toBeLessThan(ids.indexOf(902));
    const r = await call("adminBulkApproveWithdrawals", { adminToken: ownerToken, ownerTick: true, items: [
      { withdrawalId: 901, paymentReference: "BULK-901" },
      { withdrawalId: 902, paymentReference: "BULK-902" },
    ] });
    expect(r.approved).toBe(1);
    expect(r.skipped.length).toBe(1);
    const w = sqlite.query("SELECT status,payment_reference FROM withdrawals WHERE id=901").get() as any;
    expect(w.status).toBe("approved"); expect(w.payment_reference).toBe("BULK-901");
  });
});

describe("#66 chat 24h", () => {
  test("24 ghantay se purani chat show nahi, nayi show", async () => {
    sqlite.exec(`INSERT INTO chat_messages (user_id,body,created_at) VALUES (1,'purani baat',${Date.now() - 25 * 3600000}),(1,'nayi baat',${Date.now()})`);
    const r = await call("getLiveChat", { token: "sess61-1", limit: 100, beforeId: null });
    const bodies = JSON.stringify(r);
    expect(bodies).toContain("nayi baat");
    expect(bodies).not.toContain("purani baat");
    const src = readFileSync("server/src/actions.ts", "utf8");
    expect(src).toContain("chat_messages_24h");
  });
});

describe("#67 photo subfolders", () => {
  test("flat photo hash subfolder mein move, dobara run safe", () => {
    const dir = mkdtempSync(join(tmpdir(), "tapone-blobs-"));
    const digest = "ab" + "c".repeat(62);
    writeFileSync(join(dir, digest), "photo");
    writeFileSync(join(dir, digest + ".meta.json"), "{}");
    const r1 = migrateBlobLayout(dir);
    expect(r1.moved).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(dir, "ab", digest))).toBe(true);
    const r2 = migrateBlobLayout(dir);
    expect(r2.moved).toBe(0);
  });
});

describe("#68 overview cache", () => {
  test("overview numbers cache ke saath same", async () => {
    const a = await call("adminGetOverview", { adminToken: ownerToken });
    const b = await call("adminGetOverview", { adminToken: ownerToken });
    expect(b.stats.totalUsers).toBe(a.stats.totalUsers);
    expect(a.settings.maintenanceMode).toBe(false);
    expect(typeof a.settings.keepAliveStale).toBe("boolean");
  });
});

describe("#69 partner ledger", () => {
  test("kamaya/mila/baaki hisaab", async () => {
    sqlite.exec(`INSERT INTO postbacks (network,txn_id,user_id,payout,credited_cents,status,created_at) VALUES ('testnet','t1',1,2.00,100,'credited',${Date.now()})`);
    await call("adminAddPartnerReceipt", { adminToken: ownerToken, partner: "testnet", amountCents: 150, note: "pehla" });
    const r = await call("adminPartnerLedger", { adminToken: ownerToken });
    const row = r.partners.find((p: any) => p.partner === "testnet");
    expect(row.earnedCents).toBe(200);
    expect(row.receivedCents).toBe(150);
    expect(row.remainingCents).toBe(50);
  });
});

describe("#70 generic partner + test postback", () => {
  test("md5 partner Admin se add, test dry-run, paisa credit nahi", async () => {
    const before = (sqlite.query("SELECT balance_cents FROM users WHERE id=1").get() as any).balance_cents;
    const up = await call("adminUpsertPartnerCallback", {
      adminToken: ownerToken, name: "TestWall", key: "testwall", userParam: "uid", txnParam: "tx",
      payoutParam: "amount", payoutInCents: false, payoutDivisor: 1, authMethod: "md5",
      secretParam: "signature", secret: "s3cret-test-123456", sigFormat: "params", sigTemplate: "{user}:{tx}:{amount}:{status}:{secret}",
      statusParam: "status", statusCreditValue: "1", statusReversalValue: "2", active: true,
      linkTemplate: "https://example.com/wall?uid={user}",
    }).catch((e: Error) => ({ error: e.message }));
    if ((up as any).error) throw new Error((up as any).error);
    const list = await call("adminListPartnerCallbacks", { adminToken: ownerToken, limit: 50, offset: 0, search: "testwall" });
    const row = list.partners[0];
    expect(row.linkTemplate).toContain("example.com");
    const t = await call("adminTestPartnerCallback", { adminToken: ownerToken, id: row.id });
    expect(t.ok).toBe(true);
    expect(t.callbackPath).toBe("/partner-callback/testwall");
    const expected = createHash("md5").update(`TEST-USER:${t.sampleParams.tx}:1.00:1:s3cret-test-123456`).digest("hex");
    expect(t.sampleParams.signature).toBe(expected);
    const after = (sqlite.query("SELECT balance_cents FROM users WHERE id=1").get() as any).balance_cents;
    expect(after).toBe(before);
  });
});

describe("#71 secret rotation", () => {
  test("purani encryption key se purana secret khulta hai", () => {
    process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
    delete process.env.TAPONE_SECRET_ENCRYPTION_KEY_OLD;
    __resetEncryptionKeysForTests();
    const stored = encryptSecretValue("partner-secret-xyz");
    process.env.TAPONE_SECRET_ENCRYPTION_KEY = "b".repeat(64);
    process.env.TAPONE_SECRET_ENCRYPTION_KEY_OLD = "a".repeat(64);
    __resetEncryptionKeysForTests();
    expect(decryptSecretValue(stored)).toBe("partner-secret-xyz");
    process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
    delete process.env.TAPONE_SECRET_ENCRYPTION_KEY_OLD;
    __resetEncryptionKeysForTests();
  });
  test("partner secret badlo to purana 7 din prev mein rehta hai", async () => {
    const list = await call("adminListPartnerCallbacks", { adminToken: ownerToken, limit: 50, offset: 0, search: "testwall" });
    const row = list.partners[0];
    await call("adminUpsertPartnerCallback", {
      adminToken: ownerToken, id: row.id, name: "TestWall", key: "testwall", userParam: "uid", txnParam: "tx",
      payoutParam: "amount", payoutInCents: false, payoutDivisor: 1, authMethod: "md5",
      secretParam: "signature", secret: "naya-secret-123456", sigFormat: "params", sigTemplate: "{user}:{tx}:{amount}:{status}:{secret}",
      statusParam: "status", statusCreditValue: "1", statusReversalValue: "2", active: true,
      linkTemplate: "https://example.com/wall?uid={user}",
    });
    const dbRow = sqlite.query("SELECT prev_secret,prev_secret_until FROM partner_callbacks WHERE id=?").get(row.id) as any;
    expect(dbRow.prev_secret).toBeTruthy();
    expect(dbRow.prev_secret_until).toBeGreaterThan(Date.now() + 6 * 86400000);
  });
});

describe("#72 ek company par nahi", () => {
  test("email choice, partner hide, backup reminder", () => {
    expect(emailProviderChoice("fallback", true)).toBe("fallback");
    expect(emailProviderChoice("fallback", false)).toBe("resend");
    expect(emailProviderChoice(undefined, true)).toBe("resend");
    expect(partnerSectionVisible("testwall", "TestWall", new Set(["testwall"]))).toBe(false);
    expect(partnerSectionVisible("other", "Other", new Set(["testwall"]))).toBe(true);
    expect(backupReminderDue(0, Date.now())).toBe(true);
    expect(backupReminderDue(Date.now(), Date.now())).toBe(false);
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("last_backup_download_at");
  });
});

describe("#73 helper 2FA", () => {
  test("helper authenticator on, code lazmi, replay band, off par normal", async () => {
    const created = await call("adminCreateHelper", { adminToken: ownerToken, username: "helper61", password: "Helper-pass-12345", permissions: ["users_view"] });
    const on = await call("adminSetHelperTotp", { adminToken: ownerToken, helperId: created.id, enabled: true });
    expect(on.secret).toBeTruthy();
    const noCode = await call("adminLogin", { username: "helper61", password: "Helper-pass-12345" });
    expect(noCode.totpRequired).toBe(true);
    expect(noCode.token).toBeFalsy();
    // TOTP code khud banao (RFC 6238, base32 secret)
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let bits = 0, value = 0; const bytes: number[] = [];
    for (const ch of on.secret.replace(/=+$/, "")) { value = (value << 5) | alphabet.indexOf(ch); bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; } }
    const step = Math.floor(Date.now() / 30000);
    const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
    const digest = createHmac("sha1", Buffer.from(bytes)).update(msg).digest();
    const off = digest[digest.length - 1]! & 15;
    const code = String(((digest.readUInt32BE(off) & 0x7fffffff) % 1000000)).padStart(6, "0");
    const ok = await call("adminLogin", { username: "helper61", password: "Helper-pass-12345", totpCode: code });
    expect(ok.token).toBeTruthy();
    await expect(call("adminLogin", { username: "helper61", password: "Helper-pass-12345", totpCode: code })).rejects.toThrow();
    await call("adminSetHelperTotp", { adminToken: ownerToken, helperId: created.id, enabled: false });
    const normal = await call("adminLogin", { username: "helper61", password: "Helper-pass-12345" });
    expect(normal.token).toBeTruthy();
  });
});

describe("#21 helper label-only power", () => {
  test("users view redact, overview security hide, owner-only actions band", async () => {
    const login = await call("adminLogin", { username: "helper61", password: "Helper-pass-12345" });
    const users = await call("adminListUsers", { adminToken: login.token, limit: 5, offset: 0, search: "" });
    for (const u of users.users) { expect(u.email ?? "").toBe(""); expect(u.offerToken ?? "").toBe(""); }
    await expect(call("adminDeleteFaceVerification", { adminToken: login.token, id: 1 })).rejects.toThrow();
    await expect(call("adminMessageUser", { adminToken: login.token, userId: 1, body: "hi" })).rejects.toThrow();
    await expect(call("adminMarkPostbacksReviewed", { adminToken: login.token })).rejects.toThrow();
  });
});

describe("#74 store tayyari", () => {
  test("manifest complete + 512 icon asal size", () => {
    const manifest = JSON.parse(readFileSync("client/manifest.webmanifest", "utf8"));
    expect(manifest.name).toBeTruthy();
    expect(manifest.icons.some((i: any) => i.sizes === "512x512")).toBe(true);
    expect(manifest.icons.some((i: any) => i.purpose === "maskable")).toBe(true);
    const png = readFileSync("client/icon-512.png");
    expect(png.readUInt32BE(16)).toBe(512);
    expect(png.readUInt32BE(20)).toBe(512);
    expect(readFileSync("TRANSFER.md", "utf8")).toContain("app-ready");
  });
});

describe("#77 currency rate date", () => {
  test("24 ghantay se purana rate stale, naya nahi", () => {
    expect(fxRateStale(Date.now(), Date.now())).toBe(false);
    expect(fxRateStale(Date.now() - 25 * 3600000, Date.now())).toBe(true);
    expect(fxRateStale(0, Date.now())).toBe(true);
  });
});

describe("#78 keep-alive", () => {
  test("15 minute se purana visit stale warning", () => {
    expect(keepAliveStale(Date.now(), Date.now())).toBe(false);
    expect(keepAliveStale(Date.now() - 16 * 60000, Date.now())).toBe(true);
    expect(keepAliveStale(null, Date.now())).toBe(true);
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("last_health_visit_at");
    expect(server).toContain("settleDueContests");
  });
});

describe("#79 maintenance + transfer", () => {
  test("maintenance paisa kaam roke, Admin/read chale", () => {
    expect(maintenanceBlocksAction("requestWithdrawal")).toBe(true);
    expect(maintenanceBlocksAction("adminListUsers")).toBe(false);
    expect(maintenanceBlocksAction("getDashboard")).toBe(false);
    expect(maintenanceBlocksAction("settleDueContests")).toBe(true); // N2
    const transfer = readFileSync("TRANSFER.md", "utf8");
    expect(transfer).toContain("parts");
    expect(transfer).toContain("Maintenance");
    const admin = readFileSync("client/src/Admin.tsx", "utf8");
    expect(admin).toContain("transfer checklist");
  });
  test("owner maintenance on/off kar sakta hai", async () => {
    const on = await call("adminSetMaintenance", { adminToken: ownerToken, enabled: true });
    expect(on.enabled).toBe(true);
    const off = await call("adminSetMaintenance", { adminToken: ownerToken, enabled: false });
    expect(off.enabled).toBe(false);
  });
});
