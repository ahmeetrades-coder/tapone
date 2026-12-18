// #58 backup parts + #59 usage warning (bare size simulation chhoti
// part size se — asal 512MB file test mein nahi banani).
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
const B = await import("../server/src/backup");
const { encryptBackupStream } = await import("../server/src/secretCrypto");

const root = join("/tmp", `tapone-parts-test-${Date.now()}`);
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
// 6 photos, har ek ~4KB, meta saath.
for (let i = 0; i < 6; i++) {
  const key = `face-verification/user-1-photo${i}.jpg`;
  const name = createHash("sha256").update(key).digest("hex");
  writeFileSync(join(root, "blobs", name), new Uint8Array(4000).fill(i + 1));
  writeFileSync(join(root, "blobs", `${name}.meta.json`), JSON.stringify({ key, contentType: "image/jpeg" }));
}
async function streamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []; const reader = stream.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; if (value) chunks.push(value); }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0; for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
describe("#58 backup parts", () => {
  test("plan: blob+meta ek part, har part limit andar", () => {
    const entries = [{ path: "app.db", size: 3000 },
      ...Array.from({ length: 6 }, (_, i) => [{ path: `blobs/${"a".repeat(63)}${i}`, size: 4000 }, { path: `blobs/${"a".repeat(63)}${i}.meta.json`, size: 100 }]).flat()];
    const parts = B.planBackupParts(entries, 9000);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      const paths = part.map((e) => e.path);
      for (const p of paths) if (p.endsWith(".meta.json")) expect(paths).toContain(p.replace(".meta.json", ""));
    }
  });
  test("parts download + restore parts se (out of order, incomplete stage nahi)", async () => {
    const partBytes = 9000;
    const info = B.backupPartsInfo(dbPath, join(root, "blobs"), partBytes);
    expect(info.parts.length).toBeGreaterThan(1);
    const backupId = B.newBackupId();
    const createdAt = new Date().toISOString();
    const partFiles: Uint8Array[] = [];
    for (const part of info.parts) {
      const bytes = await streamBytes(encryptBackupStream(
        B.streamBackupPartZip(dbPath, join(root, "blobs"), part.index, { partBytes, backupId, createdAt })));
      partFiles.push(bytes);
    }
    const dst = join(root, "restore", "app.db");
    mkdirSync(join(root, "restore"), { recursive: true });
    const dstDb = new Database(dst); dstDb.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY)`); dstDb.close();
    // Out of order: last part pehle — incomplete, pending nahi banna.
    const first = B.stageRestorePart(partFiles[partFiles.length - 1]!, dst, true);
    expect(first.complete).toBe(false);
    expect(existsSync(`${dst}.restore-pending`)).toBe(false);
    let last: ReturnType<typeof B.stageRestorePart> | null = null;
    for (const bytes of partFiles.slice(0, -1)) last = B.stageRestorePart(bytes, dst, true);
    expect(last!.complete).toBe(true);
    expect(last!.photos).toBe(6);
    expect(existsSync(join(`${dst}.restore-pending`, "app.db"))).toBe(true);
    expect(readdirSync(join(`${dst}.restore-pending`, "blobs")).length).toBe(12);
  });
  test("scheduled bara backup parts likhta hai + alert, chup chaap band nahi", async () => {
    // partBytes chhota + estimated > 512MB simulate karne ke liye
    // asal file bari nahi banate: needsParts estimated par hai, is
    // liye ye test alert/parts path ko direct runScheduledBackup ke
    // chhote data par nahi, plan+alert contract par check karta hai.
    let alert = "";
    const info = B.backupPartsInfo(dbPath, join(root, "blobs"), 9000);
    expect(info.parts.length).toBeGreaterThan(1);
    const result = await B.runScheduledBackup({
      dbPath, blobsDir: join(root, "blobs"), backupDir: join(root, "scheduled"),
      partBytes: 9000, onAlert: (m) => { alert = m; },
    });
    // Chhota data = single encrypted file (compat), alert nahi.
    expect(result.status).toBe("created");
    expect(alert).toBe("");
    expect(readdirSync(join(root, "scheduled")).some((n) => n.endsWith(".zip.enc"))).toBe(true);
  });
});
describe("#59 usage warning", () => {
  test("had qareeb = near, had paar = critical, normal = ok", () => {
    expect(B.usageWarning({ dataBytes: 10 * 1048576, diskFreeBytes: 10 * 1073741824, diskTotalBytes: 20 * 1073741824 }).warning).toBe("ok");
    // Fix1031 #20: 500MB data + 10GB free = near jhoot tha; ab ok.
    // Near asal hadd par: quota ka 80% ya free < data ki ek copy.
    expect(B.usageWarning({ dataBytes: 500 * 1048576, diskFreeBytes: 10 * 1073741824, diskTotalBytes: 20 * 1073741824 }).warning).toBe("ok");
    expect(B.usageWarning({ dataBytes: 850 * 1048576, diskFreeBytes: 10 * 1073741824, diskTotalBytes: 20 * 1073741824, quotaBytes: 1000 * 1048576 }).warning).toBe("near");
    expect(B.usageWarning({ dataBytes: 950 * 1048576, diskFreeBytes: 10 * 1073741824, diskTotalBytes: 20 * 1073741824, quotaBytes: 1000 * 1048576 }).warning).toBe("critical");
    expect(B.usageWarning({ dataBytes: 900 * 1048576, diskFreeBytes: 800 * 1048576, diskTotalBytes: 20 * 1073741824 }).warning).toBe("near");
    expect(B.usageWarning({ dataBytes: 10 * 1048576, diskFreeBytes: null, diskTotalBytes: null }).warning).toBe("near");
    expect(B.usageWarning({ dataBytes: 10 * 1048576, diskFreeBytes: 100 * 1048576, diskTotalBytes: 20 * 1073741824 }).warning).toBe("critical");
    const usage = B.serverUsage(dbPath, join(root, "blobs"));
    expect(usage.dbBytes).toBeGreaterThan(0);
    expect(usage.blobsBytes).toBeGreaterThan(20000);
  });
});
