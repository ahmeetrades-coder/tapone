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
  chmodSync,
  closeSync,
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
import { inflateRawSync } from "node:zlib";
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
export const MAX_BACKUP_PARTS = 64;
export const MAX_BACKUP_FILES = 200_000;
const MAX_FILES = MAX_BACKUP_FILES;
const MAX_BLOB_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const MAX_README_BYTES = 64 * 1024;
const MAX_PATH_BYTES = 128;
export const SCHEDULED_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const SCHEDULED_BACKUP_KEEP = 7;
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

export function makeZip(files: { path: string; bytes: Uint8Array }[]): Uint8Array {
  // ZIP64 (audit fix #11): the plain format caps at 65,535 files and
  // 4 GB offsets/sizes — with a blob + meta per photo, a busy site
  // crosses the file count and the old writer silently produced a
  // corrupt backup. ZIP64 extra fields / end records are written
  // only where a value no longer fits, so small backups stay plain.
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.path);
    const crc = crc32(file.bytes);
    const size64 = file.bytes.length >= 0xffffffff;
    const offset64 = offset >= 0xffffffff;
    const version = size64 || offset64 ? 45 : 20;
    const localExtra = size64 ? zip64Extra([file.bytes.length, file.bytes.length]) : new Uint8Array(0);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, version, true);
    local.setUint16(8, 0, true); // store, no compression
    local.setUint32(14, crc, true);
    local.setUint32(18, size64 ? 0xffffffff : file.bytes.length, true);
    local.setUint32(22, size64 ? 0xffffffff : file.bytes.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, localExtra.length, true);
    chunks.push(new Uint8Array(local.buffer), name, localExtra, file.bytes);

    const centralValues: number[] = [];
    if (size64) centralValues.push(file.bytes.length, file.bytes.length);
    if (offset64) centralValues.push(offset);
    const centralExtra = centralValues.length ? zip64Extra(centralValues) : new Uint8Array(0);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, version, true);
    dir.setUint16(6, version, true);
    dir.setUint32(16, crc, true);
    dir.setUint32(20, size64 ? 0xffffffff : file.bytes.length, true);
    dir.setUint32(24, size64 ? 0xffffffff : file.bytes.length, true);
    dir.setUint16(28, name.length, true);
    dir.setUint16(30, centralExtra.length, true);
    dir.setUint32(42, offset64 ? 0xffffffff : offset, true);
    central.push(new Uint8Array(dir.buffer), name, centralExtra);
    offset += 30 + name.length + localExtra.length + file.bytes.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const tail: Uint8Array[] = [];
  if (files.length >= 0xffff || centralSize >= 0xffffffff || offset >= 0xffffffff) {
    const zip64End = new DataView(new ArrayBuffer(56));
    zip64End.setUint32(0, 0x06064b50, true);
    zip64End.setBigUint64(4, 44n, true);
    zip64End.setUint16(12, 45, true);
    zip64End.setUint16(14, 45, true);
    zip64End.setBigUint64(24, BigInt(files.length), true);
    zip64End.setBigUint64(32, BigInt(files.length), true);
    zip64End.setBigUint64(40, BigInt(centralSize), true);
    zip64End.setBigUint64(48, BigInt(offset), true);
    const locator = new DataView(new ArrayBuffer(20));
    locator.setUint32(0, 0x07064b50, true);
    locator.setBigUint64(8, BigInt(offset + centralSize), true);
    locator.setUint32(16, 1, true);
    tail.push(new Uint8Array(zip64End.buffer), new Uint8Array(locator.buffer));
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Math.min(files.length, 0xffff), true);
  end.setUint16(10, Math.min(files.length, 0xffff), true);
  end.setUint32(12, Math.min(centralSize, 0xffffffff), true);
  end.setUint32(16, Math.min(offset, 0xffffffff), true);
  tail.push(new Uint8Array(end.buffer));
  const all = [...chunks, ...central, ...tail];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of all) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

// Streaming ZIP writer (#22): the backup download used to hold the
// whole database + every photo + the finished ZIP in memory at
// once (twice over). Entries here are files on disk (or small
// in-memory texts); each file is read in 64 KB chunks — once to
// hash/CRC/size it for the manifest + local header, once to write
// it — so memory stays bounded however big the site grows.
type ZipEntry =
  | { path: string; filePath: string }
  | { path: string; bytes: Uint8Array };

const ZIP_CHUNK = 64 * 1024;

function* fileChunks(filePath: string): Generator<Uint8Array> {
  const fd = openSync(filePath, "r");
  try {
    for (;;) {
      const buf = new Uint8Array(ZIP_CHUNK);
      const read = readSync(fd, buf, 0, ZIP_CHUNK, null);
      if (read === 0) break;
      yield read === ZIP_CHUNK ? buf : buf.subarray(0, read);
    }
  } finally {
    closeSync(fd);
  }
}

function entryMeta(entry: ZipEntry): { size: number; crc: number; sha256: string } {
  const hash = createHash("sha256");
  let crc = 0xffffffff;
  let size = 0;
  const chunks = "bytes" in entry ? [entry.bytes] : fileChunks(entry.filePath);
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
    else yield* fileChunks(entry.filePath);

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
  if (!manifestBytes || (!dbBytes && !opts?.allowPartial))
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
      /^blobs\/[0-9a-f]{64}(\.meta\.json)?$/.test(entry.path);
    if (!okPath || listed.has(entry.path))
      throw new Error("Backup file is damaged.");
    listed.add(entry.path);
    const bytes = files.get(entry.path);
    if (!bytes || bytes.length !== entry.size || sha256(bytes) !== entry.sha256)
      throw new Error("Backup file is damaged (checksum mismatch).");
  }
  if (!listed.has("app.db") && !opts?.allowPartial) throw new Error("Backup file is damaged.");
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

const SCHEDULED_NAME = /^tapone-backup-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.zip\.enc$/;

function listScheduledBackups(dir: string): { path: string; size: number; mtimeMs: number }[] {
  if (!existsSync(dir)) return [];
  const out: { path: string; size: number; mtimeMs: number }[] = [];
  for (const name of readdirSync(dir)) {
    if (!SCHEDULED_NAME.test(name)) continue;
    const path = join(dir, name);
    const st = lstatSync(path);
    if (!st.isFile() || st.isSymbolicLink()) continue;
    out.push({ path, size: st.size, mtimeMs: st.mtimeMs });
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function pruneScheduledBackups(
  dir: string,
  keep = SCHEDULED_BACKUP_KEEP,
  maxTotalBytes = SCHEDULED_BACKUP_MAX_TOTAL_BYTES,
): number {
  const files = listScheduledBackups(dir);
  let removed = 0;
  let total = 0;
  files.forEach((file, index) => {
    total += file.size;
    // Always keep the newest copy, even if it alone is huge.
    if (index > 0 && (index >= keep || total > maxTotalBytes)) {
      rmSync(file.path, { force: true });
      removed++;
    }
  });
  return removed;
}

export type ScheduledBackupStatus = {
  configuredOffsiteDir: boolean;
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
};

export function getScheduledBackupStatus(dbPath: string): ScheduledBackupStatus {
  const files = listScheduledBackups(scheduledBackupDir(dbPath));
  const configured = Boolean(process.env.TAPONE_BACKUP_DIR?.trim());
  const latestMs = files[0]?.mtimeMs ?? null;
  return {
    configuredOffsiteDir: configured,
    encryptionConfigured: secretEncryptionConfigured(),
    count: files.length,
    totalBytes: files.reduce((n, f) => n + f.size, 0),
    latestAt: latestMs ? new Date(latestMs).toISOString() : null,
    latestBytes: files[0]?.size ?? 0,
    keep: SCHEDULED_BACKUP_KEEP,
    intervalHours: SCHEDULED_BACKUP_INTERVAL_MS / 3_600_000,
    storage: configured ? "configured-folder" : "same-server",
    stale:
      latestMs !== null &&
      Date.now() - latestMs > SCHEDULED_BACKUP_INTERVAL_MS * 2,
    nextExpectedAt: latestMs
      ? new Date(latestMs + SCHEDULED_BACKUP_INTERVAL_MS).toISOString()
      : null,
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
  | { status: "created"; path: string; bytes: number; pruned: number }
  | { status: "created-parts"; paths: string[]; bytes: number; parts: number; pruned: number }
  | { status: "skipped-no-key" | "skipped-running" | "skipped-too-large"; bytes?: number };

export async function runScheduledBackup(options: {
  dbPath: string;
  blobsDir: string;
  backupDir?: string;
  now?: Date;
  partBytes?: number;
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
  const needsParts = estimated > MAX_BACKUP_BYTES;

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
      await options.onAlert?.(`Backup is now larger than 512 MB (${estimated} bytes), so it was saved in ${info.parts.length} encrypted parts instead of stopping. Download every part from Admin -> Overview -> Database backup and keep them together; restore needs all parts.`);
      const paths: string[] = [];
      let totalWritten = 0;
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
      const pruned = pruneScheduledBackups(dir);
      return { status: "created-parts", paths, bytes: totalWritten, parts: paths.length, pruned };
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
        if (bytes > MAX_BACKUP_BYTES + 1024 * 1024)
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
    return { status: "created", path: finalPath, bytes, pruned };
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
  const latest = listScheduledBackups(scheduledBackupDir(options.dbPath))[0];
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
/** Mutates the STAGED backup DB in place before it goes live. */
export function sanitizeStagedRestore(stagedDbPath: string, currentDbPath: string): void {
  const staged = new Database(stagedDbPath);
  try {
    staged.exec("BEGIN IMMEDIATE");
    try {
      // No session from the backup ever works after restore.
      if (tableExists(staged, "sessions")) staged.exec("DELETE FROM sessions");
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
            for (const r of rows)
              staged.query(
                "INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
              ).run(r.key, r.value);
          }
          // Helpers deleted/disabled since the backup stay gone.
          if (tableExists(staged, "admin_helpers")) {
            if (tableExists(cur, "admin_helpers")) {
              const current = new Map(
                (cur.query("SELECT username, active FROM admin_helpers").all() as { username: string; active: number }[])
                  .map((r) => [r.username.toLowerCase(), r.active]),
              );
              const stagedHelpers = staged.query("SELECT id, username FROM admin_helpers").all() as { id: number; username: string }[];
              for (const h of stagedHelpers) {
                const active = current.get(h.username.toLowerCase());
                if (active === undefined)
                  staged.query("DELETE FROM admin_helpers WHERE id=?").run(h.id);
                else if (active !== 1)
                  staged.query("UPDATE admin_helpers SET active=0 WHERE id=?").run(h.id);
              }
            } else {
              staged.exec("DELETE FROM admin_helpers");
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
  const stagedBytes = manifest.files.reduce((n, f) => n + f.size, 0);
  try {
    const fs = statfsSync(parent);
    const free = Number(fs.bavail) * Number(fs.bsize);
    if (Number.isFinite(free) && free < stagedBytes + 64 * 1024 * 1024)
      throw new Error("Not enough free disk space to stage this restore.");
  } catch (err) {
    if (err instanceof Error && err.message.includes("free disk")) throw err;
    /* statfs unavailable: the byte ceilings above still apply */
  }
  const staging = join(parent, `.tapone-restore-${randomBytes(6).toString("hex")}`);
  mkdirSync(join(staging, "blobs"), { recursive: true, mode: 0o700 });
  try {
    for (const entry of manifest.files) {
      const target = join(staging, entry.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, files.get(entry.path)!, { mode: 0o600 });
    }
    checkDatabaseFile(join(staging, "app.db"));
    // #28 double-pay / old-money warning: an old backup that
    // would revive paid withdrawals as pending, or that predates
    // current money activity, needs explicit owner confirmation.
    // Even then, sanitizeStagedRestore at boot keeps paid
    // withdrawals paid and current credentials/helpers in force.
    const risk = restoreRiskSummary(join(staging, "app.db"), dbPath, manifest.createdAt);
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
      join(staging, STAGED_AT_FILE),
      JSON.stringify({ stagedAt, expiresAt: stagedAt + RESTORE_EXPIRY_MS }),
    );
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
    expiresAt: Date.now() + RESTORE_EXPIRY_MS,
    risk: restoreRiskSummary(join(`${dbPath}${RESTORE_PENDING_SUFFIX}`, "app.db"), dbPath, manifest.createdAt),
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
    const files = new Map<string, Uint8Array>();
    // #68 staged-folder ceilings: count/bytes/per-file are checked
    // from stat BEFORE reading, symlinks are refused, and only the
    // exact staged shape (app.db + blobs/) is accepted.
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
            : MAX_BACKUP_BYTES;
        if (st.size > cap) throw new Error("staged file too large");
        stagedTotal += st.size;
        if (stagedTotal > MAX_BACKUP_TOTAL_BYTES || files.size >= MAX_FILES)
          throw new Error("staged restore too large");
        files.set(path, new Uint8Array(readFileSync(full)));
      }
    };
    walk(pending, "");
    // manifest.json is not staged; rebuild the check from the files:
    // every blob pair + key hash, then the database itself.
    const dbBytes = files.get("app.db");
    if (!dbBytes) throw new Error("no database");
    for (const [path, bytes] of files) {
      if (path === "app.db") continue;
      if (!/^blobs\/(?:[0-9a-f]{2}\/)?[0-9a-f]{64}(\.meta\.json)?$/.test(path))
        throw new Error("unexpected file");
      if (!path.endsWith(".meta.json")) {
        const meta = files.get(`${path}.meta.json`);
        if (!meta) throw new Error("missing meta");
        validateBlobMeta(meta, path);
        void bytes;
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
    if (e.path === "app.db") { groups.unshift([e]); continue; }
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
function backupEntrySizes(dbCopyPath: string, blobsDir: string) {
  return backupEntries(dbCopyPath, blobsDir).map((e) => ({
    path: e.path,
    size: "bytes" in e ? e.bytes.length : statSync(e.filePath).size,
  }));
}
export function backupPartsInfo(
  dbCopyPath: string, blobsDir: string, partBytes = BACKUP_PART_BYTES,
): { totalBytes: number; parts: BackupPartInfo[] } {
  const sizes = backupEntrySizes(dbCopyPath, blobsDir);
  const planned = planBackupParts(sizes, partBytes);
  return {
    totalBytes: sizes.reduce((n, e) => n + e.size, 0),
    parts: planned.map((files, i) => ({
      index: i + 1, total: planned.length,
      bytes: files.reduce((n, e) => n + e.size, 0), files: files.length,
    })),
  };
}
export function newBackupId(): string {
  return `bk_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}_${randomBytes(4).toString("hex")}`;
}
function* backupPartZipChunks(
  dbCopyPath: string, blobsDir: string, partIndex: number,
  partBytes: number, backupId: string, createdAt: string,
): Generator<Uint8Array> {
  const all = backupEntries(dbCopyPath, blobsDir);
  const sizes = all.map((e) => ({ path: e.path, size: "bytes" in e ? e.bytes.length : statSync(e.filePath).size }));
  const planned = planBackupParts(sizes, partBytes);
  const part = planned[partIndex - 1];
  if (!part) throw new Error("Backup part not found.");
  const wanted = new Set(part.map((e) => e.path));
  const entries = all.filter((e) => wanted.has(e.path));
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
  opts?: { partBytes?: number; backupId?: string; createdAt?: string; onDone?: () => void },
): ReadableStream<Uint8Array> {
  const it = backupPartZipChunks(
    dbCopyPath, blobsDir, partIndex, opts?.partBytes ?? BACKUP_PART_BYTES,
    opts?.backupId ?? newBackupId(), opts?.createdAt ?? new Date().toISOString(),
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
  const stagedDb = join(filesDir, "app.db");
  if (!existsSync(stagedDb)) throw new Error("Backup part 1 (database) is missing.");
  // Blob pair + meta validation on assembled set.
  const checkBlobDir = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (lstatSync(full).isDirectory()) { checkBlobDir(full, `${prefix}${name}/`); continue; }
      if (name.endsWith(".meta.json")) continue;
      const meta = join(dir, `${name}.meta.json`);
      if (!existsSync(meta)) throw new Error("Backup file is damaged (missing photo info).");
      validateBlobMeta(new Uint8Array(readFileSync(meta)), `blobs/${name}`);
    }
  };
  checkBlobDir(join(filesDir, "blobs"), "blobs/");
  checkDatabaseFile(stagedDb);
  const risk = restoreRiskSummary(stagedDb, dbPath, manifest.createdAt);
  if ((risk.paidWithdrawalsRevived > 0 || risk.backupOlderThanCurrentMoney) && !confirmOldRestore)
    throw new Error(`OLD_BACKUP_WARNING: This backup is from ${manifest.createdAt} and is older than money activity already on the site. Confirm only if you really want this old backup.`);
  const stagedAt = Date.now();
  writeFileSync(join(filesDir, STAGED_AT_FILE), JSON.stringify({ stagedAt, expiresAt: stagedAt + RESTORE_EXPIRY_MS }));
  const pending = `${dbPath}${RESTORE_PENDING_SUFFIX}`;
  rmSync(pending, { recursive: true, force: true });
  renameSync(filesDir, pending);
  rmSync(root, { recursive: true, force: true });
  const countPhotos = (dir: string): number => !existsSync(dir) ? 0 : readdirSync(dir).reduce((s, n) => {
    const full = join(dir, n);
    return s + (lstatSync(full).isDirectory() ? countPhotos(full) : n.endsWith(".meta.json") ? 0 : 1);
  }, 0);
  const photos = countPhotos(join(pending, "blobs"));
  return { complete: true, received: total, total, backupId, photos, expiresAt: stagedAt + RESTORE_EXPIRY_MS, risk };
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
export function usageWarning(args: {
  dataBytes: number; diskFreeBytes: number | null; diskTotalBytes: number | null;
}): { warning: "ok" | "near" | "critical"; message: string } {
  const freePct = args.diskFreeBytes != null && args.diskTotalBytes
    ? args.diskFreeBytes / args.diskTotalBytes : null;
  if ((freePct != null && freePct < 0.1) || (args.diskFreeBytes != null && args.diskFreeBytes < 500 * 1024 * 1024) || args.dataBytes > 2 * 1024 * 1024 * 1024)
    return { warning: "critical", message: "Server space is almost full. Download backup parts now and move to a bigger (paid) server soon — free plan space is ending." };
  if ((freePct != null && freePct < 0.2) || args.dataBytes > 400 * 1024 * 1024)
    return { warning: "near", message: "Server space is getting close to the free-plan limit. Backup now downloads in parts; plan a bigger (paid) server before space ends." };
  return { warning: "ok", message: "Server space is fine for now." };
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
    dataBytes: dbBytes + walBytes + blobsBytes, diskFreeBytes, diskTotalBytes,
  });
  return { dbBytes, walBytes, blobsBytes, backupBytes, diskFreeBytes, diskTotalBytes, warning, message };
}
