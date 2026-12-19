// Audit 2026-12-19 problems 1-4 (Ahmee approved; 5 nahi):
// 1) signOut par cookie saaf (server "logout" dhoondta tha) +
//    plain legacy session row bhi delete.
// 2) purana token cookie mein sirf asal zinda session ho to shift.
// 3) step-up proof authenticator secret se bandhi — TOTP band/
//    naya lagao to purani proof nahi chalti.
// 4) paisay walay Admin kaam (redeem/proof/partner secret/user
//    password reset/promoter panel password) bina step-up nahi.
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, createHmac } from "node:crypto";
import * as schema from "../server/src/schema";

process.env.ADMIN_PASSWORD = "Audit14AdminPass!";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "b".repeat(64);
delete process.env.RESEND_API_KEY;
process.env.DATABASE_PATH = join(
  mkdtempSync(join(tmpdir(), "tapone-audit14-")),
  "t.db",
);
const A = await import("../server/src/actions");
const sqlite = new Database(":memory:");
for (const file of readdirSync("drizzle")
  .filter((f) => f.endsWith(".sql"))
  .sort()) {
  for (const stmt of readFileSync(join("drizzle", file), "utf8").split(
    "--> statement-breakpoint",
  )) {
    const t = stmt.trim();
    if (!t) continue;
    try {
      sqlite.exec(t);
    } catch (e) {
      if (!/duplicate column name|already exists/i.test(String(e))) throw e;
    }
  }
}
const rawDb = drizzle(sqlite, { schema });
const db = Object.assign(rawDb, {
  batch: async (statements: unknown[]) => {
    const execOne = (stmt: unknown): unknown => {
      const q = stmt as {
        sync?: () => unknown;
        all?: () => unknown;
        run?: () => unknown;
        config?: { returning?: unknown; fields?: unknown };
      };
      if (typeof q.sync === "function") return q.sync();
      if ((q.config?.returning || q.config?.fields) && q.all) return q.all();
      if (q.run) return q.run();
      if (q.all) return q.all();
      return stmt;
    };
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const out = statements.map(execOne);
      sqlite.exec("COMMIT");
      return out;
    } catch (e) {
      sqlite.exec("ROLLBACK");
      throw e;
    }
  },
});
const ctx = {
  db: () => db,
  clientIp: "127.0.0.1",
  invalidateQueries: () => {},
  blobs: {
    put: async () => {},
    getUrl: async (k: string) => `blob://${k}`,
    delete: async () => {},
  },
} as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (
    A.Actions as Record<
      string,
      { handler: (c: never, a: never) => Promise<any> }
    >
  )[action]!.handler(ctx, args as never);

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function totpAt(secret: string, step: number): string {
  let bits = 0, value = 0;
  const bytes: number[] = [];
  for (const ch of secret.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(msg).digest();
  const off = (digest[19] ?? 0) & 15;
  const code =
    (((digest[off] ?? 0) & 127) << 24) |
    ((digest[off + 1] ?? 0) << 16) |
    ((digest[off + 2] ?? 0) << 8) |
    (digest[off + 3] ?? 0);
  return String(code % 1_000_000).padStart(6, "0");
}
const stepNow = () => Math.floor(Date.now() / 30_000);
const count = (sqlText: string): number =>
  Number((sqlite.query(sqlText).get() as { n: number }).n);
const stepUpKey = (token: string) =>
  "admin_stepup_" +
  createHash("sha256").update(token).digest("hex").slice(0, 24);
const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");

let ownerToken = "";
// Doosra owner session jo kabhi authenticator verify nahi karta
// (chori shuda / purana session wala scene).
const staleToken = "adm-stale-session-token-0123456789abcdef";

beforeAll(async () => {
  const owner = await call("adminLogin", {
    username: "admin",
    password: "Audit14AdminPass!",
  });
  ownerToken = owner.token;
  const now = Date.now();
  sqlite.exec(
    `INSERT INTO users (id, user_code, name, email, referral_code, balance_cents, total_earned_cents, email_verified, last_seen_at, created_at)
     VALUES (1, 'U-A14', 'Audit User', 'audit14@example.com', 'REFA14', 0, 0, 1, ${now}, ${now})`,
  );
  sqlite.exec(
    `INSERT INTO sessions (token, user_id, created_at, last_seen_at)
     VALUES ('${hash(staleToken)}', -1, ${now}, ${now})`,
  );
});

describe("audit 1: logout cookie + session saaf", () => {
  test("server signOut par cookie clear karta hai, fail par bhi", () => {
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain('body.action === "signOut"');
    expect(server).toContain("errResp.headers.append(\"set-cookie\"");
    expect(server).not.toContain('if (body.action === "logout") setTok');
  });
  test("signOut plain legacy session row bhi delete karta hai", async () => {
    const now = Date.now();
    const plain = "plain-legacy-user-token-0123456789";
    sqlite.exec(
      `INSERT INTO sessions (token, user_id, created_at, last_seen_at)
       VALUES ('${plain}', 1, ${now}, ${now})`,
    );
    await call("signOut", { token: plain });
    expect(count(`SELECT count(*) n FROM sessions WHERE token = '${plain}'`)).toBe(0);
  });
});

describe("audit 2: nakli token cookie overwrite nahi", () => {
  test("legacy shift se pehle asal zinda session check hota hai", () => {
    const server = readFileSync("server/src/server.ts", "utf8");
    expect(server).toContain("legacyTokenIsLiveSession");
    expect(server).toContain("if (legacyTokenIsLiveSession(f, value))");
    // Qisam + expiry dono check: user>0 idle, admin -1 24h, panel table.
    expect(server).toContain("row.user_id === -1");
    expect(server).toContain("promoter_panel_sessions WHERE token IN");
  });
});

describe("audit 3+4: TOTP proof bandhi + paisay walay kaam", () => {
  let secret = "";
  test("TOTP off ho to redeem banta hai (purana scene same)", async () => {
    const made = await call("adminCreateRedeemCode", {
      adminToken: ownerToken, code: "AUDIT14A", amountCents: 100, maxUses: 1,
    });
    expect(made.ok).toBe(true);
  });
  test("TOTP on + verify shuda session: redeem banta hai", async () => {
    const begin = await call("adminBeginTotpSetup", {
      adminToken: ownerToken, currentPassword: "Audit14AdminPass!",
    });
    secret = begin.secret;
    await call("adminConfirmTotpSetup", {
      adminToken: ownerToken, code: totpAt(secret, stepNow()),
    });
    // Confirm doosri owner sessions band kar deta hai; stale
    // session dobara daala taake step-up wala scene alag test ho.
    const now = Date.now();
    sqlite.exec(
      `INSERT OR REPLACE INTO sessions (token, user_id, created_at, last_seen_at)
       VALUES ('${hash(staleToken)}', -1, ${now}, ${now})`,
    );
    const made = await call("adminCreateRedeemCode", {
      adminToken: ownerToken, code: "AUDIT14B", amountCents: 100, maxUses: 1,
    });
    expect(made.ok).toBe(true);
  });
  test("bina step-up session: paanchon paisay walay kaam band", async () => {
    const attempts: [string, Record<string, unknown>][] = [
      ["adminCreateRedeemCode", { code: "AUDIT14C", amountCents: 100, maxUses: 1 }],
      ["adminDecideProofReward", { id: 1, decision: "approved" }],
      ["adminUpsertPartnerCallback", {
        key: "audit14wall", name: "Audit Wall", userParam: "uid",
        txnParam: "tx", payoutParam: "amt", secretParam: "sig",
        secret: "audit14-secret-0123456789",
      }],
      ["adminResetUserLogin", {
        userId: 1, newEmail: "new14@example.com", newPassword: "NewPass123!",
      }],
      ["adminChangePromoterPanelPassword", { panelId: 1, password: "PanelPass123!" }],
      ["adminCreatePromoterPanel", { userId: 1, loginId: "audit14panel", password: "PanelPass123!" }],
      ["adminSetRedeemCodeActive", { id: 1, active: true }],
    ];
    for (const [action, args] of attempts)
      await expect(
        call(action, { adminToken: staleToken, ...args }),
      ).rejects.toThrow(/Step-up verification required/);
  });
  test("purani plain-timestamp proof aur galat-secret proof nahi chalti", async () => {
    sqlite.exec(
      `INSERT OR REPLACE INTO settings (key, value) VALUES ('${stepUpKey(staleToken)}', '${Date.now()}')`,
    );
    await expect(
      call("adminCreateRedeemCode", {
        adminToken: staleToken, code: "AUDIT14D", amountCents: 100, maxUses: 1,
      }),
    ).rejects.toThrow(/Step-up verification required/);
    sqlite.exec(
      `INSERT OR REPLACE INTO settings (key, value) VALUES ('${stepUpKey(staleToken)}', '${Date.now()}:000000000000000000000000')`,
    );
    await expect(
      call("adminCreateRedeemCode", {
        adminToken: staleToken, code: "AUDIT14D", amountCents: 100, maxUses: 1,
      }),
    ).rejects.toThrow(/Step-up verification required/);
  });
  test("sahi code verify karne par wohi session kaam kar sakta hai", async () => {
    await call("adminStepUpVerify", {
      adminToken: staleToken, code: totpAt(secret, stepNow() + 1),
    });
    const made = await call("adminCreateRedeemCode", {
      adminToken: staleToken, code: "AUDIT14D", amountCents: 100, maxUses: 1,
    });
    expect(made.ok).toBe(true);
  });
  test("TOTP band karne par saari proof saaf; naya authenticator purani proof nahi manta", async () => {
    const oldProof = (
      sqlite.query("SELECT value FROM settings WHERE key = ?")
        .get(stepUpKey(staleToken)) as { value: string }
    ).value;
    await call("adminDisableTotp", {
      adminToken: ownerToken,
      currentPassword: "Audit14AdminPass!",
      code: totpAt(secret, stepNow()),
    });
    expect(count("SELECT count(*) n FROM settings WHERE key LIKE 'admin_stepup_%'")).toBe(0);
    // Naya authenticator (naya secret) lagao.
    const begin = await call("adminBeginTotpSetup", {
      adminToken: ownerToken, currentPassword: "Audit14AdminPass!",
    });
    const newSecret: string = begin.secret;
    expect(newSecret).not.toBe(secret);
    await call("adminConfirmTotpSetup", {
      adminToken: ownerToken, code: totpAt(newSecret, stepNow()),
    });
    // Purani proof wapis rakh kar try karo — nahi chalni chahiye.
    // (Confirm ne doosri owner sessions delete ki theen, stale
    // session dobara daala hai taake sirf proof wala scene test ho.)
    const now = Date.now();
    sqlite.exec(
      `INSERT OR REPLACE INTO sessions (token, user_id, created_at, last_seen_at)
       VALUES ('${hash(staleToken)}', -1, ${now}, ${now})`,
    );
    sqlite.exec(
      `INSERT OR REPLACE INTO settings (key, value) VALUES ('${stepUpKey(staleToken)}', '${oldProof}')`,
    );
    await expect(
      call("adminCreateRedeemCode", {
        adminToken: staleToken, code: "AUDIT14E", amountCents: 100, maxUses: 1,
      }),
    ).rejects.toThrow(/Step-up verification required/);
  });
});
