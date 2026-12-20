// TapOne full backup (owner order 2026-12-16, fix #12): one ZIP with
// the SQLite database AND every uploaded photo blob (avatars, face
// verification, help/proof screenshots), plus a checksum manifest.
// Restore is staged and validated, then applied on the next boot
// BEFORE the database opens — the live DB is never swapped under an
// open handle, a corrupt file can never replace good data, and the
// pre-restore database + photos are kept as a safety copy.

import { Database } from "bun:sqlite";
import { createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createInflateRaw, inflateRawSync } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import * as schema from "./schema";
import {
  decryptBackupBytes,
  encryptBackupStream,
  isEncryptedBackup,
  secretEncryptionConfigured,
} from "./secretCrypto";

export const RESTORE_PENDING_SUFFIX = ".restore-pending";
// Retest #68 restore ceilings: every dimension is finite — total
// expanded bytes, file count, each file kind, path/central sizes —
// so a crafted backup cannot exhaust memory/disk before validation
// finishes. 512 MB is also the upload ceiling in server.ts.
export const MAX_BACKUP_BYTES = 512 * 1024 * 1024;
// #58 parts: total site data may exceed 512MB — backup splits into
// encrypted parts (photos alag parts mein), har part restore-limit ke
// andar, total ceiling phir bhi finite (zip-bomb/disk guard).
export const BACKUP_PART_BYTES = 128 * 1024 * 1024;
export const MAX_BACKUP_TOTAL_BYTES = 8 * 1024 * 1024 * 1024;
// #108: DB chunks + photos mil kar 64 se zyada parts ban sakte
// hain jabke total abhi 8GB ceiling ke andar ho — asal hadd total
// bytes hai, parts ki ginti sirf sanity cap hai.
export const MAX_BACKUP_PARTS = 256;
export const MAX_BACKUP_FILES = 200_000;
const MAX_FILES = MAX_BACKUP_FILES;
const MAX_BLOB_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const MAX_README_BYTES = 64 * 1024;
const MAX_PATH_BYTES = 128;
// Fix 49 (2026-12-20): roz ek ki jagah har 6 ghantay — server
// kharab ho to zyada se zyada 6 ghantay ka data risk, 1 din nahi.
export const SCHEDULED_BACKUP_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const SCHEDULED_BACKUP_KEEP = 28; // 6h x 28 = 7 din ki copies
const SCHEDULED_BACKUP_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const SAFETY_KEEP = 3;
const REJECTED_KEEP = 2;
const SAFETY_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
// Audit fix #11: a staged restore expires. Without this, a backup
// staged today could silently overwrite much newer data at some
// unrelated restart weeks later. 24 hours is far more than the
// restart/redeploy the Admin is told to do right away.
export const RESTORE_EXPIRY_MS = 24 * 60 * 60 * 1000;
const STAGED_AT_FILE = "restore-staged.json";

export type BackupManifest = {
  format: "tapone-backup";
  version: 1;
  createdAt: string;
  files: { path: string; sha256: string; size: number }[];
  part?: { backupId: string; index: number; total: number };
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

function crc32Update(crc: number, bytes: Uint8Array): number {
  for (let i = 0; i < bytes.length; i++)
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return crc;
}

function crc32(bytes: Uint8Array): number {
  return (crc32Update(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}

function zip64Extra(values: number[]): Uint8Array {
  const extra = new DataView(new ArrayBuffer(4 + values.length * 8));
  extra.setUint16(0, 0x0001, true);
  extra.setUint16(2, values.length * 8, true);
  values.forEach((v, i) => extra.setBigUint64(4 + i * 8, BigInt(v), true));
  return new Uint8Array(extra.buffer);
}

// Streaming ZIP writer (#22): the backup download used to hold the
// whole database + every photo + the finished ZIP in memory at
// once (twice over). Entries here are files on disk (or small
// in-memory texts); each file is read in 64 KB chunks — once to
// hash/CRC/size it for the manifest + local header, once to write
// it — so memory stays bounded however big the site grows.
type ZipEntry =
  | { path: string; filePath: string; start?: number; length?: number }
  | { path: string; bytes: Uint8Array };

const ZIP_CHUNK = 64 * 1024;

function* fileChunks(
  filePath: string,
  start = 0,
  length = Number.POSITIVE_INFINITY,
): Generator<Uint8Array> {
  const fd = openSync(filePath, "r");
  try {
    let at = start;
    let left = length;
    while (left > 0) {
      const want = Math.min(ZIP_CHUNK, left);
      const buf = new Uint8Array(want);
      const read = readSync(fd, buf, 0, want, at);
      if (read === 0) break;
      at += read;
      left -= read;
      yield read === want ? buf : buf.subarray(0, read);
    }
  } finally {
    closeSync(fd);
  }
}

function entryMeta(entry: ZipEntry): { size: number; crc: number; sha256: string } {
  const hash = createHash("sha256");
  let crc = 0xffffffff;
  let size = 0;
  const chunks = "bytes" in entry ? [entry.bytes] : fileChunks(entry.filePath, entry.start ?? 0, entry.length ?? Number.POSITIVE_INFINITY);
  for (const chunk of chunks) {
    hash.update(chunk);
    crc = crc32Update(crc, chunk);
    size += chunk.length;
  }
  return { size, crc: (crc ^ 0xffffffff) >>> 0, sha256: hash.digest("hex") };
}

function* zipChunks(
  entries: ZipEntry[],
  metas: { size: number; crc: number }[],
): Generator<Uint8Array> {
  const encoder = new TextEncoder();
  const central: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const meta = metas[i]!;
    const name = encoder.encode(entry.path);
    const size64 = meta.size >= 0xffffffff;
    const offset64 = offset >= 0xffffffff;
    const version = size64 || offset64 ? 45 : 20;
    const localExtra = size64 ? zip64Extra([meta.size, meta.size]) : new Uint8Array(0);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, version, true);
    local.setUint16(8, 0, true);
    local.setUint32(14, meta.crc, true);
    local.setUint32(18, size64 ? 0xffffffff : meta.size, true);
    local.setUint32(22, size64 ? 0xffffffff : meta.size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, localExtra.length, true);
    yield new Uint8Array(local.buffer);
    yield name;
    if (localExtra.length) yield localExtra;
    if ("bytes" in entry) yield entry.bytes;
    else yield* fileChunks(entry.filePath, entry.start ?? 0, entry.length ?? Number.POSITIVE_INFINITY);

    const centralValues: number[] = [];
    if (size64) centralValues.push(meta.size, meta.size);
    if (offset64) centralValues.push(offset);
    const centralExtra = centralValues.length ? zip64Extra(centralValues) : new Uint8Array(0);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, version, true);
    dir.setUint16(6, version, true);
    dir.setUint32(16, meta.crc, true);
    dir.setUint32(20, size64 ? 0xffffffff : meta.size, true);
    dir.setUint32(24, size64 ? 0xffffffff : meta.size, true);
    dir.setUint16(28, name.length, true);
    dir.setUint16(30, centralExtra.length, true);
    dir.setUint32(42, offset64 ? 0xffffffff : offset, true);
    central.push(new Uint8Array(dir.buffer), name, centralExtra);
    offset += 30 + name.length + localExtra.length + meta.size;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  for (const c of central) yield c;
  if (entries.length >= 0xffff || centralSize >= 0xffffffff || offset >= 0xffffffff) {
    const zip64End = new DataView(new ArrayBuffer(56));
    zip64End.setUint32(0, 0x06064b50, true);
    zip64End.setBigUint64(4, 44n, true);
    zip64End.setUint16(12, 45, true);
    zip64End.setUint16(14, 45, true);
    zip64End.setBigUint64(24, BigInt(entries.length), true);
    zip64End.setBigUint64(32, BigInt(entries.length), true);
    zip64End.setBigUint64(40, BigInt(centralSize), true);
    zip64End.setBigUint64(48, BigInt(offset), true);
    yield new Uint8Array(zip64End.buffer);
    const locator = new DataView(new ArrayBuffer(20));
    locator.setUint32(0, 0x07064b50, true);
    locator.setBigUint64(8, BigInt(offset + centralSize), true);
    locator.setUint32(16, 1, true);
    yield new Uint8Array(locator.buffer);
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Math.min(entries.length, 0xffff), true);
  end.setUint16(10, Math.min(entries.length, 0xffff), true);
  end.setUint32(12, Math.min(centralSize, 0xffffffff), true);
  end.setUint32(16, Math.min(offset, 0xffffffff), true);
  yield new Uint8Array(end.buffer);
}

export function readZip(bytes: Uint8Array, maxBytes = MAX_BACKUP_BYTES): Map<string, Uint8Array> {
  if (bytes.length > maxBytes) throw new Error("Backup file is too large.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const damaged = () => new Error("Backup file is damaged.");
  const need = (at: number, len: number) => {
    if (!Number.isSafeInteger(at) || at < 0 || at + len > bytes.length) throw damaged();
  };
  // Find the End Of Central Directory record (scan the tail).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("This is not a TapOne backup file.");
  // #68: no trailing junk after the end record (+ its comment).
  const eocdCommentLen = view.getUint16(eocd + 20, true);
  if (eocd + 22 + eocdCommentLen !== bytes.length) throw damaged();
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0)
    throw damaged(); // multi-disk backups are not TapOne backups
  let count = view.getUint16(eocd + 10, true);
  let centralSize = view.getUint32(eocd + 12, true);
  let at = view.getUint32(eocd + 16, true);
  if (count === 0xffff || centralSize === 0xffffffff || at === 0xffffffff) {
    // ZIP64 end records sit right before the plain EOCD.
    const locator = eocd - 20;
    need(locator, 20);
    if (view.getUint32(locator, true) !== 0x07064b50) throw damaged();
    const zip64At = Number(view.getBigUint64(locator + 8, true));
    need(zip64At, 56);
    if (view.getUint32(zip64At, true) !== 0x06064b50) throw damaged();
    count = Number(view.getBigUint64(zip64At + 32, true));
    centralSize = Number(view.getBigUint64(zip64At + 40, true));
    at = Number(view.getBigUint64(zip64At + 48, true));
  }
  if (!Number.isSafeInteger(count) || count > MAX_FILES)
    throw new Error("Backup has too many files.");
  if (
    !Number.isSafeInteger(centralSize) ||
    centralSize > count * (46 + MAX_PATH_BYTES + 64) ||
    !Number.isSafeInteger(at) ||
    at + centralSize > eocd
  )
    throw damaged();
  const centralStart = at;
  need(at, centralSize);
  const decoder = new TextDecoder();
  const out = new Map<string, Uint8Array>();
  const ranges: [number, number][] = [];
  let total = 0;
  let totalPacked = 0;
  for (let n = 0; n < count; n++) {
    need(at, 46);
    if (view.getUint32(at, true) !== 0x02014b50) throw damaged();
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    let packedSize = view.getUint32(at + 20, true);
    let size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    let localAt = view.getUint32(at + 42, true);
    if (
      flags & 0x0009 || // encrypted entry / data descriptor
      nameLen === 0 ||
      nameLen > MAX_PATH_BYTES ||
      extraLen > 64 ||
      commentLen > 256 ||
      view.getUint16(at + 34, true) !== 0 // disk number start
    )
      throw damaged();
    need(at + 46, nameLen + extraLen + commentLen);
    const path = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    if (size === 0xffffffff || packedSize === 0xffffffff || localAt === 0xffffffff) {
      // ZIP64 extra field carries the real values, in this order:
      // uncompressed size, compressed size, local header offset —
      // each present only when its plain field is saturated.
      let extraAt = at + 46 + nameLen;
      const extraEnd = extraAt + extraLen;
      let values: number[] | null = null;
      while (extraAt + 4 <= extraEnd) {
        const id = view.getUint16(extraAt, true);
        const len = view.getUint16(extraAt + 2, true);
        need(extraAt + 4, len);
        if (id === 0x0001) {
          values = [];
          for (let i = 0; i + 8 <= len; i += 8)
            values.push(Number(view.getBigUint64(extraAt + 4 + i, true)));
        }
        extraAt += 4 + len;
      }
      if (!values) throw damaged();
      if (size === 0xffffffff) size = values.shift() ?? NaN;
      if (packedSize === 0xffffffff) packedSize = values.shift() ?? NaN;
      if (localAt === 0xffffffff) localAt = values.shift() ?? NaN;
      if (![size, packedSize, localAt].every(Number.isSafeInteger)) throw damaged();
    }
    if (
      path.startsWith("/") ||
      path.split("/").includes("..") ||
      path.includes("\\") ||
      out.has(path)
    )
      throw damaged();
    // Per-kind ceilings (#68): one photo/meta/manifest can never
    // claim the whole 512 MB budget.
    const perFileCap =
      path === "manifest.json"
        ? MAX_MANIFEST_BYTES
        : path === "README.txt"
          ? MAX_README_BYTES
          : path.endsWith(".meta.json")
            ? 4096
            : path.startsWith("blobs/")
              ? MAX_BLOB_BYTES
              : MAX_BACKUP_BYTES;
    if (size > perFileCap || packedSize > perFileCap)
      throw new Error("Backup file is too large.");
    total += size;
    totalPacked += packedSize;
    if (total > maxBytes || totalPacked > maxBytes)
      throw new Error("Backup file is too large.");
    need(localAt, 30);
    if (view.getUint32(localAt, true) !== 0x04034b50) throw damaged();
    const localNameLen = view.getUint16(localAt + 26, true);
    const localExtraLen = view.getUint16(localAt + 28, true);
    if (localExtraLen > 64) throw damaged();
    const dataAt = localAt + 30 + localNameLen + localExtraLen;
    need(dataAt, packedSize);
    // Local header must describe the same entry as the central
    // directory, and entries must not overlap each other or the
    // central directory (#68).
    const localPath = decoder.decode(
      bytes.subarray(localAt + 30, localAt + 30 + localNameLen),
    );
    if (
      localPath !== path ||
      view.getUint16(localAt + 6, true) !== flags ||
      view.getUint16(localAt + 8, true) !== method ||
      view.getUint32(localAt + 14, true) !== crc ||
      dataAt + packedSize > centralStart
    )
      throw damaged();
    ranges.push([localAt, dataAt + packedSize]);
    const packed = bytes.subarray(dataAt, dataAt + packedSize);
    let data: Uint8Array;
    if (method === 0) {
      if (packedSize !== size) throw damaged();
      data = new Uint8Array(packed);
    } else if (method === 8) {
      // Zip-bomb guard (audit fix #11): inflation is capped at the
      // declared size, so a small file cannot expand without bound
      // in memory before the size check below ever runs.
      try {
        data = new Uint8Array(
          inflateRawSync(packed, { maxOutputLength: Math.max(size, 1) }),
        );
      } catch {
        throw damaged();
      }
    } else throw damaged();
    if (data.length !== size || crc32(data) !== crc) throw damaged();
    out.set(path, data);
    at += 46 + nameLen + extraLen + commentLen;
  }
  if (at !== centralStart + centralSize) throw damaged();
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++)
    if (ranges[i]![0] < ranges[i - 1]![1]) throw damaged();
  return out;
}

// ------------------------------------------------------------ validation

/**
 * One blob meta, checked the way the live store writes it (audit
 * fix #11): the key must hash to the filename, the content type
 * must be an image type TapOne actually stores, and `public` may
 * be true ONLY for profile pictures (avatars/). Face, help and
 * proof photos are private — a tampered backup must not be able
 * to restore them as public.
 */
export function validateBlobMeta(metaBytes: Uint8Array, blobPath: string): void {
  if (metaBytes.length > 4096) throw new Error("Backup file is damaged.");
  let meta: { key?: unknown; contentType?: unknown; public?: unknown };
  try {
    meta = JSON.parse(new TextDecoder().decode(metaBytes)) as typeof meta;
  } catch {
    throw new Error("Backup file is damaged.");
  }
  if (
    typeof meta.key !== "string" ||
    sha256(new TextEncoder().encode(meta.key)) !== blobPath.slice(6)
  )
    throw new Error("Backup file is damaged.");
  if (
    meta.contentType !== "image/png" &&
    meta.contentType !== "image/jpeg" &&
    meta.contentType !== "image/webp"
  )
    throw new Error("Backup file is damaged.");
  if (meta.public !== undefined && typeof meta.public !== "boolean")
    throw new Error("Backup file is damaged.");
  if (meta.public === true && !meta.key.startsWith("avatars/"))
    throw new Error("Backup file is damaged.");
}

/** Throws with a plain message unless the set is a sound TapOne backup. */
export function validateBackup(files: Map<string, Uint8Array>, opts?: { allowPartial?: boolean; maxTotalBytes?: number }): BackupManifest {
  const manifestBytes = files.get("manifest.json");
  const dbBytes = files.get("app.db");
  if (!manifestBytes || (!dbBytes && !files.has("app.db.chunk000") && !opts?.allowPartial))
    throw new Error("This is not a TapOne backup file.");
  let manifest: BackupManifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as BackupManifest;
  } catch {
    throw new Error("Backup file is damaged.");
  }
  if (
    manifest.format !== "tapone-backup" ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0 ||
    manifest.files.length > MAX_FILES ||
    typeof manifest.createdAt !== "string" ||
    !Number.isFinite(Date.parse(manifest.createdAt))
  )
    throw new Error("This is not a TapOne backup file.");
  const listed = new Set<string>();
  let manifestTotal = 0;
  for (const entry of manifest.files) {
    if (
      !entry ||
      typeof entry.path !== "string" ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.sha256) ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 0
    )
      throw new Error("Backup file is damaged.");
    manifestTotal += entry.size;
    if (manifestTotal > (opts?.maxTotalBytes ?? MAX_BACKUP_BYTES))
      throw new Error("Backup file is too large.");
    const okPath =
      entry.path === "app.db" ||
      /^app\.db\.chunk\d{3}$/.test(entry.path) ||
      /^blobs\/[0-9a-f]{64}(\.meta\.json)?$/.test(entry.path);
    if (!okPath || listed.has(entry.path))
      throw new Error("Backup file is damaged.");
    listed.add(entry.path);
    const bytes = files.get(entry.path);
    if (!bytes || bytes.length !== entry.size || sha256(bytes) !== entry.sha256)
      throw new Error("Backup file is damaged (checksum mismatch).");
  }
  if (!listed.has("app.db") && !listed.has("app.db.chunk000") && !opts?.allowPartial) throw new Error("Backup file is damaged.");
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
      validateBlobMeta(metaBytes, path);
    }
  }
  return manifest;
}

const REQUIRED_TABLES = [
  "users", "sessions", "email_verifications", "content_items",
  "transactions", "click_ad_clicks", "withdrawals", "messages",
  "support_messages", "chat_messages", "chat_blocks", "announcements",
  "announcement_reads", "postbacks", "redeem_codes",
  "redeem_redemptions", "proof_submissions", "face_verifications",
  "proof_notification_sends", "settings", "banned_countries",
  "withdraw_methods", "checkins", "admin_notifications",
  "partner_callbacks", "daily_contest_settlements",
  "affiliate_contest_settlements", "backfill_runs",
  "contest_prize_backfill", "affiliate_withdrawal_commissions",
  "admin_adjustments", "promoter_panels", "promoter_panel_sessions",
  "admin_audit_log",
];

// Fresh audit #34: restore validation used to stop at table names,
// so a crafted database with the right tables but wrong columns,
// a view standing in for a table, a money-moving trigger, a
// generated balance column or text stored in a cents column would
// restore "successfully" and break (or worse) at runtime. The
// check below validates the schema semantics against the real
// Drizzle schema: exact columns/types/primary keys, stored value
// types, no views, no foreign keys, no CHECK/collation tricks,
// no unknown tables/columns/unique indexes, and triggers/virtual
// tables only in their one canonical FTS form (migration 0061).
// A column/table a not-yet-applied migration will add/create is
// allowed missing, so a genuine older backup still restores and
// the boot migrations finish the job; if the bookkeeping says
// that migration already ran, missing means damaged.
const LEGACY_TABLES = new Set([
  "contest_joins", "contest_payouts", "contest_awards",
  "entries", "watch_ad_views",
  "__standalone_migrations", "__drizzle_migrations", "__migration_once",
  "sqlite_sequence",
  // FTS5 shadow tables for the two canonical virtual tables.
  "users_fts_data", "users_fts_idx", "users_fts_content",
  "users_fts_docsize", "users_fts_config",
  "withdrawals_fts_data", "withdrawals_fts_idx", "withdrawals_fts_content",
  "withdrawals_fts_docsize", "withdrawals_fts_config",
  "admin_audit_log_fts_data", "admin_audit_log_fts_idx",
  "admin_audit_log_fts_content", "admin_audit_log_fts_docsize",
  "admin_audit_log_fts_config",
]);
// Columns later migrations dropped; an older backup may carry them.
const LEGACY_COLUMNS = new Set(["users.twofa_enabled", "users.watch_ads_paid_cents"]);

function normalizeSql(sql: string): string {
  return sql
    .toLowerCase()
    .replace(/[`"[\]]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([(),=;])\s*/g, "$1")
    .replace(/;$/, "")
    .trim();
}

const CANONICAL_FTS_TABLES: Record<string, string> = {
  users_fts:
    "CREATE VIRTUAL TABLE users_fts USING fts5(name,email,user_code,offer_token,country_name,country_code,content='users',content_rowid='id',tokenize='trigram')",
  withdrawals_fts:
    "CREATE VIRTUAL TABLE withdrawals_fts USING fts5(method,details_json,status,content='withdrawals',content_rowid='id',tokenize='trigram')",
  admin_audit_log_fts:
    "CREATE VIRTUAL TABLE admin_audit_log_fts USING fts5(action,summary,detail_json,admin_username,ip,content='admin_audit_log',content_rowid='id',tokenize='trigram')",
};
const CANONICAL_TRIGGERS: Record<string, { table: string; sql: string }> = {
  users_fts_ai: { table: "users", sql: "CREATE TRIGGER users_fts_ai AFTER INSERT ON users BEGIN INSERT INTO users_fts(rowid,name,email,user_code,offer_token,country_name,country_code) VALUES(new.id,new.name,new.email,new.user_code,coalesce(new.offer_token,''),coalesce(new.country_name,''),coalesce(new.country_code,''));END" },
  users_fts_ad: { table: "users", sql: "CREATE TRIGGER users_fts_ad AFTER DELETE ON users BEGIN INSERT INTO users_fts(users_fts,rowid,name,email,user_code,offer_token,country_name,country_code) VALUES('delete',old.id,old.name,old.email,old.user_code,coalesce(old.offer_token,''),coalesce(old.country_name,''),coalesce(old.country_code,''));END" },
  users_fts_au: { table: "users", sql: "CREATE TRIGGER users_fts_au AFTER UPDATE OF name,email,user_code,offer_token,country_name,country_code ON users BEGIN INSERT INTO users_fts(users_fts,rowid,name,email,user_code,offer_token,country_name,country_code) VALUES('delete',old.id,old.name,old.email,old.user_code,coalesce(old.offer_token,''),coalesce(old.country_name,''),coalesce(old.country_code,''));INSERT INTO users_fts(rowid,name,email,user_code,offer_token,country_name,country_code) VALUES(new.id,new.name,new.email,new.user_code,coalesce(new.offer_token,''),coalesce(new.country_name,''),coalesce(new.country_code,''));END" },
  withdrawals_fts_ai: { table: "withdrawals", sql: "CREATE TRIGGER withdrawals_fts_ai AFTER INSERT ON withdrawals BEGIN INSERT INTO withdrawals_fts(rowid,method,details_json,status) VALUES(new.id,new.method,new.details_json,new.status);END" },
  withdrawals_fts_ad: { table: "withdrawals", sql: "CREATE TRIGGER withdrawals_fts_ad AFTER DELETE ON withdrawals BEGIN INSERT INTO withdrawals_fts(withdrawals_fts,rowid,method,details_json,status) VALUES('delete',old.id,old.method,old.details_json,old.status);END" },
  withdrawals_fts_au: { table: "withdrawals", sql: "CREATE TRIGGER withdrawals_fts_au AFTER UPDATE OF method,details_json,status ON withdrawals BEGIN INSERT INTO withdrawals_fts(withdrawals_fts,rowid,method,details_json,status) VALUES('delete',old.id,old.method,old.details_json,old.status);INSERT INTO withdrawals_fts(rowid,method,details_json,status) VALUES(new.id,new.method,new.details_json,new.status);END" },
  admin_audit_log_fts_ai: { table: "admin_audit_log", sql: "CREATE TRIGGER admin_audit_log_fts_ai AFTER INSERT ON admin_audit_log BEGIN INSERT INTO admin_audit_log_fts(rowid,action,summary,detail_json,admin_username,ip) VALUES(new.id,new.action,new.summary,new.detail_json,new.admin_username,coalesce(new.ip,''));END" },
  admin_audit_log_fts_ad: { table: "admin_audit_log", sql: "CREATE TRIGGER admin_audit_log_fts_ad AFTER DELETE ON admin_audit_log BEGIN INSERT INTO admin_audit_log_fts(admin_audit_log_fts,rowid,action,summary,detail_json,admin_username,ip) VALUES('delete',old.id,old.action,old.summary,old.detail_json,old.admin_username,coalesce(old.ip,''));END" },
  admin_audit_log_fts_au: { table: "admin_audit_log", sql: "CREATE TRIGGER admin_audit_log_fts_au AFTER UPDATE OF action,summary,detail_json,admin_username,ip ON admin_audit_log BEGIN INSERT INTO admin_audit_log_fts(admin_audit_log_fts,rowid,action,summary,detail_json,admin_username,ip) VALUES('delete',old.id,old.action,old.summary,old.detail_json,old.admin_username,coalesce(old.ip,''));INSERT INTO admin_audit_log_fts(rowid,action,summary,detail_json,admin_username,ip) VALUES(new.id,new.action,new.summary,new.detail_json,new.admin_username,coalesce(new.ip,''));END" },
};

type ExpectedColumn = {
  name: string;
  affinity: "INTEGER" | "TEXT" | "REAL";
  notNull: boolean;
  primary: boolean;
  unique: boolean;
};
type ExpectedTable = {
  name: string;
  columns: ExpectedColumn[];
  uniqueIndexNames: Set<string>;
};

function expectedSchema(): ExpectedTable[] {
  const out: ExpectedTable[] = [];
  for (const value of Object.values(schema)) {
    if (!is(value, SQLiteTable)) continue;
    const columns = Object.values(getTableColumns(value)).map((c) => {
      const col = c as unknown as {
        name: string; columnType: string; notNull: boolean;
        primary: boolean; isUnique?: boolean;
      };
      return {
        name: col.name,
        affinity: (col.columnType === "SQLiteText"
          ? "TEXT"
          : col.columnType === "SQLiteReal"
            ? "REAL"
            : "INTEGER") as ExpectedColumn["affinity"],
        notNull: col.notNull,
        primary: col.primary,
        unique: Boolean(col.isUnique),
      };
    });
    const uniqueIndexNames = new Set<string>();
    for (const idx of getTableConfig(value).indexes)
      if (idx.config.unique && idx.config.name)
        uniqueIndexNames.add(idx.config.name);
    out.push({ name: getTableName(value), columns, uniqueIndexNames });
  }
  return out;
}

/** table.column / table -> migration file that adds/creates it. */
function migrationAdditions(): {
  columns: Map<string, string>;
  tables: Map<string, string>;
} {
  const columns = new Map<string, string>();
  const tables = new Map<string, string>();
  const dirs = [
    join(process.cwd(), "drizzle"),
    join(import.meta.dir, "..", "..", "drizzle"),
  ];
  const dir = dirs.find(
    (d) => existsSync(d) && readdirSync(d).some((f) => f.endsWith(".sql")),
  );
  if (!dir) return { columns, tables };
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const text = readFileSync(join(dir, file), "utf8");
    for (const m of text.matchAll(
      /ALTER\s+TABLE\s+[`"]?(\w+)[`"]?\s+ADD\s+(?:COLUMN\s+)?[`"]?(\w+)[`"]?/gi,
    ))
      columns.set(`${m[1]!.toLowerCase()}.${m[2]!.toLowerCase()}`, file);
    for (const m of text.matchAll(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?(\w+)[`"]?/gi,
    ))
      if (!tables.has(m[1]!.toLowerCase())) tables.set(m[1]!.toLowerCase(), file);
  }
  return { columns, tables };
}

function declaredAffinity(declType: string): string {
  const t = declType.toUpperCase();
  if (t.includes("INT")) return "INTEGER";
  if (/CHAR|CLOB|TEXT/.test(t)) return "TEXT";
  if (t.includes("BLOB") || t === "") return "BLOB";
  if (/REAL|FLOA|DOUB/.test(t)) return "REAL";
  return "NUMERIC";
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** SQLite integrity + full schema semantics (fresh audit #34). */
export function checkDatabaseFile(path: string): void {
  const header = readFileSync(path).subarray(0, 16).toString("latin1");
  if (!header.startsWith("SQLite format 3"))
    throw new Error("Backup database is damaged.");
  const damaged = () => new Error("Backup database is damaged.");
  const db = new Database(path, { readonly: true });
  try {
    const integrity = db.query("PRAGMA integrity_check").all() as {
      integrity_check: string;
    }[];
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok")
      throw damaged();
    if ((db.query("PRAGMA foreign_key_check").all() as unknown[]).length)
      throw damaged();

    const objects = db
      .query("SELECT type, name, tbl_name, sql FROM sqlite_master")
      .all() as { type: string; name: string; tbl_name: string; sql: string | null }[];
    const expected = expectedSchema();
    const expectedByName = new Map(expected.map((t) => [t.name, t]));
    const tables = new Map<string, string | null>();
    for (const obj of objects) {
      if (obj.type === "view") throw damaged();
      if (obj.type === "trigger") {
        const canonical = CANONICAL_TRIGGERS[obj.name];
        if (
          !canonical ||
          obj.tbl_name !== canonical.table ||
          !obj.sql ||
          normalizeSql(obj.sql) !== normalizeSql(canonical.sql)
        )
          throw damaged();
        continue;
      }
      if (obj.type !== "table") continue; // indexes checked per table below
      const virtual = /^create\s+virtual\s+table/i.test(obj.sql ?? "");
      if (virtual) {
        const canonical = CANONICAL_FTS_TABLES[obj.name];
        if (!canonical || normalizeSql(obj.sql!) !== normalizeSql(canonical))
          throw damaged();
      } else if (
        !expectedByName.has(obj.name) &&
        !LEGACY_TABLES.has(obj.name) &&
        !(obj.name in CANONICAL_FTS_TABLES)
      )
        throw damaged();
      tables.set(obj.name, obj.sql);
    }

    // Migration bookkeeping decides whether a missing column/table
    // is an older genuine backup (boot migration adds it) or damage.
    let applied: Set<string> | null = null;
    if (tables.has("__standalone_migrations")) {
      const cols = db.query("PRAGMA table_xinfo(__standalone_migrations)").all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "name")) throw damaged();
      const rows = db.query("SELECT name FROM __standalone_migrations").all() as {
        name: unknown;
      }[];
      if (rows.some((r) => typeof r.name !== "string")) throw damaged();
      if (rows.length) applied = new Set(rows.map((r) => r.name as string));
    }
    const additions = migrationAdditions();
    const migrationWillAdd = (file: string | undefined) =>
      Boolean(file && (!applied || !applied.has(file)));

    for (const required of REQUIRED_TABLES) {
      if (tables.has(required)) continue;
      // Final recheck #4: a genuine backup from before the audit-log
      // migration has no admin_audit_log yet — boot migration +
      // ensureAuditTable create it, so missing is only damage when
      // bookkeeping says that migration already ran.
      const file = additions.tables.get(required);
      if (file && (!applied || !applied.has(file))) continue;
      throw damaged();
    }

    for (const table of expected) {
      if (!tables.has(table.name)) {
        // A future table an unapplied migration creates is fine;
        // anything else missing is damage (core tables above are
        // always required).
        if (migrationWillAdd(additions.tables.get(table.name))) continue;
        throw damaged();
      }
      const sql = tables.get(table.name) ?? "";
      if (
        /^create\s+virtual\s+table/i.test(sql) ||
        /\bcheck\s*\(/i.test(sql) ||
        /\bcollate\b/i.test(sql) ||
        /without\s+rowid/i.test(sql) ||
        /\)\s*strict\s*$/i.test(sql.trim())
      )
        throw damaged();
      if ((db.query(`PRAGMA foreign_key_list(${quoteIdent(table.name)})`).all() as unknown[]).length)
        throw damaged();

      const actual = db.query(`PRAGMA table_xinfo(${quoteIdent(table.name)})`).all() as {
        name: string; type: string; notnull: number;
        dflt_value: string | null; pk: number; hidden: number;
      }[];
      const actualByName = new Map(actual.map((c) => [c.name, c]));
      if (actualByName.size !== actual.length) throw damaged();
      for (const col of actual) {
        if (col.hidden !== 0) throw damaged(); // generated/hidden column
        if (
          !table.columns.some((c) => c.name === col.name) &&
          !LEGACY_COLUMNS.has(`${table.name}.${col.name}`)
        )
          throw damaged();
        // Expression defaults can smuggle behaviour into inserts;
        // real defaults are plain literals / CURRENT_TIMESTAMP.
        if (col.dflt_value !== null && col.dflt_value.includes("("))
          throw damaged();
      }
      const expectedPk = table.columns.filter((c) => c.primary).map((c) => c.name);
      const actualPk = actual
        .filter((c) => c.pk > 0)
        .sort((a, b) => a.pk - b.pk)
        .map((c) => c.name);
      if (JSON.stringify(actualPk) !== JSON.stringify(expectedPk)) throw damaged();

      const valueChecks: string[] = [];
      for (const col of table.columns) {
        const found = actualByName.get(col.name);
        if (!found) {
          if (migrationWillAdd(additions.columns.get(`${table.name}.${col.name}`)))
            continue;
          throw damaged();
        }
        if (declaredAffinity(found.type) !== col.affinity) throw damaged();
        const q = quoteIdent(col.name);
        if (col.notNull) valueChecks.push(`${q} IS NULL`);
        valueChecks.push(
          col.affinity === "INTEGER"
            ? `(${q} IS NOT NULL AND typeof(${q}) <> 'integer')`
            : col.affinity === "TEXT"
              ? `(${q} IS NOT NULL AND typeof(${q}) <> 'text')`
              : `(${q} IS NOT NULL AND typeof(${q}) NOT IN ('integer','real'))`,
        );
      }
      if (valueChecks.length) {
        const bad = db
          .query(
            `SELECT COUNT(*) AS n FROM ${quoteIdent(table.name)} WHERE ${valueChecks.join(" OR ")}`,
          )
          .get() as { n: number };
        if (bad.n > 0) throw damaged();
      }

      // Unique indexes beyond the schema's own could make ordinary
      // inserts fail (e.g. UNIQUE on balance). Autoindexes backing
      // a UNIQUE column / the PK are the schema's own.
      const indexes = db.query(`PRAGMA index_list(${quoteIdent(table.name)})`).all() as {
        name: string; unique: number; origin: string;
      }[];
      for (const idx of indexes) {
        if (!idx.unique) continue;
        if (table.uniqueIndexNames.has(idx.name)) continue;
        if (idx.origin !== "u" && idx.origin !== "pk") throw damaged();
        const idxCols = db.query(`PRAGMA index_xinfo(${quoteIdent(idx.name)})`).all() as {
          name: string | null; key: number;
        }[];
        const keyCols = idxCols.filter((c) => c.key).map((c) => c.name);
        const backsUniqueColumn =
          keyCols.length === 1 &&
          table.columns.some((c) => c.name === keyCols[0] && (c.unique || c.primary));
        const backsPk = JSON.stringify(keyCols) === JSON.stringify(expectedPk);
        if (!backsUniqueColumn && !backsPk) throw damaged();
      }
    }
  } finally {
    db.close();
  }
}

// ------------------------------------------------------------ build

function backupEntries(dbCopyPath: string, blobsDir: string): ZipEntry[] {
  const entries: ZipEntry[] = [{ path: "app.db", filePath: dbCopyPath }];
  if (existsSync(blobsDir)) {
    // #67 hash subfolders on disk, flat blobs/<digest> in backup (compat).
    const seen = new Set<string>();
    const walk = (dir: string) => {
      for (const name of readdirSync(dir).sort()) {
        const full = join(dir, name);
        const st = lstatSync(full);
        if (st.isDirectory()) { walk(full); continue; }
        if (!/^[0-9a-f]{64}(\.meta\.json)?$/.test(name) || seen.has(name)) continue;
        seen.add(name);
        entries.push({ path: `blobs/${name}`, filePath: full });
      }
    };
    walk(blobsDir);
  }
  return entries;
}
/** #67 safe move: flat purani photos hash subfolder mein. Existing
 * destination kabhi overwrite nahi; aadha move crash par bhi safe
 * (legacy fallback read dono jagah dekhta hai). */
export function migrateBlobLayout(blobsDir: string): { moved: number; skipped: number } {
  let moved = 0, skipped = 0;
  if (!existsSync(blobsDir)) return { moved, skipped };
  for (const name of readdirSync(blobsDir)) {
    if (!/^[0-9a-f]{64}(\.meta\.json)?$/.test(name)) continue;
    const digest = name.slice(0, 64);
    const destDir = join(blobsDir, digest.slice(0, 2));
    const dest = join(destDir, name);
    if (existsSync(dest)) { skipped++; continue; }
    try {
      mkdirSync(destDir, { recursive: true });
      renameSync(join(blobsDir, name), dest);
      moved++;
    } catch { skipped++; }
  }
  return { moved, skipped };
}

function* backupZipChunks(
  dbCopyPath: string,
  blobsDir: string,
): Generator<Uint8Array> {
  const entries = backupEntries(dbCopyPath, blobsDir);
  const metas = entries.map(entryMeta);
  const manifest: BackupManifest = {
    format: "tapone-backup",
    version: 1,
    createdAt: new Date().toISOString(),
    files: entries.map((e, i) => ({
      path: e.path,
      sha256: metas[i]!.sha256,
      size: metas[i]!.size,
    })),
  };
  const readme = [
    "TapOne full backup — database (app.db) + every uploaded photo (blobs/).",
    "Keep this file somewhere safe and private: it contains every user,",
    "balance, password hash and photo.",
    "",
    "To restore: Admin -> Overview -> Database backup -> choose this file",
    "-> Restore backup, then restart/redeploy the site once, within",
    "24 hours — a staged restore older than that is refused. The restore",
    "is checked first; a damaged file changes nothing, and the data from",
    "before the restore is kept on the server as a safety copy.",
    "",
  ].join("\n");
  const tail: ZipEntry[] = [
    {
      path: "manifest.json",
      bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
    },
    { path: "README.txt", bytes: new TextEncoder().encode(readme) },
  ];
  yield* zipChunks(
    [...entries, ...tail],
    [...metas, ...tail.map(entryMeta)],
  );
}

/** Streamed backup download (#22): bounded memory at any site size.
 *  onDone runs when the stream ends, errors or is cancelled, so the
 *  caller can delete its temporary database copy. */
export function streamBackupZip(
  dbCopyPath: string,
  blobsDir: string,
  onDone?: () => void,
): ReadableStream<Uint8Array> {
  const it = backupZipChunks(dbCopyPath, blobsDir)[Symbol.iterator]();
  let finished = false;
  const finish = () => {
    if (!finished) {
      finished = true;
      onDone?.();
    }
  };
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      try {
        const next = it.next();
        if (next.done) {
          controller.close();
          finish();
        } else controller.enqueue(next.value);
      } catch (err) {
        controller.error(err);
        finish();
      }
    },
    cancel() {
      it.return?.(undefined as never);
      finish();
    },
  });
}

export function buildBackupZip(dbCopyPath: string, blobsDir: string): Uint8Array {
  const chunks = [...backupZipChunks(dbCopyPath, blobsDir)];
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}


// ------------------------------------------------- scheduled backups (#68)
// A backup only exists when the owner remembers to download one is
// not a backup plan. The server now makes an ENCRYPTED backup
// (.zip.enc, same format/key as the Admin download — never plain)
// once a day into TAPONE_BACKUP_DIR when set (point it at a mounted
// offsite volume for a true offsite copy), otherwise next to the
// database (<db>.backups/). Retention is capped by count AND total
// bytes so scheduled copies can never fill the disk. Without
// TAPONE_SECRET_ENCRYPTION_KEY the run is skipped with a loud log —
// an unencrypted scheduled backup is never written.

export function scheduledBackupDir(dbPath: string): string {
  const configured = process.env.TAPONE_BACKUP_DIR?.trim();
  return configured ? resolve(configured) : `${dbPath}.backups`;
}

/** Audit #16: doosri copy ke liye mirror folder. Yeh code khud
 *  offsite nahi bana sakta — mirror tabhi asal offsite hai jab
 *  TAPONE_BACKUP_MIRROR_DIR kisi alag mounted volume/service par
 *  point kare; warna copy isi server par rehti hai (status aur
 *  Admin card yeh sach likhte hain). */
export function scheduledBackupMirrorDir(): string | null {
  const configured = process.env.TAPONE_BACKUP_MIRROR_DIR?.trim();
  return configured ? resolve(configured) : null;
}

function mirrorBackupFiles(paths: string[], mirrorDir: string): boolean {
  try {
    mkdirSync(mirrorDir, { recursive: true, mode: 0o700 });
    for (const path of paths) {
      const target = join(mirrorDir, basename(path));
      const tmp = `${target}.tmp`;
      copyFileSync(path, tmp);
      try { chmodSync(tmp, 0o600); } catch { /* already 600 */ }
      renameSync(tmp, target);
    }
    pruneScheduledBackups(mirrorDir);
    return true;
  } catch {
    return false;
  }
}

// Fix19 #2: a scheduled backup may be ONE file or a SET of part
// files (tapone-backup-<stamp>.partNofM.zip.enc). Listing, pruning,
// status and the restart timer must all count SETS — before this,
// part files matched no pattern, so they were invisible: never
// pruned (disk filled), status said "no backup", and every restart
// ran a fresh backup because the latest part set was not seen.
const SCHEDULED_SINGLE = /^tapone-backup-(\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2})\.zip\.enc$/;
const SCHEDULED_PART = /^tapone-backup-(\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2})\.part(\d+)of(\d+)\.zip\.enc$/;

export type ScheduledBackupSet = {
  stamp: string;
  files: { path: string; size: number; mtimeMs: number; index: number }[];
  totalBytes: number;
  mtimeMs: number;
  expected: number;
  complete: boolean;
};

export function listScheduledBackupSets(dir: string): ScheduledBackupSet[] {
  if (!existsSync(dir)) return [];
  const byStamp = new Map<string, ScheduledBackupSet>();
  for (const name of readdirSync(dir)) {
    const single = SCHEDULED_SINGLE.exec(name);
    const part = single ? null : SCHEDULED_PART.exec(name);
    if (!single && !part) continue;
    const path = join(dir, name);
    const st = lstatSync(path);
    if (!st.isFile() || st.isSymbolicLink()) continue;
    const stamp = (single ?? part)![1]!;
    const index = single ? 1 : Number(part![2]);
    const expected = single ? 1 : Number(part![3]);
    if (!Number.isSafeInteger(index) || !Number.isSafeInteger(expected) ||
        index < 1 || expected < 1 || index > expected || expected > MAX_BACKUP_PARTS)
      continue;
    let set = byStamp.get(stamp);
    if (!set) {
      set = { stamp, files: [], totalBytes: 0, mtimeMs: 0, expected, complete: false };
      byStamp.set(stamp, set);
    }
    if (set.expected !== expected) set.expected = Math.max(set.expected, expected);
    if (set.files.some((f) => f.index === index)) continue;
    set.files.push({ path, size: st.size, mtimeMs: st.mtimeMs, index });
    set.totalBytes += st.size;
    set.mtimeMs = Math.max(set.mtimeMs, st.mtimeMs);
  }
  const sets = [...byStamp.values()];
  for (const set of sets) {
    set.files.sort((a, b) => a.index - b.index);
    set.complete =
      set.files.length === set.expected &&
      set.files.every((f, i) => f.index === i + 1);
  }
  return sets.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function latestCompleteScheduledSet(dir: string): ScheduledBackupSet | null {
  return listScheduledBackupSets(dir).find((set) => set.complete) ?? null;
}

export function pruneScheduledBackups(
  dir: string,
  keep = SCHEDULED_BACKUP_KEEP,
  maxTotalBytes = SCHEDULED_BACKUP_MAX_TOTAL_BYTES,
  nowMs = Date.now(),
): number {
  const sets = listScheduledBackupSets(dir);
  let removed = 0;
  const dropSet = (set: ScheduledBackupSet) => {
    for (const file of set.files) {
      rmSync(file.path, { force: true });
      removed++;
    }
  };
  // Incomplete sets (a run died mid-parts) can never restore: drop
  // them once they are not the fresh newest set (a run may still be
  // writing that one — the lock normally prevents overlap anyway).
  sets.forEach((set, index) => {
    if (!set.complete && (index > 0 || nowMs - set.mtimeMs > 6 * 60 * 60 * 1000))
      dropSet(set);
  });
  let kept = 0;
  let total = 0;
  for (const set of sets) {
    if (!set.complete) continue;
    total += set.totalBytes;
    // Always keep the newest complete set, even if it alone is huge.
    if (kept > 0 && (kept >= keep || total > maxTotalBytes)) dropSet(set);
    else kept++;
  }
  return removed;
}

export type ScheduledBackupStatus = {
  configuredOffsiteDir: boolean;
  mirrorConfigured: boolean;
  mirrorCount: number;
  mirrorLatestAt: string | null;
  encryptionConfigured: boolean;
  count: number;
  totalBytes: number;
  latestAt: string | null;
  latestBytes: number;
  keep: number;
  intervalHours: number;
  // Missing C: where copies live, whether the newest is overdue
  // (>2 intervals), and when the next is expected — Admin shows a
  // warning + the offsite steps instead of a silent line.
  storage: "configured-folder" | "same-server";
  stale: boolean;
  nextExpectedAt: string | null;
  // Fix19 #2: part sets count as one copy; incomplete sets are
  // reported separately instead of being invisible.
  incompleteCount: number;
};

export function getScheduledBackupStatus(dbPath: string): ScheduledBackupStatus {
  const sets = listScheduledBackupSets(scheduledBackupDir(dbPath));
  const complete = sets.filter((set) => set.complete);
  const incompleteCount = sets.length - complete.length;
  const configured = Boolean(process.env.TAPONE_BACKUP_DIR?.trim());
  const latest = complete[0] ?? null;
  const latestMs = latest?.mtimeMs ?? null;
  const mirrorDir = scheduledBackupMirrorDir();
  const mirrorSets = mirrorDir ? listScheduledBackupSets(mirrorDir).filter((set) => set.complete) : [];
  return {
    configuredOffsiteDir: configured,
    mirrorConfigured: Boolean(mirrorDir),
    mirrorCount: mirrorSets.length,
    mirrorLatestAt: mirrorSets[0] ? new Date(mirrorSets[0].mtimeMs).toISOString() : null,
    encryptionConfigured: secretEncryptionConfigured(),
    count: complete.length,
    totalBytes: sets.reduce((n, set) => n + set.totalBytes, 0),
    latestAt: latestMs ? new Date(latestMs).toISOString() : null,
    latestBytes: latest?.totalBytes ?? 0,
    keep: SCHEDULED_BACKUP_KEEP,
    intervalHours: SCHEDULED_BACKUP_INTERVAL_MS / 3_600_000,
    storage: configured ? "configured-folder" : "same-server",
    stale:
      latestMs !== null
        ? Date.now() - latestMs > SCHEDULED_BACKUP_INTERVAL_MS * 2
        : incompleteCount > 0,
    nextExpectedAt: latestMs
      ? new Date(latestMs + SCHEDULED_BACKUP_INTERVAL_MS).toISOString()
      : null,
    incompleteCount,
  };
}

function directoryBytes(dir: string, cap = Number.POSITIVE_INFINITY): number {
  let total = 0;
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(path);
      else total += st.size;
      if (total > cap) return;
    }
  };
  if (existsSync(dir)) walk(dir);
  return total;
}

export type ScheduledBackupResult =
  | { status: "created"; path: string; bytes: number; pruned: number; mirrored: boolean }
  | { status: "created-parts"; paths: string[]; bytes: number; parts: number; pruned: number; mirrored: boolean }
  | { status: "skipped-no-key" | "skipped-running" | "skipped-too-large"; bytes?: number };

export async function runScheduledBackup(options: {
  dbPath: string;
  blobsDir: string;
  backupDir?: string;
  mirrorDir?: string | null;
  now?: Date;
  partBytes?: number;
  // Test seam (default = real restore ceiling): lets a small test
  // dataset exercise the parts path without a real 512 MB site.
  wholeLimitBytes?: number;
  onAlert?: (message: string) => void | Promise<void>;
}): Promise<ScheduledBackupResult> {
  if (!secretEncryptionConfigured()) return { status: "skipped-no-key" };
  const dir = options.backupDir ?? scheduledBackupDir(options.dbPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Ceiling first: a scheduled file bigger than the restore limit
  // would be false safety, so refuse loudly instead of writing it.
  const estimated =
    (existsSync(options.dbPath) ? statSync(options.dbPath).size : 0) +
    directoryBytes(options.blobsDir, MAX_BACKUP_TOTAL_BYTES);
  if (estimated > MAX_BACKUP_TOTAL_BYTES) {
    await options.onAlert?.(`Scheduled backup could not run: site data (${estimated} bytes) exceeds even the ${MAX_BACKUP_TOTAL_BYTES}-byte parts ceiling. Download backup parts from Admin now and move to a bigger server.`);
    return { status: "skipped-too-large", bytes: estimated };
  }
  const partBytes = options.partBytes ?? BACKUP_PART_BYTES;
  const wholeLimitBytes = options.wholeLimitBytes ?? MAX_BACKUP_BYTES;
  const needsParts = estimated > wholeLimitBytes;

  const lockPath = join(dir, ".scheduled-backup.lock");
  try {
    const fd = openSync(lockPath, "wx", 0o600);
    writeSync(fd, `${process.pid} ${new Date().toISOString()}\n`);
    closeSync(fd);
  } catch {
    const stale =
      existsSync(lockPath) &&
      Date.now() - statSync(lockPath).mtimeMs > 6 * 60 * 60 * 1000;
    if (!stale) return { status: "skipped-running" };
    rmSync(lockPath, { force: true });
    return runScheduledBackup(options);
  }

  const stamp = (options.now ?? new Date())
    .toISOString()
    .slice(0, 19)
    .replace(/[:T]/g, "-");
  const finalPath = join(dir, `tapone-backup-${stamp}.zip.enc`);
  const tmpZip = join(dir, `.tapone-scheduled-${randomBytes(6).toString("hex")}.tmp`);
  const tmpDb = join(dir, `.tapone-scheduled-${randomBytes(6).toString("hex")}.db`);
  try {
    const source = new Database(options.dbPath, { readonly: true });
    try {
      source.exec(`VACUUM INTO '${tmpDb.replace(/'/g, "''")}'`);
    } finally {
      source.close();
    }
    if (needsParts) {
      const info = backupPartsInfo(tmpDb, options.blobsDir, partBytes);
      const backupId = newBackupId();
      const createdAt = (options.now ?? new Date()).toISOString();
      await options.onAlert?.(`Backup is now larger than ${Math.round(wholeLimitBytes / 1048576)} MB (${estimated} bytes), so it was saved in ${info.parts.length} encrypted parts instead of stopping. Download every part from Admin -> Overview -> Database backup and keep them together; restore needs all parts.`);
      const paths: string[] = [];
      let totalWritten = 0;
      try {
      for (const part of info.parts) {
        const partPath = join(dir, `tapone-backup-${stamp}.part${part.index}of${part.total}.zip.enc`);
        const partTmp = `${partPath}.tmp`;
        const reader = encryptBackupStream(streamBackupPartZip(tmpDb, options.blobsDir, part.index, { partBytes, backupId, createdAt })).getReader();
        const fd = openSync(partTmp, "wx", 0o600);
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            totalWritten += value.length;
            writeSync(fd, value);
          }
          fsyncSync(fd);
        } finally { closeSync(fd); }
        renameSync(partTmp, partPath);
        try { chmodSync(partPath, 0o600); } catch { /* already 600 */ }
        paths.push(partPath);
      }
      } catch (err) {
        // Fix19 #2: a half-written part set can never restore —
        // remove this run's parts instead of leaving an incomplete
        // set behind for prune/status to trip over.
        for (const path of paths) rmSync(path, { force: true });
        for (const part of info.parts)
          rmSync(join(dir, `tapone-backup-${stamp}.part${part.index}of${part.total}.zip.enc.tmp`), { force: true });
        throw err;
      }
      const pruned = pruneScheduledBackups(dir);
      const mirrorDir = options.mirrorDir === undefined ? scheduledBackupMirrorDir() : options.mirrorDir;
      const mirrored = mirrorDir ? mirrorBackupFiles(paths, mirrorDir) : false;
      if (mirrorDir && !mirrored)
        await options.onAlert?.("Scheduled backup was created, but copying it to the mirror folder (TAPONE_BACKUP_MIRROR_DIR) failed. Check that folder/volume.");
      return { status: "created-parts", paths, bytes: totalWritten, parts: paths.length, pruned, mirrored };
    }
    const stream = encryptBackupStream(
      streamBackupZip(tmpDb, options.blobsDir),
    );
    const reader = stream.getReader();
    const fd = openSync(tmpZip, "wx", 0o600);
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        bytes += value.length;
        if (bytes > wholeLimitBytes + 1024 * 1024)
          throw new Error("scheduled backup exceeds the restore ceiling");
        writeSync(fd, value);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpZip, finalPath);
    try { chmodSync(finalPath, 0o600); } catch { /* mode already 600 */ }
    const pruned = pruneScheduledBackups(dir);
    const mirrorDir = options.mirrorDir === undefined ? scheduledBackupMirrorDir() : options.mirrorDir;
    const mirrored = mirrorDir ? mirrorBackupFiles([finalPath], mirrorDir) : false;
    if (mirrorDir && !mirrored)
      await options.onAlert?.("Scheduled backup was created, but copying it to the mirror folder (TAPONE_BACKUP_MIRROR_DIR) failed. Check that folder/volume.");
    return { status: "created", path: finalPath, bytes, pruned, mirrored };
  } finally {
    rmSync(tmpZip, { force: true });
    rmSync(tmpDb, { force: true });
    rmSync(lockPath, { force: true });
  }
}

/** Daily scheduled backup timer (#68). Runs soon after boot when
 *  the newest copy is missing/stale, otherwise at its due time.
 *  Failures log and retry next interval; the site never crashes. */
export function startScheduledBackups(options: {
  dbPath: string;
  blobsDir: string;
  intervalMs?: number;
  initialDelayMs?: number;
  onAlert?: (message: string) => void | Promise<void>;
}): () => void {
  const intervalMs = options.intervalMs ?? SCHEDULED_BACKUP_INTERVAL_MS;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = async () => {
    try {
      const result = await runScheduledBackup(options);
      if (result.status === "created")
        console.log(
          `[tapone] scheduled encrypted backup created (${Math.round(result.bytes / 1024)} KB, pruned ${result.pruned})`,
        );
      else if (result.status === "skipped-no-key")
        console.warn(
          "[tapone] scheduled backup SKIPPED: TAPONE_SECRET_ENCRYPTION_KEY is not set, so no backup was written (#68).",
        );
      else if (result.status === "created-parts")
        console.log(`[tapone] scheduled encrypted backup created in ${result.parts} parts (${Math.round(result.bytes / 1024)} KB, pruned ${result.pruned}) (#58)`);
      else if (result.status === "skipped-too-large")
        console.error(
          `[tapone] scheduled backup SKIPPED: site data (${result.bytes} bytes) exceeds the parts ceiling (#58).`,
        );
    } catch (err) {
      console.error("[tapone] scheduled backup failed:", err);
    }
    if (!stopped) {
      timer = setTimeout(() => void run(), intervalMs);
      timer.unref?.();
    }
  };
  const latest = latestCompleteScheduledSet(scheduledBackupDir(options.dbPath));
  const age = latest ? Date.now() - latest.mtimeMs : Number.POSITIVE_INFINITY;
  const delay = Math.min(
    intervalMs,
    Math.max(options.initialDelayMs ?? 30_000, intervalMs - age),
  );
  timer = setTimeout(() => void run(), delay);
  timer.unref?.();
  console.log(
    `[tapone] scheduled encrypted backups: every ${Math.round(intervalMs / 3_600_000)}h, keep ${SCHEDULED_BACKUP_KEEP}, dir ${process.env.TAPONE_BACKUP_DIR?.trim() ? "TAPONE_BACKUP_DIR" : "next to database"}`,
  );
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

// ------------------------------------------- restore safety folders (#68)
// Every restore keeps a pre-restore safety folder and every refused
// restore a rejected folder — without a ceiling those full copies
// accumulate forever and fill the disk. Keep the newest few (the
// newest of each kind is never pruned) under a total-byte ceiling.
export function pruneRestoreSafetyFolders(dbPath: string): number {
  const parent = dirname(dbPath);
  const base = basename(dbPath);
  if (!existsSync(parent)) return 0;
  let removed = 0;
  for (const [prefix, keep] of [
    [`${base}.pre-restore-`, SAFETY_KEEP],
    [`${base}.restore-rejected-`, REJECTED_KEEP],
  ] as const) {
    const folders = readdirSync(parent)
      .filter((name) => name.startsWith(prefix))
      .map((name) => {
        const path = join(parent, name);
        const st = lstatSync(path);
        return { path, mtimeMs: st.mtimeMs, isDir: st.isDirectory() && !st.isSymbolicLink() };
      })
      .filter((f) => f.isDir)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let total = 0;
    folders.forEach((folder, index) => {
      total += directoryBytes(folder.path, SAFETY_MAX_TOTAL_BYTES);
      if (index > 0 && (index >= keep || total > SAFETY_MAX_TOTAL_BYTES)) {
        rmSync(folder.path, { recursive: true, force: true });
        removed++;
      }
    });
  }
  return removed;
}

// ------------------------------------------------------------ restore


// Restore guard (#28, owner order 2026-12-18): an old backup must
// never revive old money or old access. Paid withdrawals never
// become pending again (double-pay), old Admin password/TOTP/
// security question never return (current values are carried
// over), deleted/disabled helpers never revive, and no session
// from the backup is ever valid after restore.
const RESTORE_PRESERVED_SETTING_KEYS = [
  "admin_username", "admin_password",
  "admin_security_question", "admin_security_answer", "admin_security_recovery",
  "admin_totp_secret", "admin_totp_secret_hash", "admin_totp_pending_secret",
  "admin_totp_recovery", "admin_totp_last_step",
  "admin_totp_fail_count", "admin_totp_locked_until",
];
// Fix19 #3: Admin/panel route words + the health-link word are
// current security state too — an old backup must not bring back a
// route word the owner has since changed (the old word may be
// known to someone). Preserve-if-present: on a brand-new server
// (migration restore) there is no current word yet, and deleting
// the backup's word would revive the public default instead, so
// the backup's word stays in that one case.
const RESTORE_PRESERVED_IF_PRESENT_SETTING_KEYS = [
  "admin_route_word", "panel_route_word",
  "health_link_word", "health_link_generated_at",
];
function tableExists(db: Database, name: string): boolean {
  return !!db.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function columnExists(db: Database, table: string, col: string): boolean {
  if (!tableExists(db, table)) return false;
  return (db.query(`PRAGMA table_xinfo(${table})`).all() as { name: string }[])
    .some((c) => c.name === col);
}
export type RestoreRisk = {
  paidWithdrawalsRevived: number;
  backupCreatedAt: string;
  currentLatestMoneyAtMs: number;
  backupOlderThanCurrentMoney: boolean;
};
export function restoreRiskSummary(
  backupDbPath: string,
  currentDbPath: string,
  backupCreatedAt: string,
): RestoreRisk {
  let revived = 0;
  let latest = 0;
  if (existsSync(currentDbPath)) {
    const cur = new Database(currentDbPath, { readonly: true });
    const bak = new Database(backupDbPath, { readonly: true });
    try {
      if (tableExists(cur, "transactions"))
        latest = Math.max(latest, Number((cur.query("SELECT coalesce(max(created_at),0) AS m FROM transactions").get() as { m: number }).m) || 0);
      if (tableExists(cur, "withdrawals") && tableExists(bak, "withdrawals")) {
        const approved = cur.query("SELECT id FROM withdrawals WHERE status='approved'").all() as { id: number }[];
        const bakStatus = new Map(
          (bak.query("SELECT id, status FROM withdrawals").all() as { id: number; status: string }[])
            .map((r) => [r.id, r.status]),
        );
        revived = approved.filter((r) => {
          const st = bakStatus.get(r.id);
          return st === "pending" || st === "awaiting_verification";
        }).length;
        if (columnExists(cur, "withdrawals", "decided_at"))
          latest = Math.max(latest, Number((cur.query("SELECT coalesce(max(decided_at),0) AS m FROM withdrawals").get() as { m: number }).m) || 0);
      }
    } finally { cur.close(); bak.close(); }
  }
  const createdMs = Date.parse(backupCreatedAt);
  return {
    paidWithdrawalsRevived: revived,
    backupCreatedAt,
    currentLatestMoneyAtMs: latest,
    backupOlderThanCurrentMoney:
      Number.isFinite(createdMs) && latest > createdMs,
  };
}
function tableColumns(db: Database, table: string): string[] {
  return (db.query(`PRAGMA table_xinfo(${quoteIdent(table)})`).all() as { name: string }[])
    .map((c) => c.name);
}

/**
 * Fix19 #3: replace a whole security table in the staged DB with
 * the CURRENT rows — whatever is current stays, nothing old comes
 * back (deleted rows stay deleted, changed passwords/ticks/TOTP/
 * suspension stay changed). Only columns present in both databases
 * are copied, so an older backup missing a newer column still
 * works (the boot migration adds it). If the staged DB predates
 * the table entirely, it is created from the current schema so
 * current rows are not lost; if there is no current table, the
 * staged rows are cleared (nothing current = nothing survives).
 */
function replaceTableWithCurrent(staged: Database, cur: Database, table: string): void {
  if (!tableExists(cur, table)) {
    if (tableExists(staged, table)) staged.exec(`DELETE FROM ${quoteIdent(table)}`);
    return;
  }
  if (!tableExists(staged, table)) {
    const row = cur
      .query("SELECT sql FROM sqlite_master WHERE type='table' AND name=?")
      .get(table) as { sql: string } | null;
    if (!row?.sql) return;
    staged.exec(row.sql.replace(/^CREATE TABLE/i, "CREATE TABLE IF NOT EXISTS"));
  }
  const stagedCols = new Set(tableColumns(staged, table));
  const cols = tableColumns(cur, table).filter((c) => stagedCols.has(c));
  if (!cols.length) return;
  const rows = cur
    .query(`SELECT ${cols.map(quoteIdent).join(", ")} FROM ${quoteIdent(table)}`)
    .all() as Record<string, unknown>[];
  staged.exec(`DELETE FROM ${quoteIdent(table)}`);
  const insert = staged.query(
    `INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
  );
  for (const row of rows) insert.run(...(cols.map((c) => row[c] ?? null) as never[]));
}

/** Mutates the STAGED backup DB in place before it goes live. */
export function sanitizeStagedRestore(stagedDbPath: string, currentDbPath: string): void {
  const staged = new Database(stagedDbPath);
  try {
    staged.exec("BEGIN IMMEDIATE");
    try {
      // No session from the backup ever works after restore —
      // user/Admin sessions, promoter panel sessions, and pending
      // email codes / face-scan challenges alike.
      for (const table of ["sessions", "promoter_panel_sessions", "email_verifications", "face_scan_challenges"])
        if (tableExists(staged, table)) staged.exec(`DELETE FROM ${quoteIdent(table)}`);
      if (existsSync(currentDbPath)) {
        const cur = new Database(currentDbPath, { readonly: true });
        try {
          // Current Admin credentials carry over: old password /
          // TOTP / security question never return.
          if (tableExists(staged, "settings") && tableExists(cur, "settings")) {
            const rows = cur.query(
              `SELECT key, value FROM settings WHERE key IN (${RESTORE_PRESERVED_SETTING_KEYS.map(() => "?").join(",")})`,
            ).all(...RESTORE_PRESERVED_SETTING_KEYS) as { key: string; value: string }[];
            const present = new Set(rows.map((r) => r.key));
            for (const key of RESTORE_PRESERVED_SETTING_KEYS)
              if (!present.has(key))
                staged.query("DELETE FROM settings WHERE key=?").run(key);
            // Helper TOTP lock/fail rows are current security state too.
            const helperLockRows = cur.query(
              "SELECT key, value FROM settings WHERE key LIKE 'helper_totp_%'",
            ).all() as { key: string; value: string }[];
            staged.query("DELETE FROM settings WHERE key LIKE 'helper_totp_%'").run();
            for (const r of helperLockRows)
              staged.query(
                "INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
              ).run(r.key, r.value);
            for (const r of rows)
              staged.query(
                "INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
              ).run(r.key, r.value);
            const presentRows = cur.query(
              `SELECT key, value FROM settings WHERE key IN (${RESTORE_PRESERVED_IF_PRESENT_SETTING_KEYS.map(() => "?").join(",")})`,
            ).all(...RESTORE_PRESERVED_IF_PRESENT_SETTING_KEYS) as { key: string; value: string }[];
            for (const r of presentRows)
              if (r.value)
                staged.query(
                  "INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                ).run(r.key, r.value);
          }
          // Fix19 #3: current security state wins wholesale.
          // Admin helpers (password, ticks, TOTP, active — deleted
          // helpers stay deleted), promoter panel logins/passwords/
          // suspension, chat blocks, banned countries and login
          // lockouts are exactly as they are NOW, never as the old
          // backup remembers them. Money/user data still comes
          // from the backup.
          for (const table of [
            "admin_helpers",
            "promoter_panels",
            "chat_blocks",
            "banned_countries",
            "abuse_limits",
          ])
            replaceTableWithCurrent(staged, cur, table);
          // Blocked users stay blocked (and unblocked stay
          // unblocked); chat-manager and face-verified privileges
          // likewise follow the current state for users present in
          // both databases. Users only in the backup keep the
          // backup's flags — there is no current state for them.
          if (tableExists(staged, "users") && tableExists(cur, "users")) {
            const privilegeCols = ["blocked", "is_chat_manager", "face_verified", "face_verification_status"]
              .filter((c) => columnExists(staged, "users", c) && columnExists(cur, "users", c));
            if (privilegeCols.length) {
              const current = cur
                .query(`SELECT id, ${privilegeCols.map(quoteIdent).join(", ")} FROM users`)
                .all() as Record<string, unknown>[];
              const update = staged.query(
                `UPDATE users SET ${privilegeCols.map((c) => `${quoteIdent(c)}=?`).join(", ")} WHERE id=?`,
              );
              for (const row of current)
                update.run(...([...privilegeCols.map((c) => row[c] ?? null), row.id] as never[]));
            }
          }
          // Paid withdrawals never become pending again.
          if (tableExists(staged, "withdrawals") && tableExists(cur, "withdrawals")) {
            const approved = cur.query(
              "SELECT id, status, admin_note FROM withdrawals WHERE status='approved'",
            ).all() as { id: number; status: string; admin_note: string }[];
            const hasRef = columnExists(staged, "withdrawals", "payment_reference") &&
              columnExists(cur, "withdrawals", "payment_reference");
            const hasDecided = columnExists(staged, "withdrawals", "decided_at") &&
              columnExists(cur, "withdrawals", "decided_at");
            for (const w of approved) {
              let ref = "";
              let decided: number | null = null;
              if (hasRef || hasDecided) {
                const extra = cur.query(
                  `SELECT ${hasRef ? "payment_reference" : "'' AS payment_reference"}, ${hasDecided ? "decided_at" : "NULL AS decided_at"} FROM withdrawals WHERE id=?`,
                ).get(w.id) as { payment_reference: string; decided_at: number | null };
                ref = extra.payment_reference ?? "";
                decided = extra.decided_at;
              }
              const sets = ["status='approved'", "admin_note=?"];
              const vals: unknown[] = [w.admin_note ?? ""];
              if (hasRef) { sets.push("payment_reference=?"); vals.push(ref); }
              if (hasDecided) { sets.push("decided_at=?"); vals.push(decided); }
              vals.push(w.id);
              staged.query(
                `UPDATE withdrawals SET ${sets.join(", ")} WHERE id=? AND status IN ('pending','awaiting_verification')`,
              ).run(...(vals as never[]));
            }
          }
        } finally { cur.close(); }
      }
      staged.exec("COMMIT");
    } catch (err) {
      staged.exec("ROLLBACK");
      throw err;
    }
  } finally { staged.close(); }
}

function countStagedPhotos(blobsDir: string): number {
  if (!existsSync(blobsDir)) return 0;
  return readdirSync(blobsDir).reduce((sum, name) => {
    const full = join(blobsDir, name);
    return sum + (lstatSync(full).isDirectory()
      ? countStagedPhotos(full)
      : name.endsWith(".meta.json") ? 0 : 1);
  }, 0);
}

/** Check + risk-guard + stamp + move a fully written staging dir
 *  into the pending slot. Throws (staging untouched) when refused. */
function finalizeStagedDir(
  stagingDir: string,
  dbPath: string,
  manifest: BackupManifest,
  confirmOldRestore: boolean,
): { photos: number; expiresAt: number; risk: RestoreRisk } {
  checkDatabaseFile(join(stagingDir, "app.db"));
  const risk = restoreRiskSummary(join(stagingDir, "app.db"), dbPath, manifest.createdAt);
  if ((risk.paidWithdrawalsRevived > 0 || risk.backupOlderThanCurrentMoney) && !confirmOldRestore)
    throw new Error(
      `OLD_BACKUP_WARNING: This backup is from ${manifest.createdAt} and is older than money activity already on the site` +
        (risk.paidWithdrawalsRevived > 0
          ? ` — ${risk.paidWithdrawalsRevived} already-paid withdrawal(s) are pending in it and could be paid twice`
          : "") +
        `. Restoring keeps paid withdrawals paid and keeps the current Admin password, helpers and sessions safe, but balances/history go back to the backup date. Confirm only if you really want this old backup.`,
    );
  const stagedAt = Date.now();
  writeFileSync(
    join(stagingDir, STAGED_AT_FILE),
    JSON.stringify({ stagedAt, expiresAt: stagedAt + RESTORE_EXPIRY_MS }),
  );
  const pending = `${dbPath}${RESTORE_PENDING_SUFFIX}`;
  rmSync(pending, { recursive: true, force: true });
  renameSync(stagingDir, pending);
  return {
    photos: countStagedPhotos(join(pending, "blobs")),
    expiresAt: stagedAt + RESTORE_EXPIRY_MS,
    risk,
  };
}

function assertStagedDiskSpace(dbPath: string, stagedBytes: number): void {
  try {
    const fs = statfsSync(dirname(dbPath));
    const free = Number(fs.bavail) * Number(fs.bsize);
    if (Number.isFinite(free) && free < stagedBytes + 64 * 1024 * 1024)
      throw new Error("Not enough free disk space to stage this restore.");
  } catch (err) {
    if (err instanceof Error && err.message.includes("free disk")) throw err;
    /* statfs unavailable: the byte ceilings still apply */
  }
}

/** Validate an uploaded backup and stage it for the next boot. */
export function stageRestore(
  uploadedBytes: Uint8Array,
  dbPath: string,
  confirmOldRestore = false,
): { photos: number; expiresAt: number; risk: RestoreRisk } {
  // #28 purana unlocked backup restore nahi hoga: encrypted only.
  if (!isEncryptedBackup(uploadedBytes))
    throw new Error(
      "Only an encrypted backup (.zip.enc) can be restored. An old unlocked backup is refused — download a fresh encrypted backup instead.",
    );
  const zipBytes = decryptBackupBytes(uploadedBytes);
  const files = readZip(zipBytes);
  const manifest = validateBackup(files);
  const parent = dirname(dbPath);
  // #68 disk ceiling: refuse before writing when the staged copy
  // (+ headroom) cannot fit — a half-staged restore must never be
  // what fills the disk and takes the live site down.
  assertStagedDiskSpace(dbPath, manifest.files.reduce((n, f) => n + f.size, 0));
  const staging = join(parent, `.tapone-restore-${randomBytes(6).toString("hex")}`);
  mkdirSync(join(staging, "blobs"), { recursive: true, mode: 0o700 });
  try {
    for (const entry of manifest.files) {
      const target = join(staging, entry.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, files.get(entry.path)!, { mode: 0o600 });
    }
    assembleDbChunks(staging);
    return finalizeStagedDir(staging, dbPath, manifest, confirmOldRestore);
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Boot-time restore, called BEFORE the database opens. A staged
 * backup is re-validated from disk; if anything is wrong it is moved
 * aside and the current data keeps running untouched. On success the
 * old database + photos are kept in a pre-restore safety folder.
 */
export function applyPendingRestore(dbPath: string, blobsDir: string): void {
  const pending = `${dbPath}${RESTORE_PENDING_SUFFIX}`;
  // #68: safety/rejected folders are capped even on ordinary boots.
  try { pruneRestoreSafetyFolders(dbPath); } catch { /* never block boot */ }
  if (!existsSync(pending)) return;
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  try {
    // Expiry (audit fix #11): a staged restore older than the window
    // is refused and moved aside like any other rejected restore —
    // it must never overwrite newer data at an unrelated restart.
    // Staged folders from before this fix have no stamp file; their
    // folder mtime stands in.
    let stagedAt = statSync(pending).mtimeMs;
    const stampFile = join(pending, STAGED_AT_FILE);
    if (existsSync(stampFile)) {
      const parsed = JSON.parse(readFileSync(stampFile, "utf8")) as {
        stagedAt?: unknown;
      };
      if (typeof parsed.stagedAt !== "number") throw new Error("bad staged stamp");
      stagedAt = parsed.stagedAt;
    }
    if (Date.now() - stagedAt > RESTORE_EXPIRY_MS)
      throw new Error("staged restore expired");
    // Fix19 #4: validate the staged folder from stat + the small
    // meta files only — photo bytes are never read into memory
    // here (a multi-GB staged restore used to load every photo
    // into a Map at boot). Count/bytes/per-file are checked from
    // stat BEFORE anything is read, symlinks are refused, and
    // only the exact staged shape (app.db + blobs/) is accepted.
    const stagedPaths = new Set<string>();
    let stagedTotal = 0;
    const walk = (dir: string, prefix: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = lstatSync(full);
        if (st.isSymbolicLink()) throw new Error("symlink in staged restore");
        if (name === STAGED_AT_FILE && prefix === "") continue;
        if (name === "blobs" && prefix === "") {
          if (!st.isDirectory()) throw new Error("bad staged blobs");
          walk(full, "blobs/");
          continue;
        }
        if (prefix === "blobs/" && st.isDirectory() && /^[0-9a-f]{2}$/.test(name)) {
          walk(full, `blobs/${name}/`);
          continue;
        }
        const path = `${prefix}${name}`;
        if (!st.isFile()) throw new Error("unexpected staged entry");
        const cap = path.endsWith(".meta.json")
          ? 4096
          : path.startsWith("blobs/")
            ? MAX_BLOB_BYTES
            : MAX_BACKUP_TOTAL_BYTES;
        if (st.size > cap) throw new Error("staged file too large");
        stagedTotal += st.size;
        if (stagedTotal > MAX_BACKUP_TOTAL_BYTES || stagedPaths.size >= MAX_FILES)
          throw new Error("staged restore too large");
        stagedPaths.add(path);
      }
    };
    walk(pending, "");
    // manifest.json is not staged; rebuild the check from the
    // paths: every blob pair + key hash (meta files are <=4 KB),
    // then the database itself.
    if (!stagedPaths.has("app.db")) throw new Error("no database");
    for (const path of stagedPaths) {
      if (path === "app.db") continue;
      if (!/^blobs\/(?:[0-9a-f]{2}\/)?[0-9a-f]{64}(\.meta\.json)?$/.test(path))
        throw new Error("unexpected file");
      if (!path.endsWith(".meta.json")) {
        const metaPath = `${path}.meta.json`;
        if (!stagedPaths.has(metaPath)) throw new Error("missing meta");
        validateBlobMeta(new Uint8Array(readFileSync(join(pending, metaPath))), path);
      }
    }
    checkDatabaseFile(join(pending, "app.db"));
    // #28 guard at boot too (staged folder could predate staging
    // checks): paid stays paid, credentials/helpers/sessions safe.
    sanitizeStagedRestore(join(pending, "app.db"), dbPath);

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
    try { pruneRestoreSafetyFolders(dbPath); } catch { /* copy kept */ }
    console.log(`[tapone] backup restored — pre-restore safety copy: ${safety}`);
  } catch (err) {
    const rejected = `${dbPath}.restore-rejected-${stamp}`;
    try { renameSync(pending, rejected); } catch { /* keep pending for inspection */ }
    try { pruneRestoreSafetyFolders(dbPath); } catch { /* folders kept */ }
    console.error(
      `[tapone] staged restore was NOT applied (${err instanceof Error ? err.message : err}); current data untouched, staged files kept at ${rejected}`,
    );
  }
}

// ------------------------------------------------- #58 backup parts
// 512MB se bara backup band nahi hoga: data encrypted parts mein
// banta hai (har part <= BACKUP_PART_BYTES, photos alag parts mein,
// blob+meta hamesha ek hi part mein), Admin har part alag download
// karta hai, restore parts ek ek karke upload hote hain aur saaray
// parts aanay par hi stage hota hai. Chup chaap band honay ke bajaye
// scheduled run alert bhejta hai (onAlert) aur parts likhta hai.
export type BackupPartInfo = { index: number; total: number; bytes: number; files: number };
export function planBackupParts(
  entries: { path: string; size: number }[],
  partBytes = BACKUP_PART_BYTES,
): { path: string; size: number }[][] {
  // Group blob + its meta together; app.db first in part 1.
  const groups: { path: string; size: number }[][] = [];
  const byBase = new Map<string, { path: string; size: number }[]>();
  for (const e of entries) {
    if (e.path === "app.db") {
      // #108: database khud part se bari ho to chunk entries mein
      // bant jati hai (app.db.chunk000, chunk001, ...) — har chunk
      // apne part mein, restore par wapas jud jati hai. Pehle DB
      // 512MB se bari ho to koi part restore hi nahi ho sakta tha.
      if (e.size > partBytes) {
        const chunks: { path: string; size: number }[][] = [];
        for (let at = 0, i = 0; at < e.size; at += partBytes, i++)
          chunks.push([{
            path: `app.db.chunk${String(i).padStart(3, "0")}`,
            size: Math.min(partBytes, e.size - at),
          }]);
        groups.unshift(...chunks);
      } else groups.unshift([e]);
      continue;
    }
    const base = e.path.replace(/\.meta\.json$/, "");
    const g = byBase.get(base) ?? [];
    g.push(e); byBase.set(base, g);
  }
  for (const g of byBase.values()) groups.push(g);
  const parts: { path: string; size: number }[][] = [];
  let current: { path: string; size: number }[] = [];
  let currentBytes = 0;
  for (const g of groups) {
    const gBytes = g.reduce((n, e) => n + e.size, 0);
    if (current.length && currentBytes + gBytes > partBytes) {
      parts.push(current); current = []; currentBytes = 0;
    }
    current.push(...g); currentBytes += gBytes;
  }
  if (current.length) parts.push(current);
  if (parts.length > MAX_BACKUP_PARTS)
    throw new Error(`Backup needs ${parts.length} parts — more than the ${MAX_BACKUP_PARTS}-part ceiling. Contact support before backup.`);
  return parts;
}
// Fix19 #1: one download SET = one stable backupId + createdAt.
// Before this, every part download minted a fresh backupId, so the
// parts on the owner's disk never shared an ID and restore could
// never complete. The set starts when Admin asks for parts info
// (status) or downloads the first part; every part of the set
// carries the same ID. The fingerprint is the entry list (photo
// path+size+mtime, database size): if the data changes — a photo
// added/removed/changed, the database grown — the next info/
// download starts a NEW set instead of mixing parts from two
// snapshots. Database mtime is deliberately excluded: downloading
// itself writes last_backup_download_at, and ordinary site writes
// must not break a set the owner is halfway through downloading.
// Admin also passes the ID back explicitly, so a server restart
// between parts does not break the set either.
export type BackupDownloadSet = {
  backupId: string;
  createdAt: string;
  totalBytes: number;
  parts: BackupPartInfo[];
  wholeTooLarge: boolean;
  restoreLimitBytes: number;
};
const BACKUP_SET_TTL_MS = 6 * 60 * 60 * 1000;
const downloadSets = new Map<
  string,
  { fingerprint: string; backupId: string; createdAt: string; expiresAt: number }
>();
export function __resetBackupDownloadSetsForTests(): void {
  downloadSets.clear();
}

function backupSetFromEntries(
  cacheKey: string,
  entries: { path: string; size: number; mtimeMs: number }[],
  walBytes: number,
  partBytes: number,
  restoreLimitBytes: number,
  nowMs: number,
): BackupDownloadSet {
  const sizes = entries.map((e) => ({ path: e.path, size: e.size }));
  const planned = planBackupParts(sizes, partBytes);
  const totalBytes = sizes.reduce((n, e) => n + e.size, 0);
  const fingerprint = createHash("sha256")
    .update(
      entries
        .map((e) => `${e.path}:${e.size}:${e.path === "app.db" ? 0 : Math.round(e.mtimeMs)}`)
        .join("\n"),
    )
    .digest("hex");
  const cached = downloadSets.get(cacheKey);
  let backupId: string;
  let createdAt: string;
  if (cached && cached.fingerprint === fingerprint && cached.expiresAt > nowMs) {
    backupId = cached.backupId;
    createdAt = cached.createdAt;
  } else {
    backupId = newBackupId();
    createdAt = new Date(nowMs).toISOString();
    downloadSets.set(cacheKey, {
      fingerprint,
      backupId,
      createdAt,
      expiresAt: nowMs + BACKUP_SET_TTL_MS,
    });
  }
  // Whole-file estimate: stored ZIP overhead + encryption frames on
  // top of the raw bytes (+ WAL not yet in the main file). Past the
  // restore ceiling the whole file could never be restored, so
  // Admin hides that button and only parts are offered.
  const estimatedWhole = totalBytes + walBytes + entries.length * 256 + 4096;
  return {
    backupId,
    createdAt,
    totalBytes,
    parts: planned.map((files, i) => ({
      index: i + 1, total: planned.length,
      bytes: files.reduce((n, e) => n + e.size, 0), files: files.length,
    })),
    wholeTooLarge: estimatedWhole > restoreLimitBytes,
    restoreLimitBytes,
  };
}

export function backupDownloadSet(
  dbPath: string,
  blobsDir: string,
  opts?: { partBytes?: number; restoreLimitBytes?: number; nowMs?: number },
): BackupDownloadSet {
  const entries = backupEntries(dbPath, blobsDir).map((e) => {
    const st = statSync("bytes" in e ? dbPath : e.filePath);
    return {
      path: e.path,
      size: "bytes" in e ? e.bytes.length : st.size,
      mtimeMs: st.mtimeMs,
    };
  });
  let walBytes = 0;
  for (const suffix of ["-wal", "-shm"]) {
    try { walBytes += statSync(`${dbPath}${suffix}`).size; } catch { /* none */ }
  }
  return backupSetFromEntries(
    `${resolve(dbPath)}|${opts?.partBytes ?? BACKUP_PART_BYTES}`,
    entries,
    walBytes,
    opts?.partBytes ?? BACKUP_PART_BYTES,
    opts?.restoreLimitBytes ?? MAX_BACKUP_BYTES,
    opts?.nowMs ?? Date.now(),
  );
}

export function backupPartsInfo(
  dbCopyPath: string, blobsDir: string, partBytes = BACKUP_PART_BYTES,
  opts?: { restoreLimitBytes?: number; nowMs?: number },
): BackupDownloadSet {
  return backupDownloadSet(dbCopyPath, blobsDir, {
    partBytes,
    restoreLimitBytes: opts?.restoreLimitBytes,
    nowMs: opts?.nowMs,
  });
}
export function newBackupId(): string {
  return `bk_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}_${randomBytes(4).toString("hex")}`;
}
/** Part plan (entry paths per part) for a database path — Admin
 *  status plans from the live DB, the download builds from a
 *  vacuum copy whose size differs; sharing one plan keeps the
 *  part count Admin showed and the manifest total identical. */
export function backupPartPlanPaths(
  dbPath: string, blobsDir: string, partBytes = BACKUP_PART_BYTES,
): string[][] {
  const sizes = backupEntries(dbPath, blobsDir).map((e) => ({
    path: e.path,
    size: "bytes" in e ? e.bytes.length : statSync(e.filePath).size,
  }));
  return planBackupParts(sizes, partBytes).map((part) => part.map((e) => e.path));
}

function* backupPartZipChunks(
  dbCopyPath: string, blobsDir: string, partIndex: number,
  partBytes: number, backupId: string, createdAt: string,
  planPaths?: string[][],
): Generator<Uint8Array> {
  const all = backupEntries(dbCopyPath, blobsDir);
  const sizes = all.map((e) => ({ path: e.path, size: "bytes" in e ? e.bytes.length : statSync(e.filePath).size }));
  const planned = planPaths
    ? planPaths.map((paths) => paths.map((path) => ({ path, size: 0 })))
    : planBackupParts(sizes, partBytes);
  const part = planned[partIndex - 1];
  if (!part) throw new Error("Backup part not found.");
  const wanted = new Set(part.map((e) => e.path));
  const dbEntry = all.find((e) => e.path === "app.db");
  const entries: ZipEntry[] = [];
  for (const e of all) if (wanted.has(e.path)) entries.push(e);
  // #108 chunk entries: app.db file ka wohi hissa (range) jata hai.
  for (const path of wanted) {
    const m = path.match(/^app\.db\.chunk(\d{3})$/);
    if (!m || !dbEntry || !("filePath" in dbEntry)) continue;
    const index = Number(m[1]);
    const dbSize = statSync(dbEntry.filePath).size;
    const start = index * partBytes;
    if (start >= dbSize) throw new Error("Backup part not found.");
    entries.unshift({
      path,
      filePath: dbEntry.filePath,
      start,
      length: Math.min(partBytes, dbSize - start),
    });
  }
  const metas = entries.map(entryMeta);
  const manifest: BackupManifest = {
    format: "tapone-backup", version: 1, createdAt,
    files: entries.map((e, i) => ({ path: e.path, sha256: metas[i]!.sha256, size: metas[i]!.size })),
    part: { backupId, index: partIndex, total: planned.length },
  };
  const tail: ZipEntry[] = [
    { path: "manifest.json", bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
    { path: "README.txt", bytes: new TextEncoder().encode(
      `TapOne backup part ${partIndex} of ${planned.length} (${backupId}).\nRestore: Admin -> Overview -> Database backup -> choose ALL part files together -> Restore. Parts can be uploaded in any order; restore stages only when every part has arrived.\n`) },
  ];
  yield* zipChunks([...entries, ...tail], [...metas, ...tail.map(entryMeta)]);
}
export function streamBackupPartZip(
  dbCopyPath: string, blobsDir: string, partIndex: number,
  opts?: { partBytes?: number; backupId?: string; createdAt?: string; onDone?: () => void; planPaths?: string[][] },
): ReadableStream<Uint8Array> {
  const it = backupPartZipChunks(
    dbCopyPath, blobsDir, partIndex, opts?.partBytes ?? BACKUP_PART_BYTES,
    opts?.backupId ?? newBackupId(), opts?.createdAt ?? new Date().toISOString(),
    opts?.planPaths,
  )[Symbol.iterator]();
  let finished = false;
  const finish = () => { if (!finished) { finished = true; opts?.onDone?.(); } };
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      try {
        const next = it.next();
        if (next.done) { controller.close(); finish(); }
        else controller.enqueue(next.value);
      } catch (err) { controller.error(err); finish(); }
    },
    cancel() { it.return?.(undefined as never); finish(); },
  });
}
export type StagePartResult = {
  complete: boolean; received: number; total: number; backupId: string;
  photos?: number; expiresAt?: number; risk?: RestoreRisk;
};
/** Restore one part (#58). Incomplete = stored, nothing staged.
 *  Last part = assemble + validate + stage like stageRestore. */
export function stageRestorePart(
  uploadedBytes: Uint8Array, dbPath: string, confirmOldRestore = false,
): StagePartResult {
  if (!isEncryptedBackup(uploadedBytes))
    throw new Error("Only an encrypted backup (.zip.enc) can be restored. An old unlocked backup is refused — download a fresh encrypted backup instead.");
  const zipBytes = decryptBackupBytes(uploadedBytes);
  const files = readZip(zipBytes, MAX_BACKUP_BYTES);
  const manifest = validateBackup(files, { allowPartial: true, maxTotalBytes: MAX_BACKUP_BYTES });
  if (!manifest.part) {
    const done = stageRestore(uploadedBytes, dbPath, confirmOldRestore);
    return { complete: true, received: 1, total: 1, backupId: "single", ...done };
  }
  const { backupId, index, total } = manifest.part;
  if (!/^bk_[A-Za-z0-9_-]+$/.test(backupId) || index < 1 || index > total || total > MAX_BACKUP_PARTS)
    throw new Error("Backup file is damaged.");
  const parent = dirname(dbPath);
  const root = join(parent, ".tapone-restore-parts", backupId);
  mkdirSync(join(root, "files", "blobs"), { recursive: true, mode: 0o700 });
  for (const entry of manifest.files) {
    const target = join(root, "files", entry.path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, files.get(entry.path)!, { mode: 0o600 });
  }
  const metaPath = join(root, "parts.json");
  let received: number[] = [];
  try { received = JSON.parse(readFileSync(metaPath, "utf8")).received ?? []; } catch { /* first part */ }
  if (!received.includes(index)) received.push(index);
  received.sort((a, b) => a - b);
  writeFileSync(metaPath, JSON.stringify({ backupId, total, received, createdAt: manifest.createdAt, updatedAt: Date.now() }));
  if (received.length < total)
    return { complete: false, received: received.length, total, backupId };
  // All parts here: assemble staging from disk (bounded memory).
  const filesDir = join(root, "files");
  assembleDbChunks(filesDir);
  if (!existsSync(join(filesDir, "app.db"))) throw new Error("Backup part 1 (database) is missing.");
  checkAssembledBlobPairs(join(filesDir, "blobs"));
  const done = finalizeStagedDir(filesDir, dbPath, manifest, confirmOldRestore);
  rmSync(root, { recursive: true, force: true });
  return { complete: true, received: total, total, backupId, ...done };
}


/** #108: app.db.chunk000... wapas ek app.db mein joro (streaming,
 *  bounded memory). Chunks contiguous na hon to damaged. */
function assembleDbChunks(dir: string): void {
  if (existsSync(join(dir, "app.db"))) return;
  const chunks = readdirSync(dir)
    .filter((n) => /^app\.db\.chunk\d{3}$/.test(n))
    .sort();
  if (!chunks.length) return;
  chunks.forEach((name, i) => {
    if (name !== `app.db.chunk${String(i).padStart(3, "0")}`)
      throw new Error("Backup file is damaged (database part missing).");
  });
  const out = openSync(join(dir, "app.db"), "wx", 0o600);
  try {
    for (const name of chunks) {
      const fd = openSync(join(dir, name), "r");
      try {
        for (;;) {
          const buf = Buffer.alloc(64 * 1024);
          const read = readSync(fd, buf, 0, buf.length, null);
          if (read === 0) break;
          writeSync(out, buf.subarray(0, read));
        }
      } finally { closeSync(fd); }
    }
  } finally { closeSync(out); }
  for (const name of chunks) rmSync(join(dir, name), { force: true });
}

function checkAssembledBlobPairs(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (lstatSync(full).isDirectory()) { checkAssembledBlobPairs(full); continue; }
    if (name.endsWith(".meta.json")) continue;
    const meta = join(dir, `${name}.meta.json`);
    if (!existsSync(meta)) throw new Error("Backup file is damaged (missing photo info).");
    validateBlobMeta(new Uint8Array(readFileSync(meta)), `blobs/${name}`);
  }
}

// ------------------------------------------- #4 streaming restore
// A big restore used to be held in RAM several times over: the
// whole upload, the decrypted ZIP, and a Map with a copy of every
// photo. The Admin restore route now streams the upload to a temp
// file, decrypts frame by frame (64 KB) to a temp ZIP, parses the
// ZIP central directory with small reads, and extracts each entry
// in 64 KB chunks straight to disk, hashing as it goes. Memory
// stays bounded however large the backup is; the only whole-file
// reads left are manifest.json (capped) and 4 KB photo metas.
// The bytes-based stageRestore/stageRestorePart above remain for
// tests/small callers; the server route uses this path.

const RESTORE_CHUNK = 64 * 1024;

/** Stream an upload body to disk with size/idle/total ceilings.
 *  Returns bytes written, null when too large, "timeout" when the
 *  client stalls. The partial file is removed on any refusal. */
export async function saveUploadStreamToFile(
  stream: ReadableStream<Uint8Array> | null,
  destPath: string,
  maxBytes: number,
  opts?: { totalMs?: number; idleMs?: number; onChunk?: (bytes: number) => void },
): Promise<number | null | "timeout"> {
  const totalMs = opts?.totalMs ?? 15 * 60_000;
  const idleMs = opts?.idleMs ?? 30_000;
  const out = createWriteStream(destPath, { flags: "wx", mode: 0o600 });
  const fail = async (result: null | "timeout") => {
    out.destroy();
    rmSync(destPath, { force: true });
    return result;
  };
  if (!stream) {
    out.end();
    return 0;
  }
  const reader = stream.getReader();
  let total = 0;
  const deadline = Date.now() + totalMs;
  try {
    for (;;) {
      const waitMs = Math.min(idleMs, deadline - Date.now());
      if (waitMs <= 0) {
        await reader.cancel().catch(() => {});
        return fail("timeout");
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        reader.read(),
        new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), waitMs);
        }),
      ]);
      clearTimeout(timer);
      if (result === "timeout") {
        await reader.cancel().catch(() => {});
        return fail("timeout");
      }
      if (result.done) break;
      total += result.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return fail(null);
      }
      opts?.onChunk?.(result.value.byteLength);
      if (!out.write(result.value))
        await new Promise<void>((resolve) => out.once("drain", resolve));
    }
    await new Promise<void>((resolve, reject) => {
      out.once("error", reject);
      out.end(() => resolve());
    });
    return total;
  } catch (err) {
    out.destroy();
    rmSync(destPath, { force: true });
    throw err;
  }
}

// Frame decryption mirrors secretCrypto's encrypted-backup format
// (magic + 64 KB AES-256-GCM frames, AAD binds index/final). It is
// re-implemented here only so decryption can stream; the key
// parsing must stay identical to secretCrypto.parseKeyRaw.
const BACKUP_MAGIC_TEXT = "TAPONE-BACKUP-ENC-V1\n";
const BACKUP_FRAME_BYTES = 64 * 1024;
function backupDecryptionKeys(): Buffer[] {
  const parse = (raw: string): Buffer | null => {
    if (!raw) return null;
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
    try {
      const decoded = Buffer.from(raw, "base64");
      if (decoded.length === 32) return decoded;
    } catch { /* passphrase below */ }
    if (raw.length >= 32)
      return createHash("sha256")
        .update(`tapone-secret-encryption-v1:${raw}`)
        .digest();
    return null;
  };
  return [
    parse(process.env.TAPONE_SECRET_ENCRYPTION_KEY?.trim() ?? ""),
    parse(process.env.TAPONE_SECRET_ENCRYPTION_KEY_OLD?.trim() ?? ""),
  ].filter((k): k is Buffer => k !== null);
}

async function decryptBackupFileToZip(
  uploadPath: string,
  zipPath: string,
  onChunk?: (bytes: number) => void,
): Promise<void> {
  const keys = backupDecryptionKeys();
  if (!keys.length)
    throw new Error(
      "This backup is encrypted. Set TAPONE_SECRET_ENCRYPTION_KEY to the same key it was downloaded with, then restore again.",
    );
  const fileSize = statSync(uploadPath).size;
  const magic = Buffer.from(BACKUP_MAGIC_TEXT, "utf8");
  const out = createWriteStream(zipPath, { flags: "wx", mode: 0o600 });
  const writeOut = async (bytes: Uint8Array) => {
    onChunk?.(bytes.length);
    if (!out.write(bytes))
      await new Promise<void>((resolve) => out.once("drain", resolve));
  };
  let buffer: Buffer = Buffer.alloc(0);
  let consumed = 0; // bytes of the upload already processed
  let index = 0;
  let sawFinal = false;
  const processBuffer = async (atEof: boolean) => {
    for (;;) {
      if (index === 0 && consumed === 0) {
        if (buffer.length < magic.length) {
          if (atEof) throw new Error("Only an encrypted backup (.zip.enc) can be restored. An old unlocked backup is refused — download a fresh encrypted backup instead.");
          return;
        }
        if (!buffer.subarray(0, magic.length).equals(magic))
          throw new Error("Only an encrypted backup (.zip.enc) can be restored. An old unlocked backup is refused — download a fresh encrypted backup instead.");
        buffer = buffer.subarray(magic.length);
        consumed += magic.length;
        continue;
      }
      if (sawFinal) {
        if (buffer.length) throw new Error("This encrypted backup is damaged.");
        return;
      }
      if (buffer.length < 32) {
        if (atEof) throw new Error("This encrypted backup is damaged or incomplete.");
        return;
      }
      const len = buffer.readUInt32LE(0);
      if (len > BACKUP_FRAME_BYTES)
        throw new Error("This encrypted backup is damaged or incomplete.");
      if (buffer.length < 32 + len) {
        if (atEof) throw new Error("This encrypted backup is damaged or incomplete.");
        return;
      }
      const frameEnd = consumed + 32 + len;
      const isLast = frameEnd === fileSize;
      const iv = buffer.subarray(4, 16);
      const tag = buffer.subarray(16, 32);
      const ciphertext = buffer.subarray(32, 32 + len);
      let plain: Buffer | null = null;
      let final = false;
      for (const tryFinal of isLast ? [true, false] : [false]) {
        for (const key of keys) {
          try {
            const decipher = createDecipheriv("aes-256-gcm", key, iv);
            decipher.setAAD(
              Buffer.from(`tapone-backup-v1:${index}:${tryFinal ? "final" : "data"}`),
            );
            decipher.setAuthTag(tag);
            plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
            final = tryFinal;
            break;
          } catch { plain = null; }
        }
        if (plain) break;
      }
      if (!plain)
        throw new Error(
          "This encrypted backup cannot be opened — the server key does not match, or the file is damaged.",
        );
      if (final && len !== 0) throw new Error("This encrypted backup is damaged.");
      buffer = buffer.subarray(32 + len);
      consumed = frameEnd;
      index++;
      if (final) sawFinal = true;
      else if (plain.length) await writeOut(plain);
    }
  };
  try {
    for await (const chunk of createReadStream(uploadPath, { highWaterMark: RESTORE_CHUNK })) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk as Buffer]) : (chunk as Buffer);
      await processBuffer(false);
    }
    await processBuffer(true);
    if (!sawFinal) throw new Error("This encrypted backup is damaged or incomplete.");
    await new Promise<void>((resolve, reject) => {
      out.once("error", reject);
      out.end(() => resolve());
    });
  } catch (err) {
    out.destroy();
    rmSync(zipPath, { force: true });
    throw err;
  }
}

type ZipFileEntry = {
  path: string;
  method: number;
  crc: number;
  packedSize: number;
  size: number;
  dataAt: number;
};

/** Parse + validate a ZIP central directory from disk with small
 *  reads (same rules as readZip, without loading entry bytes). */
function parseZipFile(zipPath: string, maxBytes = MAX_BACKUP_BYTES): ZipFileEntry[] {
  const fileSize = statSync(zipPath).size;
  if (fileSize > maxBytes) throw new Error("Backup file is too large.");
  const fd = openSync(zipPath, "r");
  try {
    const damaged = () => new Error("Backup file is damaged.");
    const readAt = (at: number, len: number): Buffer => {
      if (!Number.isSafeInteger(at) || at < 0 || at + len > fileSize) throw damaged();
      const buf = Buffer.alloc(len);
      let got = 0;
      while (got < len) {
        const n = readSync(fd, buf, got, len - got, at + got);
        if (n === 0) throw damaged();
        got += n;
      }
      return buf;
    };
    const tailLen = Math.min(fileSize, 65557);
    const tail = readAt(fileSize - tailLen, tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocd = fileSize - tailLen + i; break; }
    }
    if (eocd < 0) throw new Error("This is not a TapOne backup file.");
    const eocdBuf = readAt(eocd, 22);
    if (eocd + 22 + eocdBuf.readUInt16LE(20) !== fileSize) throw damaged();
    if (eocdBuf.readUInt16LE(4) !== 0 || eocdBuf.readUInt16LE(6) !== 0) throw damaged();
    let count = eocdBuf.readUInt16LE(10);
    let centralSize = eocdBuf.readUInt32LE(12);
    let at = eocdBuf.readUInt32LE(16);
    if (count === 0xffff || centralSize === 0xffffffff || at === 0xffffffff) {
      const locator = readAt(eocd - 20, 20);
      if (locator.readUInt32LE(0) !== 0x07064b50) throw damaged();
      const zip64At = Number(locator.readBigUInt64LE(8));
      const zip64 = readAt(zip64At, 56);
      if (zip64.readUInt32LE(0) !== 0x06064b50) throw damaged();
      count = Number(zip64.readBigUInt64LE(32));
      centralSize = Number(zip64.readBigUInt64LE(40));
      at = Number(zip64.readBigUInt64LE(48));
    }
    if (!Number.isSafeInteger(count) || count > MAX_FILES)
      throw new Error("Backup has too many files.");
    if (
      !Number.isSafeInteger(centralSize) ||
      centralSize > count * (46 + MAX_PATH_BYTES + 64) ||
      !Number.isSafeInteger(at) ||
      at + centralSize > eocd
    )
      throw damaged();
    const centralStart = at;
    const entries: ZipFileEntry[] = [];
    const seen = new Set<string>();
    const ranges: [number, number][] = [];
    let total = 0;
    let totalPacked = 0;
    for (let n = 0; n < count; n++) {
      const head = readAt(at, 46);
      if (head.readUInt32LE(0) !== 0x02014b50) throw damaged();
      const flags = head.readUInt16LE(8);
      const method = head.readUInt16LE(10);
      const crc = head.readUInt32LE(16);
      let packedSize = head.readUInt32LE(20);
      let size = head.readUInt32LE(24);
      const nameLen = head.readUInt16LE(28);
      const extraLen = head.readUInt16LE(30);
      const commentLen = head.readUInt16LE(32);
      let localAt = head.readUInt32LE(42);
      if (
        flags & 0x0009 ||
        nameLen === 0 || nameLen > MAX_PATH_BYTES ||
        extraLen > 64 || commentLen > 256 ||
        head.readUInt16LE(34) !== 0
      )
        throw damaged();
      const nameExtra = readAt(at + 46, nameLen + extraLen + commentLen);
      const path = nameExtra.subarray(0, nameLen).toString("utf8");
      if (size === 0xffffffff || packedSize === 0xffffffff || localAt === 0xffffffff) {
        let extraAt = nameLen;
        const extraEnd = nameLen + extraLen;
        let values: number[] | null = null;
        while (extraAt + 4 <= extraEnd) {
          const id = nameExtra.readUInt16LE(extraAt);
          const len = nameExtra.readUInt16LE(extraAt + 2);
          if (extraAt + 4 + len > extraEnd) throw damaged();
          if (id === 0x0001) {
            values = [];
            for (let i = 0; i + 8 <= len; i += 8)
              values.push(Number(nameExtra.readBigUInt64LE(extraAt + 4 + i)));
          }
          extraAt += 4 + len;
        }
        if (!values) throw damaged();
        if (size === 0xffffffff) size = values.shift() ?? NaN;
        if (packedSize === 0xffffffff) packedSize = values.shift() ?? NaN;
        if (localAt === 0xffffffff) localAt = values.shift() ?? NaN;
        if (![size, packedSize, localAt].every(Number.isSafeInteger)) throw damaged();
      }
      if (path.startsWith("/") || path.split("/").includes("..") || path.includes("\\") || seen.has(path))
        throw damaged();
      seen.add(path);
      const perFileCap =
        path === "manifest.json" ? MAX_MANIFEST_BYTES
        : path === "README.txt" ? MAX_README_BYTES
        : path.endsWith(".meta.json") ? 4096
        : path.startsWith("blobs/") ? MAX_BLOB_BYTES
        : MAX_BACKUP_BYTES;
      if (size > perFileCap || packedSize > perFileCap)
        throw new Error("Backup file is too large.");
      total += size;
      totalPacked += packedSize;
      if (total > maxBytes || totalPacked > maxBytes)
        throw new Error("Backup file is too large.");
      const local = readAt(localAt, 30);
      if (local.readUInt32LE(0) !== 0x04034b50) throw damaged();
      const localNameLen = local.readUInt16LE(26);
      const localExtraLen = local.readUInt16LE(28);
      if (localExtraLen > 64) throw damaged();
      const localName = readAt(localAt + 30, localNameLen).toString("utf8");
      const dataAt = localAt + 30 + localNameLen + localExtraLen;
      if (
        localName !== path ||
        local.readUInt16LE(6) !== flags ||
        local.readUInt16LE(8) !== method ||
        local.readUInt32LE(14) !== crc ||
        dataAt + packedSize > centralStart
      )
        throw damaged();
      ranges.push([localAt, dataAt + packedSize]);
      entries.push({ path, method, crc, packedSize, size, dataAt });
      at += 46 + nameLen + extraLen + commentLen;
    }
    if (at !== centralStart + centralSize) throw damaged();
    ranges.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ranges.length; i++)
      if (ranges[i]![0] < ranges[i - 1]![1]) throw damaged();
    return entries;
  } finally {
    closeSync(fd);
  }
}

/** Extract one entry in 64 KB chunks, verifying size/CRC/SHA-256
 *  as it streams. destPath null = collect in memory (manifest
 *  only, already size-capped by the central-directory check). */
async function extractZipEntry(
  zipPath: string,
  entry: ZipFileEntry,
  destPath: string | null,
  onChunk?: (bytes: number) => void,
): Promise<{ size: number; sha256: string; bytes?: Uint8Array }> {
  const hash = createHash("sha256");
  let crc = 0xffffffff;
  let size = 0;
  const collected: Buffer[] = [];
  const meter = new Transform({
    transform(chunk: Buffer, _enc, callback) {
      size += chunk.length;
      if (size > entry.size) {
        callback(new Error("Backup file is damaged."));
        return;
      }
      hash.update(chunk);
      crc = crc32Update(crc, chunk);
      onChunk?.(chunk.length);
      if (!destPath) collected.push(chunk);
      callback(null, chunk);
    },
  });
  const source = entry.packedSize === 0
    ? null
    : createReadStream(zipPath, {
        start: entry.dataAt,
        end: entry.dataAt + entry.packedSize - 1,
        highWaterMark: RESTORE_CHUNK,
      });
  const sink = destPath
    ? createWriteStream(destPath, { flags: "wx", mode: 0o600 })
    : new Transform({ transform(_c, _e, cb) { cb(); } });
  try {
    if (entry.method === 0) {
      if (entry.packedSize !== entry.size) throw new Error("Backup file is damaged.");
      if (source) await pipeline(source, meter, sink);
      else await pipeline(meter, sink);
    } else if (entry.method === 8) {
      if (!source) throw new Error("Backup file is damaged.");
      await pipeline(source, createInflateRaw(), meter, sink);
    } else throw new Error("Backup file is damaged.");
  } catch (err) {
    if (destPath) rmSync(destPath, { force: true });
    if (err instanceof Error && err.message.includes("damaged")) throw err;
    throw new Error("Backup file is damaged.");
  }
  if (size !== entry.size || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) {
    if (destPath) rmSync(destPath, { force: true });
    throw new Error("Backup file is damaged.");
  }
  return {
    size,
    sha256: hash.digest("hex"),
    bytes: destPath ? undefined : new Uint8Array(Buffer.concat(collected)),
  };
}

function validateManifestShape(
  manifest: BackupManifest,
  opts: { allowPartial: boolean; maxTotalBytes: number },
): Set<string> {
  if (
    manifest.format !== "tapone-backup" ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.files) ||
    manifest.files.length === 0 ||
    manifest.files.length > MAX_FILES ||
    typeof manifest.createdAt !== "string" ||
    !Number.isFinite(Date.parse(manifest.createdAt))
  )
    throw new Error("This is not a TapOne backup file.");
  const listed = new Set<string>();
  let manifestTotal = 0;
  for (const entry of manifest.files) {
    if (
      !entry ||
      typeof entry.path !== "string" ||
      typeof entry.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(entry.sha256) ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 0
    )
      throw new Error("Backup file is damaged.");
    manifestTotal += entry.size;
    if (manifestTotal > opts.maxTotalBytes)
      throw new Error("Backup file is too large.");
    const okPath =
      entry.path === "app.db" ||
      /^app\.db\.chunk\d{3}$/.test(entry.path) ||
      /^blobs\/[0-9a-f]{64}(\.meta\.json)?$/.test(entry.path);
    if (!okPath || listed.has(entry.path))
      throw new Error("Backup file is damaged.");
    listed.add(entry.path);
  }
  if (!listed.has("app.db") && !listed.has("app.db.chunk000") && !opts.allowPartial)
    throw new Error("Backup file is damaged.");
  for (const path of listed) {
    if (!path.startsWith("blobs/")) continue;
    if (path.endsWith(".meta.json")) {
      if (!listed.has(path.slice(0, -".meta.json".length)))
        throw new Error("Backup file is damaged.");
    } else if (!listed.has(`${path}.meta.json`)) {
      throw new Error("Backup file is damaged.");
    }
  }
  return listed;
}

/**
 * Streaming restore of one uploaded file (whole backup or one
 * part): decrypt + validate + extract chunk by chunk, stage on
 * disk. Same contract as stageRestorePart, bounded memory.
 */
export async function stageRestorePartFile(
  uploadPath: string,
  dbPath: string,
  confirmOldRestore = false,
  opts?: { onChunk?: (bytes: number) => void },
): Promise<StagePartResult> {
  const zipPath = `${uploadPath}.zip.tmp`;
  rmSync(zipPath, { force: true });
  try {
    await decryptBackupFileToZip(uploadPath, zipPath, opts?.onChunk);
    const entries = parseZipFile(zipPath, MAX_BACKUP_BYTES);
    const byPath = new Map(entries.map((e) => [e.path, e]));
    const manifestEntry = byPath.get("manifest.json");
    if (!manifestEntry) throw new Error("This is not a TapOne backup file.");
    const manifestBytes = (await extractZipEntry(zipPath, manifestEntry, null)).bytes!;
    let manifest: BackupManifest;
    try {
      manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as BackupManifest;
    } catch {
      throw new Error("Backup file is damaged.");
    }
    const listed = validateManifestShape(manifest, {
      allowPartial: true,
      maxTotalBytes: MAX_BACKUP_BYTES,
    });
    for (const entry of entries) {
      if (entry.path !== "manifest.json" && entry.path !== "README.txt" && !listed.has(entry.path))
        throw new Error("Backup file is damaged.");
    }
    for (const path of listed)
      if (!byPath.has(path)) throw new Error("Backup file is damaged.");
    assertStagedDiskSpace(dbPath, manifest.files.reduce((n, f) => n + f.size, 0));

    const extractAll = async (targetDir: string) => {
      mkdirSync(join(targetDir, "blobs"), { recursive: true, mode: 0o700 });
      for (const file of manifest.files) {
        const target = join(targetDir, file.path);
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        // Extract to a temp name, rename only after the checksum
        // passes — a corrupt part never leaves a half file that a
        // later assembly could mistake for a good photo.
        const tmpTarget = `${target}.tmp-${randomBytes(4).toString("hex")}`;
        const got = await extractZipEntry(zipPath, byPath.get(file.path)!, tmpTarget, opts?.onChunk);
        if (got.size !== file.size || got.sha256 !== file.sha256) {
          rmSync(tmpTarget, { force: true });
          throw new Error("Backup file is damaged (checksum mismatch).");
        }
        renameSync(tmpTarget, target);
      }
      // Photo metas (<=4 KB each) checked from disk.
      for (const file of manifest.files) {
        if (file.path.startsWith("blobs/") && !file.path.endsWith(".meta.json"))
          validateBlobMeta(
            new Uint8Array(readFileSync(join(targetDir, `${file.path}.meta.json`))),
            file.path,
          );
      }
    };

    if (!manifest.part) {
      if (!listed.has("app.db")) throw new Error("This is not a TapOne backup file.");
      const staging = join(
        dirname(dbPath),
        `.tapone-restore-${randomBytes(6).toString("hex")}`,
      );
      try {
        await extractAll(staging);
        assembleDbChunks(staging);
        const done = finalizeStagedDir(staging, dbPath, manifest, confirmOldRestore);
        return { complete: true, received: 1, total: 1, backupId: "single", ...done };
      } catch (err) {
        rmSync(staging, { recursive: true, force: true });
        throw err;
      }
    }

    const { backupId, index, total } = manifest.part;
    if (!/^bk_[A-Za-z0-9_-]+$/.test(backupId) || index < 1 || index > total || total > MAX_BACKUP_PARTS)
      throw new Error("Backup file is damaged.");
    const root = join(dirname(dbPath), ".tapone-restore-parts", backupId);
    const metaPath = join(root, "parts.json");
    let received: number[] = [];
    try {
      const saved = JSON.parse(readFileSync(metaPath, "utf8")) as {
        received?: number[]; total?: number;
      };
      if (saved.total !== undefined && saved.total !== total)
        throw new Error("Backup file is damaged.");
      received = saved.received ?? [];
    } catch (err) {
      if (err instanceof Error && err.message.includes("damaged")) throw err;
      /* first part */
    }
    await extractAll(join(root, "files"));
    if (!received.includes(index)) received.push(index);
    received.sort((a, b) => a - b);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    writeFileSync(metaPath, JSON.stringify({ backupId, total, received, createdAt: manifest.createdAt, updatedAt: Date.now() }));
    if (received.length < total)
      return { complete: false, received: received.length, total, backupId };
    const filesDir = join(root, "files");
    assembleDbChunks(filesDir);
    if (!existsSync(join(filesDir, "app.db")))
      throw new Error("Backup part 1 (database) is missing.");
    checkAssembledBlobPairs(join(filesDir, "blobs"));
    const done = finalizeStagedDir(filesDir, dbPath, manifest, confirmOldRestore);
    rmSync(root, { recursive: true, force: true });
    return { complete: true, received: total, total, backupId, ...done };
  } finally {
    rmSync(zipPath, { force: true });
  }
}

// ------------------------------------------------- #59 server usage
// FadeHost free plan chhota hai: Admin mein disk/DB/photos usage aur
// had qareeb honay par warning, taake owner waqt par paid server le.
// Koi paid cheez auto nahi hoti — sirf warning.
export type ServerUsage = {
  dbBytes: number; walBytes: number; blobsBytes: number; backupBytes: number;
  diskFreeBytes: number | null; diskTotalBytes: number | null;
  warning: "ok" | "near" | "critical"; message: string;
};
export function diskQuotaBytes(): number | null {
  const n = Number(process.env.TAPONE_DISK_QUOTA_BYTES ?? "");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}
export function usageWarning(args: {
  dataBytes: number; diskFreeBytes: number | null; diskTotalBytes: number | null;
  quotaBytes?: number | null;
}): { warning: "ok" | "near" | "critical"; message: string } {
  // Fix1031 #20: warning asal hadd ke qareeb sach bole. Pehle
  // 400MB/2GB data par hi "free-plan limit qareeb" keh deta tha
  // chahe disk par bohat jagah ho, aur host disk ke % ko app ki
  // quota samajhta tha. Ab: quota env (TAPONE_DISK_QUOTA_BYTES)
  // set ho to usi ka 80%/90%; warna asal free bytes — critical
  // 500MB se kam, near jab free jagah maujooda data ki ek aur
  // copy (backup/restore) se bhi kam reh jaye. Disk parhi hi na
  // ja sake to "ok" jhoot nahi: near + sachhi wajah.
  const quota = args.quotaBytes ?? null;
  if (quota) {
    const usedPct = args.dataBytes / quota;
    if (usedPct >= 0.9)
      return { warning: "critical", message: "Server space is almost full. Download backup parts now and move to a bigger (paid) server soon — the disk quota is nearly used up." };
    if (usedPct >= 0.8)
      return { warning: "near", message: "Server space is getting close to the disk quota. Plan a bigger (paid) server before space ends." };
  }
  if (args.diskFreeBytes != null) {
    if (args.diskFreeBytes < 500 * 1024 * 1024)
      return { warning: "critical", message: "Server space is almost full. Download backup parts now and move to a bigger (paid) server soon — free disk space is nearly gone." };
    if (args.dataBytes > 0 && args.diskFreeBytes < args.dataBytes)
      return { warning: "near", message: "Server space is getting close: free disk space is less than the site data itself, so a full backup copy may not fit. Plan a bigger (paid) server before space ends." };
    return { warning: "ok", message: "Server space is fine for now." };
  }
  if (quota) return { warning: "ok", message: "Server space is fine for now." };
  return { warning: "near", message: "Server space could not be checked on this host, so there is no honest ok. Check the host disk usage; set TAPONE_DISK_QUOTA_BYTES if the host gives a quota." };
}
// Fix1031 #21: health check ke hisse — disk/email/backup band ho
// to degraded, "ok" jhoot nahi. Core (database/website/migration)
// alag hai; degraded par site band nahi hoti (server.ts 200 deta
// hai, status "degraded").
export function healthParts(args: {
  diskFreeBytes: number | null;
  dataBytes: number;
  quotaBytes?: number | null;
  emailConfigured: boolean;
  backupConfigured: boolean;
  backupStale: boolean;
}): { disk: "ok" | "degraded"; email: "ok" | "degraded"; backup: "ok" | "degraded" } {
  const diskWarning = usageWarning({
    dataBytes: args.dataBytes,
    diskFreeBytes: args.diskFreeBytes,
    diskTotalBytes: null,
    quotaBytes: args.quotaBytes ?? null,
  }).warning;
  return {
    // "near" sirf warning hai; degraded tab jab asal mein band/
    // critical ho ya check hi na ho saka ho.
    disk:
      diskWarning === "critical" ||
      (args.diskFreeBytes == null && !args.quotaBytes)
        ? "degraded"
        : "ok",
    email: args.emailConfigured ? "ok" : "degraded",
    backup: args.backupConfigured && !args.backupStale ? "ok" : "degraded",
  };
}
export function serverUsage(dbPath: string, blobsDir: string): ServerUsage {
  const size = (p: string) => { try { return statSync(p).size; } catch { return 0; } };
  const dbBytes = size(dbPath);
  const walBytes = size(`${dbPath}-wal`) + size(`${dbPath}-shm`);
  const blobsBytes = directoryBytes(blobsDir);
  const backupBytes = directoryBytes(scheduledBackupDir(dbPath));
  let diskFreeBytes: number | null = null;
  let diskTotalBytes: number | null = null;
  try {
    const fs = statfsSync(dirname(dbPath));
    diskFreeBytes = Number(fs.bavail) * Number(fs.bsize);
    diskTotalBytes = Number(fs.blocks) * Number(fs.bsize);
  } catch { /* statfs unavailable */ }
  const { warning, message } = usageWarning({
    // Backups bhi usi disk par hain — unhein ginna sach hai.
    dataBytes: dbBytes + walBytes + blobsBytes + backupBytes,
    diskFreeBytes, diskTotalBytes, quotaBytes: diskQuotaBytes(),
  });
  return { dbBytes, walBytes, blobsBytes, backupBytes, diskFreeBytes, diskTotalBytes, warning, message };
}
