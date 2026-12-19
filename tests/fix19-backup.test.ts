// Fix19 backup/restore 1-4: stable part-set ID, scheduled part
// sets counted/pruned, restore preserves current security state,
// streaming restore with bounded chunks.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync,
  rmSync, statSync, utimesSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
delete process.env.TAPONE_BACKUP_DIR;
const B = await import("../server/src/backup");
const { encryptBackupStream } = await import("../server/src/secretCrypto");

const root = join("/tmp", `tapone-fix19-${Date.now()}`);
mkdirSync(join(root, "blobs"), { recursive: true });
const dbPath = join(root, "app.db");
const sqlite = new Database(dbPath);
for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()) {
  for (const stmt of readFileSync(join("drizzle", file), "utf8").split("--> statement-breakpoint")) {
    const t = stmt.trim(); if (!t) continue;
    try { sqlite.exec(t); } catch (e) { if (!/duplicate column name|already exists/i.test(String(e))) throw e; }
  }
}
sqlite.exec(`INSERT INTO users (user_code,name,email,referral_code,last_seen_at,created_at) VALUES ('U-1','ahmee','a@example.com','REF1',${Date.now()},${Date.now()})`);
sqlite.close();

function addPhoto(i: number, bytes = 4000) {
  const key = `face-verification/user-1-photo${i}.jpg`;
  const name = createHash("sha256").update(key).digest("hex");
  writeFileSync(join(root, "blobs", name), new Uint8Array(bytes).fill(i + 1));
  writeFileSync(join(root, "blobs", `${name}.meta.json`), JSON.stringify({ key, contentType: "image/jpeg" }));
  return name;
}
for (let i = 0; i < 6; i++) addPhoto(i);

async function streamToFile(stream: ReadableStream<Uint8Array>, path: string) {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  writeFileSync(path, Buffer.concat(chunks));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("fix19 #1 stable backup set ID", () => {
  test("parts info/download ek hi ID, data badle to naya set, restore out-of-order complete", async () => {
    B.__resetBackupDownloadSetsForTests();
    const partBytes = 9000;
    const info1 = B.backupPartsInfo(dbPath, join(root, "blobs"), partBytes);
    const info2 = B.backupPartsInfo(dbPath, join(root, "blobs"), partBytes);
    expect(info1.parts.length).toBeGreaterThan(1);
    expect(info2.backupId).toBe(info1.backupId);
    expect(info2.createdAt).toBe(info1.createdAt);
    // Whole button guard: past restore limit = too large.
    expect(B.backupPartsInfo(dbPath, join(root, "blobs"), partBytes, { restoreLimitBytes: 1000 }).wholeTooLarge).toBe(true);
    expect(info1.wholeTooLarge).toBe(false);

    const planPaths = B.backupPartPlanPaths(dbPath, join(root, "blobs"), partBytes);
    expect(planPaths.length).toBe(info1.parts.length);
    // #108: DB part se bari hai to chunk entries, chunk000 ek dafa.
    expect(planPaths.flat().filter((x) => x === "app.db.chunk000").length).toBe(1);
    const dstDir = join(root, "restore1");
    mkdirSync(dstDir, { recursive: true });
    const dst = join(dstDir, "app.db");
    const dstDb = new Database(dst);
    dstDb.exec("CREATE TABLE users (id INTEGER PRIMARY KEY)");
    dstDb.close();
    const partPaths: string[] = [];
    for (const part of info1.parts) {
      const path = join(dstDir, `part${part.index}.zip.enc`);
      await streamToFile(
        encryptBackupStream(B.streamBackupPartZip(dbPath, join(root, "blobs"), part.index, {
          partBytes, backupId: info1.backupId, createdAt: info1.createdAt,
        })),
        path,
      );
      partPaths.push(path);
    }
    // Out of order, streaming file path: incomplete pehle, phir complete.
    const first = await B.stageRestorePartFile(partPaths[partPaths.length - 1]!, dst, true);
    expect(first.complete).toBe(false);
    expect(first.backupId).toBe(info1.backupId);
    let last: Awaited<ReturnType<typeof B.stageRestorePartFile>> | null = null;
    for (const path of partPaths.slice(0, -1))
      last = await B.stageRestorePartFile(path, dst, true);
    expect(last!.complete).toBe(true);
    expect(last!.photos).toBe(6);

    // Data badla (nayi photo) = naya set ID.
    addPhoto(99);
    const info3 = B.backupPartsInfo(dbPath, join(root, "blobs"), partBytes);
    expect(info3.backupId).not.toBe(info1.backupId);
    rmSync(join(root, "blobs", createHash("sha256").update("face-verification/user-1-photo99.jpg").digest("hex")));
    rmSync(join(root, "blobs", `${createHash("sha256").update("face-verification/user-1-photo99.jpg").digest("hex")}.meta.json`));
  });
});

describe("fix19 #2 scheduled part sets", () => {
  test("scheduled bara backup parts likhta hai, status set ko ek copy ginata hai", async () => {
    const dir = `${dbPath}.backups`;
    rmSync(dir, { recursive: true, force: true });
    let alert = "";
    const result = await B.runScheduledBackup({
      dbPath, blobsDir: join(root, "blobs"), backupDir: dir,
      partBytes: 9000, wholeLimitBytes: 1000,
      onAlert: (m) => { alert = m; },
    });
    expect(result.status).toBe("created-parts");
    if (result.status !== "created-parts") throw new Error("parts expected");
    expect(result.parts).toBeGreaterThan(1);
    expect(alert).toContain("parts");
    for (const path of result.paths) expect(existsSync(path)).toBe(true);
    const status = B.getScheduledBackupStatus(dbPath);
    expect(status.count).toBe(1);
    expect(status.incompleteCount).toBe(0);
    expect(status.latestAt).not.toBeNull();
    expect(status.latestBytes).toBe(result.bytes);
    expect(status.totalBytes).toBe(result.bytes);
    expect(status.stale).toBe(false);
  });

  test("prune: 7 complete sets rakhta hai, purana incomplete set saaf, part set poora rehta hai", () => {
    const dir = join(root, "prune");
    mkdirSync(dir, { recursive: true });
    const put = (name: string, day: number, size = 100) => {
      const path = join(dir, name);
      writeFileSync(path, new Uint8Array(size));
      const when = new Date(Date.UTC(2026, 0, day));
      utimesSync(path, when, when);
    };
    for (let day = 1; day <= 8; day++)
      put(`tapone-backup-2026-01-0${day}-00-00-00.zip.enc`, day);
    put("tapone-backup-2026-01-09-00-00-00.part1of2.zip.enc", 9);
    put("tapone-backup-2026-01-09-00-00-00.part2of2.zip.enc", 9);
    put("tapone-backup-2026-01-10-00-00-00.part1of3.zip.enc", 10); // incomplete, purana
    const removed = B.pruneScheduledBackups(dir, 7, 2 * 1024 * 1024 * 1024, Date.UTC(2026, 0, 20));
    const left = readdirSync(dir).sort();
    expect(removed).toBe(3); // 2 purane single + 1 incomplete part
    expect(left.length).toBe(8); // 6 single + part set ke 2
    expect(left).toContain("tapone-backup-2026-01-09-00-00-00.part1of2.zip.enc");
    expect(left).toContain("tapone-backup-2026-01-09-00-00-00.part2of2.zip.enc");
    expect(left.some((n) => n.includes("01-10"))).toBe(false);
    expect(left.some((n) => n.includes("01-01"))).toBe(false);
    // Total cap: newest set hamesha rehta hai, baaki cap se bahar saaf.
    const dir2 = join(root, "prune-cap");
    mkdirSync(dir2, { recursive: true });
    for (let day = 1; day <= 3; day++) {
      const path = join(dir2, `tapone-backup-2026-02-0${day}-00-00-00.zip.enc`);
      writeFileSync(path, new Uint8Array(100));
      const when = new Date(Date.UTC(2026, 1, day));
      utimesSync(path, when, when);
    }
    B.pruneScheduledBackups(dir2, 7, 150, Date.UTC(2026, 1, 20));
    expect(readdirSync(dir2)).toEqual(["tapone-backup-2026-02-03-00-00-00.zip.enc"]);
  });

  test("restart: latest complete part set interval se naya ho to dobara backup nahi; sirf incomplete ho to chalta hai", async () => {
    // Upar wala scheduled part set fresh hai — restart par nahi chalna chahiye.
    const dir = `${dbPath}.backups`;
    const before = readdirSync(dir).sort();
    const stop = B.startScheduledBackups({
      dbPath, blobsDir: join(root, "blobs"), intervalMs: 60_000, initialDelayMs: 10,
    });
    await sleep(250);
    stop();
    expect(readdirSync(dir).sort()).toEqual(before);

    // Sirf incomplete set = koi complete backup nahi, run hona chahiye.
    const db3 = join(root, "app3.db");
    copyFileSync(dbPath, db3);
    const dir3 = `${db3}.backups`;
    mkdirSync(dir3, { recursive: true });
    writeFileSync(join(dir3, "tapone-backup-2026-12-18-00-00-00.part1of2.zip.enc"), new Uint8Array(10));
    const stop3 = B.startScheduledBackups({
      dbPath: db3, blobsDir: join(root, "blobs"), intervalMs: 60_000, initialDelayMs: 10,
    });
    let created = false;
    for (let i = 0; i < 40 && !created; i++) {
      await sleep(100);
      created = readdirSync(dir3).some((n) => n.endsWith(".zip.enc") && !n.includes(".part"));
    }
    stop3();
    expect(created).toBe(true);
  });
});

describe("fix19 #3 restore purani security zinda nahi karta", () => {
  test("promoter/helper/route/blocked/admin current rehta hai, paisa backup se", () => {
    const dir = join(root, "sanitize");
    mkdirSync(dir, { recursive: true });
    const schemaSql = `
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE admin_helpers (id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, permissions_json TEXT, active INTEGER, created_at INTEGER, last_login_at INTEGER, totp_secret TEXT, totp_enabled INTEGER, totp_last_step INTEGER);
      CREATE TABLE promoter_panels (id INTEGER PRIMARY KEY, user_id INTEGER, login_id TEXT, password_hash TEXT, suspended INTEGER, created_at INTEGER, updated_at INTEGER);
      CREATE TABLE promoter_panel_sessions (token TEXT, panel_id INTEGER, created_at INTEGER);
      CREATE TABLE sessions (token TEXT, user_id INTEGER, created_at INTEGER);
      CREATE TABLE email_verifications (id INTEGER PRIMARY KEY, email TEXT);
      CREATE TABLE chat_blocks (id INTEGER PRIMARY KEY, user_id INTEGER, expires_at INTEGER);
      CREATE TABLE banned_countries (country_code TEXT PRIMARY KEY);
      CREATE TABLE abuse_limits (key TEXT PRIMARY KEY, payload_json TEXT, updated_at INTEGER);
      CREATE TABLE users (id INTEGER PRIMARY KEY, blocked INTEGER, is_chat_manager INTEGER, face_verified INTEGER, face_verification_status TEXT, balance_cents INTEGER);
      CREATE TABLE withdrawals (id INTEGER PRIMARY KEY, status TEXT, admin_note TEXT, payment_reference TEXT, decided_at INTEGER);
    `;
    const cur = new Database(join(dir, "current.db"));
    cur.exec(schemaSql);
    cur.exec(`
      INSERT INTO settings VALUES ('admin_username','owner'),('admin_password','NEW'),('admin_totp_secret','NEW-TOTP'),
        ('admin_route_word','newadminword'),('panel_route_word','newpanelword'),('health_link_word','newhealth'),('site_name','current-name');
      INSERT INTO admin_helpers VALUES (1,'helper1','NEW-HASH','["users_view"]',0,1,NULL,'HELPER-TOTP',1,5),
        (2,'helper2','HASH2','[]',1,2,NULL,'',0,-1);
      INSERT INTO promoter_panels VALUES (1,10,'promoter-new','NEW-PANEL-HASH',1,1,2);
      INSERT INTO chat_blocks VALUES (1,10,NULL);
      INSERT INTO banned_countries VALUES ('PK');
      INSERT INTO abuse_limits VALUES ('login:1','{"locked":true}',1);
      INSERT INTO users VALUES (10,1,0,0,'none',9999),(11,0,1,1,'none',8888);
      INSERT INTO withdrawals VALUES (1,'approved','paid','REF-NEW',123);
    `);
    cur.close();
    const staged = new Database(join(dir, "staged.db"));
    staged.exec(schemaSql);
    staged.exec(`
      INSERT INTO settings VALUES ('admin_username','oldowner'),('admin_password','OLD'),('admin_totp_secret','OLD-TOTP'),
        ('admin_route_word','oldadminword'),('panel_route_word','oldpanelword'),('health_link_word','oldhealth'),('site_name','backup-name');
      INSERT INTO admin_helpers VALUES (1,'helper1','OLD-HASH','["users_manage","inbox"]',1,1,NULL,'',0,-1),
        (9,'deleted-helper','OLD','["inbox"]',1,1,NULL,'',0,-1);
      INSERT INTO promoter_panels VALUES (1,10,'promoter-old','OLD-PANEL-HASH',0,1,1),
        (9,99,'deleted-panel','OLD',0,1,1);
      INSERT INTO promoter_panel_sessions VALUES ('tok',1,1);
      INSERT INTO sessions VALUES ('tok',10,1);
      INSERT INTO email_verifications VALUES (1,'a@example.com');
      INSERT INTO banned_countries VALUES ('IN');
      INSERT INTO users VALUES (10,0,1,1,'none',500),(11,1,0,0,'required',700);
      INSERT INTO withdrawals VALUES (1,'pending','','',NULL);
    `);
    staged.close();

    B.sanitizeStagedRestore(join(dir, "staged.db"), join(dir, "current.db"));

    const db = new Database(join(dir, "staged.db"), { readonly: true });
    const setting = (k: string) =>
      (db.query("SELECT value FROM settings WHERE key=?").get(k) as { value: string } | null)?.value;
    expect(setting("admin_password")).toBe("NEW");
    expect(setting("admin_username")).toBe("owner");
    expect(setting("admin_totp_secret")).toBe("NEW-TOTP");
    expect(setting("admin_route_word")).toBe("newadminword");
    expect(setting("panel_route_word")).toBe("newpanelword");
    expect(setting("health_link_word")).toBe("newhealth");
    expect(setting("site_name")).toBe("backup-name"); // ghair-security setting backup se
    const helpers = db.query("SELECT username,password_hash,permissions_json,active,totp_secret,totp_enabled FROM admin_helpers ORDER BY id").all() as Record<string, unknown>[];
    expect(helpers).toEqual([
      { username: "helper1", password_hash: "NEW-HASH", permissions_json: '["users_view"]', active: 0, totp_secret: "HELPER-TOTP", totp_enabled: 1 },
      { username: "helper2", password_hash: "HASH2", permissions_json: "[]", active: 1, totp_secret: "", totp_enabled: 0 },
    ]);
    const panels = db.query("SELECT login_id,password_hash,suspended FROM promoter_panels").all();
    expect(panels).toEqual([{ login_id: "promoter-new", password_hash: "NEW-PANEL-HASH", suspended: 1 }]);
    expect((db.query("SELECT COUNT(*) n FROM sessions").get() as { n: number }).n).toBe(0);
    expect((db.query("SELECT COUNT(*) n FROM promoter_panel_sessions").get() as { n: number }).n).toBe(0);
    expect((db.query("SELECT COUNT(*) n FROM email_verifications").get() as { n: number }).n).toBe(0);
    expect(db.query("SELECT user_id FROM chat_blocks").all()).toEqual([{ user_id: 10 }]);
    expect(db.query("SELECT country_code FROM banned_countries").all()).toEqual([{ country_code: "PK" }]);
    expect(db.query("SELECT key FROM abuse_limits").all()).toEqual([{ key: "login:1" }]);
    const users = db.query("SELECT id,blocked,is_chat_manager,face_verified,face_verification_status,balance_cents FROM users ORDER BY id").all();
    expect(users).toEqual([
      { id: 10, blocked: 1, is_chat_manager: 0, face_verified: 0, face_verification_status: "none", balance_cents: 500 },
      { id: 11, blocked: 0, is_chat_manager: 1, face_verified: 1, face_verification_status: "none", balance_cents: 700 },
    ]);
    const w = db.query("SELECT status,payment_reference FROM withdrawals WHERE id=1").get() as Record<string, unknown>;
    expect(w).toEqual({ status: "approved", payment_reference: "REF-NEW" });
    db.close();
  });
});

describe("fix19 #4 bara restore streaming", () => {
  test("bari photo chunk-wise decrypt/extract, chunk had ke andar, apply bhi", async () => {
    const bigName = addPhoto(50, 6 * 1024 * 1024);
    try {
      const upload = join(root, "whole.zip.enc");
      await streamToFile(encryptBackupStream(B.streamBackupZip(dbPath, join(root, "blobs"))), upload);
      expect(statSync(upload).size).toBeGreaterThan(6 * 1024 * 1024);
      const dstDir = join(root, "restore-big");
      mkdirSync(dstDir, { recursive: true });
      const dst = join(dstDir, "app.db");
      const dstDb = new Database(dst);
      dstDb.exec("CREATE TABLE users (id INTEGER PRIMARY KEY)");
      dstDb.close();
      let maxChunk = 0;
      let chunks = 0;
      const staged = await B.stageRestorePartFile(upload, dst, true, {
        onChunk: (n) => { maxChunk = Math.max(maxChunk, n); chunks++; },
      });
      expect(staged.complete).toBe(true);
      expect(staged.photos).toBe(7);
      expect(chunks).toBeGreaterThan(50);
      expect(maxChunk).toBeLessThanOrEqual(128 * 1024);
      const stagedPhoto = join(`${dst}.restore-pending`, "blobs", bigName);
      expect(statSync(stagedPhoto).size).toBe(6 * 1024 * 1024);
      // Apply: staged folder stat/meta se validate hota hai, photos RAM mein nahi.
      const liveBlobs = join(dstDir, "blobs");
      mkdirSync(liveBlobs, { recursive: true });
      B.applyPendingRestore(dst, liveBlobs);
      expect(statSync(join(liveBlobs, bigName)).size).toBe(6 * 1024 * 1024);
      expect(existsSync(`${dst}.restore-pending`)).toBe(false);
    } finally {
      rmSync(join(root, "blobs", bigName), { force: true });
      rmSync(join(root, "blobs", `${bigName}.meta.json`), { force: true });
    }
  });

  test("upload stream file mein, cap par refuse + partial saaf", async () => {
    const dest = join(root, "upload.bin");
    const data = new Uint8Array(300_000).fill(7);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < data.length; at += 50_000)
          controller.enqueue(data.subarray(at, at + 50_000));
        controller.close();
      },
    });
    expect(await B.saveUploadStreamToFile(stream, dest, 1_000_000)).toBe(300_000);
    expect(statSync(dest).size).toBe(300_000);
    const dest2 = join(root, "upload2.bin");
    const stream2 = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(data); controller.close(); },
    });
    expect(await B.saveUploadStreamToFile(stream2, dest2, 1000)).toBeNull();
    expect(existsSync(dest2)).toBe(false);
  });

  test("kharab encrypted file stage nahi hoti", async () => {
    const bad = join(root, "bad.zip.enc");
    writeFileSync(bad, new Uint8Array(1000).fill(3));
    const dst = join(root, "restore-bad", "app.db");
    mkdirSync(join(root, "restore-bad"), { recursive: true });
    await expect(B.stageRestorePartFile(bad, dst, true)).rejects.toThrow();
    expect(existsSync(`${dst}.restore-pending`)).toBe(false);
  });
});
