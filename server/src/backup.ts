// TapOne full backup (owner order 2026-12-16, fix #12): one ZIP with
// the SQLite database AND every uploaded photo blob (avatars, face
// verification, help/proof screenshots), plus a checksum manifest.
// Restore is staged and validated, then applied on the next boot
// BEFORE the database opens — the live DB is never swapped under an
// open handle, a corrupt file can never replace good data, and the
// pre-restore database + photos are kept as a safety copy.

import { Database } from "bun:sqlite";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";

export const RESTORE_PENDING_SUFFIX = ".restore-pending";
const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
const MAX_FILES = 200_000;

export type BackupManifest = {
  format: "tapone-backup";
  version: 1;
  createdAt: string;
  files: { path: string; sha256: string; size: number }[];
};

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

// ------------------------------------------------------------ ZIP (store)

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function makeZip(files: { path: string; bytes: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.path);
    const crc = crc32(file.bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true); // store, no compression
    local.setUint32(14, crc, true);
    local.setUint32(18, file.bytes.length, true);
    local.setUint32(22, file.bytes.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, file.bytes);

    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    dir.setUint16(6, 20, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, file.bytes.length, true);
    dir.setUint32(24, file.bytes.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + file.bytes.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let at = 0;
  for (const chunk of [...chunks, ...central, new Uint8Array(end.buffer)]) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export function readZip(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes.length > MAX_BACKUP_BYTES) throw new Error("Backup file is too large.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Find the End Of Central Directory record (scan the tail).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("This is not a TapOne backup file.");
  const count = view.getUint16(eocd + 10, true);
  if (count > MAX_FILES) throw new Error("Backup has too many files.");
  let at = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const out = new Map<string, Uint8Array>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50)
      throw new Error("Backup file is damaged.");
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const packedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    const path = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    if (
      path.startsWith("/") ||
      path.split("/").includes("..") ||
      path.includes("\\") ||
      out.has(path)
    )
      throw new Error("Backup file is damaged.");
    total += size;
    if (total > MAX_BACKUP_BYTES) throw new Error("Backup file is too large.");
    if (view.getUint32(localAt, true) !== 0x04034b50)
      throw new Error("Backup file is damaged.");
    const localNameLen = view.getUint16(localAt + 26, true);
    const localExtraLen = view.getUint16(localAt + 28, true);
    const dataAt = localAt + 30 + localNameLen + localExtraLen;
    const packed = bytes.subarray(dataAt, dataAt + packedSize);
    let data: Uint8Array;
    if (method === 0) data = new Uint8Array(packed);
    else if (method === 8) data = new Uint8Array(inflateRawSync(packed));
    else throw new Error("Backup file is damaged.");
    if (data.length !== size || crc32(data) !== crc)
      throw new Error("Backup file is damaged.");
    out.set(path, data);
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ------------------------------------------------------------ validation

/** Throws with a plain message unless the set is a sound TapOne backup. */
export function validateBackup(files: Map<string, Uint8Array>): BackupManifest {
  const manifestBytes = files.get("manifest.json");
  const dbBytes = files.get("app.db");
  if (!manifestBytes || !dbBytes)
    throw new Error("This is not a TapOne backup file.");
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as BackupManifest;
  } catch {
    throw new Error("Backup file is damaged.");
  }
  if (manifest.format !== "tapone-backup" || manifest.version !== 1 || !Array.isArray(manifest.files))
    throw new Error("This is not a TapOne backup file.");
  const listed = new Set<string>();
  for (const entry of manifest.files) {
    const okPath =
      entry.path === "app.db" ||
      /^blobs\/[0-9a-f]{64}(\.meta\.json)?$/.test(entry.path);
    if (!okPath || listed.has(entry.path))
      throw new Error("Backup file is damaged.");
    listed.add(entry.path);
    const bytes = files.get(entry.path);
    if (!bytes || bytes.length !== entry.size || sha256(bytes) !== entry.sha256)
      throw new Error("Backup file is damaged (checksum mismatch).");
  }
  if (!listed.has("app.db")) throw new Error("Backup file is damaged.");
  for (const path of files.keys()) {
    if (path !== "manifest.json" && path !== "README.txt" && !listed.has(path))
      throw new Error("Backup file is damaged.");
  }
  // Every blob needs its meta (key + content type) and vice versa, and
  // the meta key must hash to the blob filename — same rule the live
  // blob store uses, so a restored photo is always findable.
  for (const path of listed) {
    if (!path.startsWith("blobs/")) continue;
    if (path.endsWith(".meta.json")) {
      if (!listed.has(path.slice(0, -".meta.json".length)))
        throw new Error("Backup file is damaged.");
    } else {
      const metaBytes = files.get(`${path}.meta.json`);
      if (!metaBytes) throw new Error("Backup file is damaged.");
      let key: unknown;
      try {
        key = (JSON.parse(new TextDecoder().decode(metaBytes)) as { key?: unknown }).key;
      } catch {
        throw new Error("Backup file is damaged.");
      }
      if (typeof key !== "string" || sha256(new TextEncoder().encode(key)) !== path.slice(6))
        throw new Error("Backup file is damaged.");
    }
  }
  return manifest;
}

/** SQLite integrity + the tables TapOne cannot run without. */
export function checkDatabaseFile(path: string): void {
  const header = readFileSync(path).subarray(0, 16).toString("latin1");
  if (!header.startsWith("SQLite format 3"))
    throw new Error("Backup database is damaged.");
  const db = new Database(path, { readonly: true });
  try {
    const integrity = db.query("PRAGMA integrity_check").get() as {
      integrity_check: string;
    } | null;
    if (integrity?.integrity_check !== "ok")
      throw new Error("Backup database is damaged.");
    const tables = new Set(
      db
        .query("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => (r as { name: string }).name),
    );
    for (const required of ["users", "settings", "sessions"])
      if (!tables.has(required)) throw new Error("Backup database is damaged.");
  } finally {
    db.close();
  }
}

// ------------------------------------------------------------ build

export function buildBackupZip(dbCopyPath: string, blobsDir: string): Uint8Array {
  const entries: { path: string; bytes: Uint8Array }[] = [
    { path: "app.db", bytes: new Uint8Array(readFileSync(dbCopyPath)) },
  ];
  if (existsSync(blobsDir)) {
    for (const name of readdirSync(blobsDir).sort()) {
      if (!/^[0-9a-f]{64}(\.meta\.json)?$/.test(name)) continue;
      entries.push({
        path: `blobs/${name}`,
        bytes: new Uint8Array(readFileSync(join(blobsDir, name))),
      });
    }
  }
  const manifest: BackupManifest = {
    format: "tapone-backup",
    version: 1,
    createdAt: new Date().toISOString(),
    files: entries.map((e) => ({
      path: e.path,
      sha256: sha256(e.bytes),
      size: e.bytes.length,
    })),
  };
  const readme = [
    "TapOne full backup — database (app.db) + every uploaded photo (blobs/).",
    "Keep this file somewhere safe and private: it contains every user,",
    "balance, password hash and photo.",
    "",
    "To restore: Admin -> Overview -> Database backup -> choose this file",
    "-> Restore backup, then restart/redeploy the site once. The restore",
    "is checked first; a damaged file changes nothing, and the data from",
    "before the restore is kept on the server as a safety copy.",
    "",
  ].join("\n");
  return makeZip([
    ...entries,
    { path: "manifest.json", bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
    { path: "README.txt", bytes: new TextEncoder().encode(readme) },
  ]);
}

// ------------------------------------------------------------ restore

/** Validate an uploaded backup and stage it for the next boot. */
export function stageRestore(zipBytes: Uint8Array, dbPath: string): { photos: number } {
  const files = readZip(zipBytes);
  const manifest = validateBackup(files);
  const parent = dirname(dbPath);
  const staging = join(parent, `.tapone-restore-${randomBytes(6).toString("hex")}`);
  mkdirSync(join(staging, "blobs"), { recursive: true });
  try {
    for (const entry of manifest.files) {
      const target = join(staging, entry.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, files.get(entry.path)!);
    }
    checkDatabaseFile(join(staging, "app.db"));
    const pending = `${dbPath}${RESTORE_PENDING_SUFFIX}`;
    rmSync(pending, { recursive: true, force: true });
    renameSync(staging, pending);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  return {
    photos: manifest.files.filter(
      (f) => f.path.startsWith("blobs/") && !f.path.endsWith(".meta.json"),
    ).length,
  };
}

/**
 * Boot-time restore, called BEFORE the database opens. A staged
 * backup is re-validated from disk; if anything is wrong it is moved
 * aside and the current data keeps running untouched. On success the
 * old database + photos are kept in a pre-restore safety folder.
 */
export function applyPendingRestore(dbPath: string, blobsDir: string): void {
  const pending = `${dbPath}${RESTORE_PENDING_SUFFIX}`;
  if (!existsSync(pending)) return;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  try {
    const files = new Map<string, Uint8Array>();
    const walk = (dir: string, prefix: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (name === "blobs" && prefix === "") walk(full, "blobs/");
        else files.set(`${prefix}${name}`, new Uint8Array(readFileSync(full)));
      }
    };
    walk(pending, "");
    // manifest.json is not staged; rebuild the check from the files:
    // every blob pair + key hash, then the database itself.
    const dbBytes = files.get("app.db");
    if (!dbBytes) throw new Error("no database");
    for (const [path, bytes] of files) {
      if (path === "app.db") continue;
      if (!/^blobs\/[0-9a-f]{64}(\.meta\.json)?$/.test(path))
        throw new Error("unexpected file");
      if (!path.endsWith(".meta.json")) {
        const meta = files.get(`${path}.meta.json`);
        if (!meta) throw new Error("missing meta");
        const key = (JSON.parse(new TextDecoder().decode(meta)) as { key?: unknown }).key;
        if (typeof key !== "string" || sha256(new TextEncoder().encode(key)) !== path.slice(6))
          throw new Error("bad blob key");
        void bytes;
      }
    }
    checkDatabaseFile(join(pending, "app.db"));

    const safety = `${dbPath}.pre-restore-${stamp}`;
    mkdirSync(safety, { recursive: true });
    let movedDb = false;
    let movedBlobs = false;
    try {
      if (existsSync(dbPath)) { renameSync(dbPath, join(safety, "app.db")); movedDb = true; }
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(`${dbPath}${suffix}`))
          renameSync(`${dbPath}${suffix}`, join(safety, `app.db${suffix}`));
      }
      if (existsSync(blobsDir)) { renameSync(blobsDir, join(safety, "blobs")); movedBlobs = true; }
      renameSync(join(pending, "app.db"), dbPath);
      if (existsSync(join(pending, "blobs"))) renameSync(join(pending, "blobs"), blobsDir);
      else mkdirSync(blobsDir, { recursive: true });
    } catch (err) {
      // Roll back to the pre-restore data, whatever stage failed.
      rmSync(dbPath, { force: true });
      rmSync(blobsDir, { recursive: true, force: true });
      if (movedDb) renameSync(join(safety, "app.db"), dbPath);
      for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(join(safety, `app.db${suffix}`)))
          renameSync(join(safety, `app.db${suffix}`), `${dbPath}${suffix}`);
      }
      if (movedBlobs) renameSync(join(safety, "blobs"), blobsDir);
      throw err;
    }
    rmSync(pending, { recursive: true, force: true });
    console.log(`[tapone] backup restored — pre-restore safety copy: ${safety}`);
  } catch (err) {
    const rejected = `${dbPath}.restore-rejected-${stamp}`;
    try { renameSync(pending, rejected); } catch { /* keep pending for inspection */ }
    console.error(
      `[tapone] staged restore was NOT applied (${err instanceof Error ? err.message : err}); current data untouched, staged files kept at ${rejected}`,
    );
  }
}
