// Final gate (owner order 2026-12-18): previously solved money
// paths stay pakki, old databases migrate without loss, and a
// backup restores into a FRESH empty setup with money + photos
// intact (server transfer / bara server readiness).
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as schema from "../server/src/schema";
import {
  applyPendingRestore,
  buildBackupZip,
  stageRestore,
} from "../server/src/backup";

process.env.TAPONE_SECRET_ENCRYPTION_KEY = "b".repeat(64);
process.env.ADMIN_PASSWORD = "OwnerPass123!";
const { Actions, clearSettingsCacheForTests } = await import("../server/src/actions");

const migrationFiles = readdirSync("drizzle")
  .filter((f) => f.endsWith(".sql"))
  .sort();
function applyMigrations(sqlite: Database, upTo?: string) {
  for (const file of migrationFiles) {
    if (upTo && file > upTo) continue;
    const text = readFileSync(join("drizzle", file), "utf8");
    for (const stmt of text.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (!trimmed) continue;
      try {
        sqlite.exec(trimmed);
      } catch (err) {
        if (!/duplicate column name|already exists/i.test(String(err)))
          throw err;
      }
    }
  }
}

describe("old database migrates without loss", () => {
  test("0066-era data survives 0067+0068+0069", () => {
    const sqlite = new Database(":memory:");
    applyMigrations(sqlite, "0066_google_sub.sql");
    const now = Date.now();
    sqlite.exec(
      `INSERT INTO users (user_code,name,email,referral_code,balance_cents,total_earned_cents,created_at,last_seen_at)
       VALUES ('U-OLD1','olduser','old@example.com','REFOLD1',1234,5678,${now},${now})`,
    );
    sqlite.exec(
      `INSERT INTO withdrawals (user_id,amount_cents,method,details_json,status,created_at)
       VALUES (1,500,'paypal','{}','pending',${now})`,
    );
    applyMigrations(sqlite);
    const user = sqlite
      .query("SELECT balance_cents,total_earned_cents,vpn_checked FROM users WHERE id=1")
      .get() as { balance_cents: number; total_earned_cents: number; vpn_checked: number };
    expect(user.balance_cents).toBe(1234);
    expect(user.total_earned_cents).toBe(5678);
    expect(user.vpn_checked).toBeLessThan(3); // pending, not "No VPN"
    const tables = sqlite
      .query("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r: any) => r.name);
    expect(tables).toContain("admin_helpers");
    const indexes = sqlite
      .query("SELECT name FROM sqlite_master WHERE type='index'")
      .all()
      .map((r: any) => r.name);
    for (const idx of [
      "users_verified_id_idx",
      "users_vpn_pending_idx",
      "postbacks_status_id_idx",
      "withdrawals_status_amount_idx",
    ])
      expect(indexes, idx).toContain(idx);
  });
});

// --- money paths on a real migrated DB + real handlers ---
const sqlite = new Database(":memory:");
applyMigrations(sqlite);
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
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  },
});
const ctx = {
  db: () => db,
  clientIp: "127.0.0.2", // distinct from admin-helpers: shared login lockout
  invalidateQueries: () => {},
} as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (Actions as Record<string, { handler: (c: never, a: never) => Promise<never> }>)[action]!.handler(
    ctx,
    args as never,
  );
let ownerToken = "";
const balanceOf = (id: number) =>
  (sqlite.query("SELECT balance_cents b FROM users WHERE id=?").get(id) as { b: number }).b;

beforeAll(async () => {
  process.env.ADMIN_PASSWORD = "OwnerPass123!";
  // Settings cache process-wide hai; doosri test file ki DB garam
  // kar sakti hai. Fix1031 #20: TTL 30s hai, sleep ke bajaye clear.
  clearSettingsCacheForTests();
  const owner = (await call("adminLogin", {
    username: "admin",
    password: "OwnerPass123!",
  })) as { token: string };
  ownerToken = owner.token;
  const now = Date.now();
  // Referrer (1) + invitee (2, referred by 1) + plain user (3).
  sqlite.exec(
    `INSERT INTO users (id,user_code,name,email,referral_code,balance_cents,total_earned_cents,created_at,last_seen_at) VALUES
     (1,'U-REF','referrer','ref@example.com','REFREF1',0,0,${now},${now}),
     (2,'U-INV','invitee','inv@example.com','REFINV1',0,500,${now},${now}),
     (3,'U-PLAIN','plainuser','plain@example.com','REFPLN1',100,600,${now},${now})`,
  );
  sqlite.exec("UPDATE users SET referred_by_id=1 WHERE id=2");
  sqlite.exec(
    `INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES
     (1,2,500,'paypal','{"email":"inv@example.com"}','pending',${now}),
     (2,3,500,'paypal','{"email":"plain@example.com"}','pending',${now}),
     (3,3,500,'paypal','{"email":"plain@example.com"}','pending',${now})`,
  );
});

describe("withdrawal money paths", () => {
  test("approve needs payment reference; pays invite commission once", async () => {
    await expect(
      call("adminDecideWithdrawal", {
        adminToken: ownerToken,
        withdrawalId: 1,
        decision: "approved",
        note: "",
        paymentReference: "",
      }),
    ).rejects.toThrow(/payment reference/i);
    await call("adminDecideWithdrawal", {
      adminToken: ownerToken,
      withdrawalId: 1,
      decision: "approved",
      note: "",
      paymentReference: "TXN-REG-1",
    });
    // 8% of first $5 withdrawal = $0.40 to the referrer.
    expect(balanceOf(1)).toBe(40);
    // Approving again must not pay commission twice.
    await call("adminDecideWithdrawal", {
      adminToken: ownerToken,
      withdrawalId: 1,
      decision: "approved",
      note: "",
      paymentReference: "TXN-REG-1",
    }).catch(() => {});
    expect(balanceOf(1)).toBe(40);
  });
  test("same payment reference cannot settle a second withdrawal", async () => {
    await expect(
      call("adminDecideWithdrawal", {
        adminToken: ownerToken,
        withdrawalId: 2,
        decision: "approved",
        note: "",
        paymentReference: "TXN-REG-1",
      }),
    ).rejects.toThrow(/already settled/i);
  });
  test("reject refunds the balance exactly once", async () => {
    expect(balanceOf(3)).toBe(100);
    await call("adminDecideWithdrawal", {
      adminToken: ownerToken,
      withdrawalId: 3,
      decision: "rejected",
      note: "",
      paymentReference: "",
    });
    expect(balanceOf(3)).toBe(600);
    await call("adminDecideWithdrawal", {
      adminToken: ownerToken,
      withdrawalId: 3,
      decision: "rejected",
      note: "",
      paymentReference: "",
    }).catch(() => {});
    expect(balanceOf(3)).toBe(600);
  });
});

describe("backup restores into a fresh empty setup", () => {
  test("DB + photo survive build -> stage -> apply on new paths", async () => {
    const srcDir = mkdtempSync(join(tmpdir(), "tapone-src-"));
    const dstDir = mkdtempSync(join(tmpdir(), "tapone-dst-"));
    const srcDb = join(srcDir, "app.db");
    const src = new Database(srcDb);
    applyMigrations(src);
    const now = Date.now();
    src.exec(
      `INSERT INTO users (user_code,name,email,referral_code,balance_cents,total_earned_cents,created_at,last_seen_at)
       VALUES ('U-MOVE','moveuser','move@example.com','REFMOVE1',777,999,${now},${now})`,
    );
    src.close();
    const blobs = join(srcDir, "blobs");
    mkdirSync(blobs, { recursive: true });
    // Live blob shape: flat file named sha256(key) + meta sidecar.
    const { createHash } = await import("node:crypto");
    const key = "avatars/u1.webp";
    const blobName = createHash("sha256").update(key).digest("hex");
    writeFileSync(join(blobs, blobName), "fake-photo-bytes");
    writeFileSync(
      join(blobs, `${blobName}.meta.json`),
      JSON.stringify({ key, contentType: "image/webp", public: true }),
    );
    const plainZip = buildBackupZip(srcDb, blobs);
    // #28: restore encrypted-only hai — plain zip encrypt karke bhejo.
    const { encryptBackupStream } = await import("../server/src/secretCrypto");
    const encChunks: Uint8Array[] = [];
    const encReader = encryptBackupStream(new ReadableStream({ start(c) { c.enqueue(plainZip); c.close(); } })).getReader();
    for (;;) { const { done, value } = await encReader.read(); if (done) break; if (value) encChunks.push(value); }
    const zip = new Uint8Array(encChunks.reduce((n, c) => n + c.length, 0));
    let encAt = 0; for (const c of encChunks) { zip.set(c, encAt); encAt += c.length; }
    // Fresh setup: empty DB path + empty blobs dir, nothing else.
    const dstDb = join(dstDir, "app.db");
    const dstBlobs = join(dstDir, "blobs");
    mkdirSync(dstBlobs, { recursive: true });
    const staged = stageRestore(zip, dstDb);
    expect(staged.photos).toBeGreaterThanOrEqual(1);
    applyPendingRestore(dstDb, dstBlobs);
    const restored = new Database(dstDb, { readonly: true });
    const user = restored
      .query("SELECT balance_cents,total_earned_cents,email FROM users WHERE user_code='U-MOVE'")
      .get() as { balance_cents: number; total_earned_cents: number; email: string };
    expect(user.balance_cents).toBe(777);
    expect(user.total_earned_cents).toBe(999);
    restored.close();
    const restoredBlobs = readdirSync(dstBlobs).filter(
      (f) => !f.endsWith(".meta.json"),
    );
    expect(restoredBlobs.length).toBe(1);
    expect(readFileSync(join(dstBlobs, restoredBlobs[0]!), "utf8")).toBe(
      "fake-photo-bytes",
    );
  });
});
