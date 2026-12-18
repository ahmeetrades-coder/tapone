// Problems 10-14 (owner order 2026-12-18): face-off phansi
// withdrawal, block promoter commission, chargeback inaam cap +
// hissa wapis, block check-in bonus 14 din baad, server photo hash.
// Deterministic: fixed offsets from one captured "now", in-memory DB.
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import * as schema from "../server/src/schema";
import {
  bulkApproveEligible,
  cappedClawCents,
  levelRewardShortfallCents,
} from "../server/src/policy";
import { serverPerceptualHash } from "../server/src/imageHash";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
const A = await import("../server/src/actions");
const { Actions } = A;

const sqlite = new Database(":memory:");
for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()) {
  for (const stmt of readFileSync(join("drizzle", file), "utf8").split("--> statement-breakpoint")) {
    const t = stmt.trim();
    if (!t) continue;
    try { sqlite.exec(t); } catch (e) {
      if (!/duplicate column name|already exists/i.test(String(e))) throw e;
    }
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
const ctx = {
  db: () => db, clientIp: "127.0.0.1", invalidateQueries: () => {},
  blobs: { put: async () => {}, getUrl: async (k: string) => `blob://${k}`, delete: async () => {} },
} as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (Actions as Record<string, { handler: (c: never, a: never) => Promise<any> }>)[action]!.handler(ctx, args as never);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;
let ownerToken = "";

function seedUser(id: number, opts: { balance?: number; total?: number; blocked?: number; referredBy?: number; createdAt?: number; faceStatus?: string; paidJson?: string } = {}) {
  sqlite.exec(
    `INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,blocked,referred_by_id,face_verification_status,title_rewards_paid_json,last_seen_at,created_at)
     VALUES (${id},'U-${id}','user${id}','user${id}@example.com','REF${id}','OT-${id}',${opts.balance ?? 1000},${opts.total ?? 0},1,${opts.blocked ?? 0},${opts.referredBy ?? "NULL"},'${opts.faceStatus ?? "none"}','${opts.paidJson ?? "[]"}',${NOW},${opts.createdAt ?? NOW})`,
  );
  const token = `sess1031-${id}`;
  sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',${id},${NOW},${NOW})`);
  return token;
}
const balanceOf = (id: number) =>
  (sqlite.query("SELECT balance_cents AS b FROM users WHERE id=?").get(id) as { b: number }).b;
function setFaceEnabled(on: boolean) {
  sqlite.exec(`INSERT INTO settings (key,value) VALUES ('face_verification_enabled','${on ? "1" : "0"}')
    ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
  A.clearSettingsCacheForTests();
}

beforeAll(async () => {
  A.clearSettingsCacheForTests();
  sqlite.exec("DELETE FROM settings WHERE key LIKE 'admin_%'");
  seedUser(1);
  const owner = await call("adminLogin", { username: "admin", password: "test-owner-password-123" });
  ownerToken = owner.token;
});

describe("#10 face band: phansi withdrawal", () => {
  test("bulk eligibility: face off par awaiting chalti hai, on par nahi", () => {
    const u = { faceVerified: 0, faceVerificationStatus: "required", blocked: 0, emailVerified: 1 };
    expect(bulkApproveEligible({ status: "awaiting_verification", amountCents: 500 }, u, false)).toBe(true);
    expect(bulkApproveEligible({ status: "awaiting_verification", amountCents: 500 }, u, true)).toBe(false);
    expect(bulkApproveEligible({ status: "pending", amountCents: 500 }, u, true)).toBe(false);
  });
  test("face off: Admin awaiting withdrawal approve kar sakta hai, paisa gum nahi", async () => {
    seedUser(20, { faceStatus: "required" });
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,status,created_at) VALUES (20,20,500,'paypal','awaiting_verification',${NOW})`);
    setFaceEnabled(false);
    await call("adminDecideWithdrawal", { adminToken: ownerToken, withdrawalId: 20, decision: "approved", note: "", paymentReference: "REF-FACE-OFF-20" });
    const w = sqlite.query("SELECT status FROM withdrawals WHERE id=20").get() as { status: string };
    expect(w.status).toBe("approved");
    const u = sqlite.query("SELECT face_verification_status AS s FROM users WHERE id=20").get() as { s: string };
    expect(u.s).toBe("none");
  });
  test("face on: awaiting approve ab bhi rukta hai", async () => {
    seedUser(21, { faceStatus: "required" });
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,status,created_at) VALUES (21,21,500,'paypal','awaiting_verification',${NOW})`);
    setFaceEnabled(true);
    await expect(
      call("adminDecideWithdrawal", { adminToken: ownerToken, withdrawalId: 21, decision: "approved", note: "", paymentReference: "REF-FACE-ON-21" }),
    ).rejects.toThrow(/awaiting face verification/);
    const w = sqlite.query("SELECT status FROM withdrawals WHERE id=21").get() as { status: string };
    expect(w.status).toBe("awaiting_verification");
  });
});

describe("#11 block promoter commission", () => {
  test("approve block mein, Admin ko held $0.40 dikhe, unblock par khud mile, dohra nahi", async () => {
    seedUser(10, { blocked: 1, balance: 1000 });
    seedUser(11, { referredBy: 10 });
    sqlite.exec(`INSERT INTO promoter_panels (id,user_id,login_id,password_hash,created_at,updated_at) VALUES (10,10,'promo10','x',${NOW},${NOW})`);
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,status,created_at) VALUES (11,11,500,'paypal','pending',${NOW})`);
    await call("adminDecideWithdrawal", { adminToken: ownerToken, withdrawalId: 11, decision: "approved", note: "", paymentReference: "REF-PROMO-11" });
    expect(balanceOf(10)).toBe(1000); // block: abhi nahi mila
    const list = await call("adminListPromoterPanels", { adminToken: ownerToken, limit: 50, offset: 0, search: "" });
    const panel = list.panels.find((p: any) => p.userId === 10);
    expect(panel.heldCommissionCents).toBe(40);
    await call("adminSetUserBlocked", { adminToken: ownerToken, userId: 10, blocked: false });
    expect(balanceOf(10)).toBe(1040); // unblock: khud mil gaya
    await call("adminSetUserBlocked", { adminToken: ownerToken, userId: 10, blocked: false });
    expect(balanceOf(10)).toBe(1040); // dobara nahi
    const list2 = await call("adminListPromoterPanels", { adminToken: ownerToken, limit: 50, offset: 0, search: "" });
    expect(list2.panels.find((p: any) => p.userId === 10).heldCommissionCents).toBe(0);
  });
});

describe("#13 block check-in bonus 14 din baad", () => {
  test("20 din purana mukammal din unblock par bonus deta hai", async () => {
    seedUser(13, { blocked: 1, balance: 0, total: 150, createdAt: NOW - 21 * DAY });
    sqlite.exec(`INSERT INTO transactions (user_id,kind,amount_cents,note,created_at) VALUES (13,'offer_credit',150,'offer',${NOW - 20 * DAY})`);
    await call("adminSetUserBlocked", { adminToken: ownerToken, userId: 13, blocked: false });
    expect(balanceOf(13)).toBe(20); // Day 1 bonus $0.20
    await call("adminSetUserBlocked", { adminToken: ownerToken, userId: 13, blocked: false });
    expect(balanceOf(13)).toBe(20); // dohra nahi
  });
});

describe("#12 chargeback inaam cap + hissa wapis", () => {
  test("kul kata inaam se zyada kabhi nahi", () => {
    expect(cappedClawCents(500, 0, 300)).toBe(300);
    expect(cappedClawCents(500, 300, 300)).toBe(200);
    expect(cappedClawCents(500, 500, 300)).toBe(0);
    expect(cappedClawCents(500, 700, 300)).toBe(0);
    expect(levelRewardShortfallCents(500, 300, 200)).toBe(200);
    expect(levelRewardShortfallCents(500, 500, 200)).toBe(0);
    expect(levelRewardShortfallCents(1000, 300, 200)).toBe(200); // inaam barh jaye to bhi kata hissa hi
  });
  test("kata hissa title dobara kama kar wapis milta hai, ek dafa", async () => {
    const token = seedUser(30, { balance: 1000, total: 600, paidJson: '["Bronze"]' });
    sqlite.exec(`INSERT INTO level_reward_claims (user_id,title_name,title_level,amount_cents,created_at) VALUES (30,'Bronze',5,500,${NOW - DAY})`);
    sqlite.exec(`INSERT INTO transactions (user_id,kind,amount_cents,note,created_at) VALUES (30,'level_reward',500,'Level Reward — Bronze (Level 5)',${NOW - DAY})`);
    sqlite.exec(`INSERT INTO transactions (user_id,kind,amount_cents,note,created_at) VALUES (30,'level_reward',-200,'Level Reward chargeback clawback — Bronze (postback 999)',${NOW - DAY})`);
    await call("getLevel", { token });
    expect(balanceOf(30)).toBe(1200);
    await call("getLevel", { token });
    expect(balanceOf(30)).toBe(1200);
  });
  test("clawback ke teenon hisay cappedClawCents se guzartay hain", () => {
    const src = readFileSync("server/src/actions.ts", "utf8");
    expect(src).toContain("Check-in bonus chargeback clawback (bonus ${b.id}) ");
    expect(src).toContain("Contest prize chargeback clawback (prize ${pz.id}) ");
    expect((src.match(/cappedClawCents\(/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

// --- #14 server photo hash
function crc32(buf: Buffer) {
  const t: number[] = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  let c = 0xffffffff;
  for (const b of buf) c = t[(c ^ b) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const l = Buffer.alloc(4); l.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td));
  return Buffer.concat([l, td, c]);
}
function gradientPng(W: number, H: number, invert = false) {
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = y * (1 + W * 3) + 1 + x * 3;
    const v = (x < W / 2) !== invert ? 230 : 30;
    raw[o] = raw[o + 1] = raw[o + 2] = v;
  }
  const ih = Buffer.alloc(13);
  ih.writeUInt32BE(W, 0); ih.writeUInt32BE(H, 4); ih[8] = 8; ih[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ih), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const distance = (a: string, b: string) => {
  let n = BigInt("0x" + a) ^ BigInt("0x" + b), d = 0;
  while (n) { d += Number(n & 1n); n >>= 1n; }
  return d;
};

describe("#14 milti photo server number", () => {
  test("server hash: same photo size/format badlay to bhi milta, ulti photo door", async () => {
    const a = gradientPng(180, 160);
    const small = gradientPng(90, 80);
    const jpg = Buffer.from(await new (Bun as any).Image(a).jpeg().bytes());
    const webp = Buffer.from(await new (Bun as any).Image(a).webp().bytes());
    const ha = await serverPerceptualHash(a);
    expect(ha).toMatch(/^[0-9a-f]{16}$/);
    expect(await serverPerceptualHash(small)).toBe(ha);
    expect(distance((await serverPerceptualHash(jpg))!, ha!)).toBeLessThanOrEqual(6);
    expect(distance((await serverPerceptualHash(webp))!, ha!)).toBeLessThanOrEqual(6);
    expect(distance((await serverPerceptualHash(gradientPng(180, 160, true)))!, ha!)).toBeGreaterThan(6);
    expect(await serverPerceptualHash(Buffer.from("not an image"))).toBeNull();
  });
  test("phone ka jhoota number ignore, stored server wala, warning banta hai", async () => {
    const t40 = seedUser(40);
    const t41 = seedUser(41);
    const img = gradientPng(180, 160);
    await call("submitProofReward", {
      token: t40, kind: "facebook_follow", username: "ali",
      imageDataBase64: img.toString("base64"), imageMimeType: "image/png",
      perceptualHash: "ffffffffffffffff",
    });
    const row40 = sqlite.query("SELECT perceptual_hash AS p FROM proof_submissions WHERE user_id=40").get() as { p: string };
    expect(row40.p).not.toBe("ffffffffffffffff");
    expect(row40.p).toBe(await serverPerceptualHash(img));
    const img2 = gradientPng(90, 80);
    await call("submitProofReward", {
      token: t41, kind: "facebook_follow", username: "ali2",
      imageDataBase64: img2.toString("base64"), imageMimeType: "image/png",
      perceptualHash: "0000000000000000",
    });
    const list = await call("adminListProofRewards", { adminToken: ownerToken, limit: 50, offset: 0, search: "" });
    const sub41 = list.submissions.find((s: any) => s.userEmail === "user41@example.com");
    expect(sub41.duplicateWarning).not.toBeNull();
  });
});
