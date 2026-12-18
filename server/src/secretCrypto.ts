// Retest #48: partner secrets encrypted at rest.
//
// Partner secret values (TheoremReach/PubScale/GemiAd keys in
// settings, generic partner-callback secret + link-hash salt,
// per-row feed secrets, and content/feed URLs that carry partner
// api_keys) used to sit in the SQLite database — and therefore in
// every Admin backup ZIP — as plain text. Anyone with a backup
// file had every partner key.
//
// Now they are stored AES-256-GCM encrypted under a key that lives
// ONLY in the server environment, never in the database:
//
//   TAPONE_SECRET_ENCRYPTION_KEY=<32-byte key>
//
// Owner setup (one time, on the host — e.g. FadeHost env vars):
//   1. Generate a key:  openssl rand -base64 32
//   2. Set TAPONE_SECRET_ENCRYPTION_KEY to that value in the
//      server environment and redeploy/restart.
//   3. Keep a copy of the key somewhere safe OUTSIDE the site
//      (password manager). A backup restored without the same key
//      cannot decrypt its partner secrets — they read as unset
//      and callbacks/feeds refuse until the key is restored or
//      the secrets are re-entered in Admin. Never change the key
//      on a live database without re-entering every secret.
//
// Stored format: enc:v1:<iv>:<authTag>:<ciphertext> (base64url).
// Legacy plain-text values still read as themselves, so setting
// the env key is not a flag day: the boot migration in server.ts
// encrypts existing plain-text rows, and every new write encrypts.
// Without the env key nothing can encrypt — values stay plain
// (site keeps working) and the server logs a loud warning at
// boot when plain-text partner secrets exist. Admin UX is
// unchanged: secret fields still show only "set / not set", and
// Admin still edits the real content URL.

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

const PREFIX = "enc:v1:";

let cachedKey: Buffer | null | undefined;
let cachedOldKey: Buffer | null | undefined;
function parseKeyRaw(raw: string): Buffer | null {
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  try { const d = Buffer.from(raw, "base64"); if (d.length === 32) return d; } catch {}
  if (raw.length >= 32) return createHash("sha256").update(`tapone-secret-encryption-v1:${raw}`).digest();
  return null;
}
/** #71 rotation: purani key TAPONE_SECRET_ENCRYPTION_KEY_OLD mein rakho,
 * nayi key main mein — purana backup/secret bhi khulta hai. */
function oldEncryptionKey(): Buffer | null {
  if (cachedOldKey !== undefined) return cachedOldKey;
  cachedOldKey = parseKeyRaw(process.env.TAPONE_SECRET_ENCRYPTION_KEY_OLD?.trim() ?? "");
  return cachedOldKey;
}
export function __resetEncryptionKeysForTests(): void { cachedKey = undefined; cachedOldKey = undefined; }
let warnedInvalid = false;

function encryptionKey(): Buffer | null {
  if (cachedKey !== undefined) return cachedKey;
  const raw = process.env.TAPONE_SECRET_ENCRYPTION_KEY?.trim() ?? "";
  if (!raw) {
    cachedKey = null;
    return cachedKey;
  }
  // Preferred: 32 random bytes as base64/base64url or 64 hex chars
  // (openssl rand -base64 32 / openssl rand -hex 32).
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    cachedKey = Buffer.from(raw, "hex");
    return cachedKey;
  }
  try {
    const decoded = Buffer.from(raw, "base64");
    if (decoded.length === 32) {
      cachedKey = decoded;
      return cachedKey;
    }
  } catch {
    // fall through to passphrase handling
  }
  // A long passphrase is accepted and hashed to 32 bytes, so an
  // owner-pasted random string still works. Short values are
  // refused rather than silently weakening every secret.
  if (raw.length >= 32) {
    cachedKey = createHash("sha256")
      .update(`tapone-secret-encryption-v1:${raw}`)
      .digest();
    return cachedKey;
  }
  if (!warnedInvalid) {
    warnedInvalid = true;
    console.error(
      "[tapone] TAPONE_SECRET_ENCRYPTION_KEY is set but too short/invalid — partner secrets are NOT encrypted. Use: openssl rand -base64 32",
    );
  }
  cachedKey = null;
  return cachedKey;
}

export function secretEncryptionConfigured(): boolean {
  return encryptionKey() !== null;
}

export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(PREFIX);
}

/** Encrypt for storage. Empty/already-encrypted pass through;
 *  without an env key the plain value is returned unchanged
 *  (boot logs the warning — see server.ts). */
export function encryptSecretValue(plain: string): string {
  if (!plain || isEncryptedSecret(plain)) return plain;
  const key = encryptionKey();
  if (!key) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plain, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return (
    PREFIX +
    [iv, tag, ciphertext].map((b) => b.toString("base64url")).join(":")
  );
}

/** Decrypt a stored value. Legacy plain text passes through.
 *  Throws a clear error when an encrypted value cannot be read
 *  (env key missing or changed) — callers that must not die
 *  (getSettings, content URLs) catch and treat it as unset. */
export function decryptSecretValue(stored: string): string {
  if (!stored || !isEncryptedSecret(stored)) return stored;
  const key = encryptionKey();
  if (!key)
    throw new Error(
      "A stored partner secret is encrypted but TAPONE_SECRET_ENCRYPTION_KEY is not set on the server.",
    );
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3)
    throw new Error("A stored partner secret is damaged (bad format).");
  const [iv, tag, ciphertext] = parts.map((p) =>
    Buffer.from(p, "base64url"),
  ) as [Buffer, Buffer, Buffer];
  for (const k of [key, oldEncryptionKey()].filter(Boolean) as Buffer[]) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", k, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    } catch { /* purani key try karo */ }
  }
  try {
    throw new Error("decrypt failed");
  } catch {
    throw new Error(
      "A stored partner secret cannot be decrypted — TAPONE_SECRET_ENCRYPTION_KEY does not match the key it was encrypted with.",
    );
  }
}

/** decryptSecretValue that never throws: unreadable = unset (""),
 *  logged once per process so a lost/changed key is visible in
 *  server logs instead of silently breaking callbacks. */
let warnedDecrypt = false;
export function decryptSecretOrEmpty(stored: string): string {
  try {
    return decryptSecretValue(stored);
  } catch (err) {
    if (!warnedDecrypt) {
      warnedDecrypt = true;
      console.error(
        "[tapone] partner secret decrypt failed (treated as unset):",
        err instanceof Error ? err.message : err,
      );
    }
    return "";
  }
}

// ------------------------------------------------- encrypted backup (#67)
// The whole backup ZIP (database: session tokens, payout details,
// password hashes; face/help/proof photos) is AES-256-GCM encrypted
// under the same env key as partner secrets, in 64 KB frames so the
// download still streams with bounded memory. Frame AAD binds the
// frame index and a final empty frame, so truncation/reordering is
// detected. Restore accepts this format AND legacy plain ZIPs.
const BACKUP_MAGIC = new TextEncoder().encode("TAPONE-BACKUP-ENC-V1\n");
const BACKUP_FRAME = 64 * 1024;

export function isEncryptedBackup(bytes: Uint8Array): boolean {
  return (
    bytes.length > BACKUP_MAGIC.length &&
    BACKUP_MAGIC.every((b, i) => bytes[i] === b)
  );
}

function backupFrame(
  key: Buffer,
  index: number,
  plain: Uint8Array,
  final: boolean,
): Uint8Array {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(
    Buffer.from(`tapone-backup-v1:${index}:${final ? "final" : "data"}`),
  );
  const ciphertext = Buffer.concat([
    cipher.update(plain),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const out = new Uint8Array(4 + 12 + 16 + ciphertext.length);
  new DataView(out.buffer).setUint32(0, ciphertext.length, true);
  out.set(iv, 4);
  out.set(tag, 16);
  out.set(ciphertext, 32);
  return out;
}

/** Wrap a plain backup ZIP stream in encrypted frames. Throws when
 *  no env key is configured — an unencrypted backup is never made. */
export function encryptBackupStream(
  source: ReadableStream<Uint8Array>,
): ReadableStream<Uint8Array> {
  const key = encryptionKey();
  if (!key)
    throw new Error(
      "Backup encryption key is not set. Set TAPONE_SECRET_ENCRYPTION_KEY on the server, then download the backup again.",
    );
  const reader = source.getReader();
  let buffer = new Uint8Array(0);
  let index = 0;
  let sentMagic = false;
  let done = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!sentMagic) {
          sentMagic = true;
          controller.enqueue(BACKUP_MAGIC.slice());
          return;
        }
        while (buffer.length < BACKUP_FRAME && !done) {
          const next = await reader.read();
          if (next.done) done = true;
          else {
            const merged = new Uint8Array(buffer.length + next.value.length);
            merged.set(buffer);
            merged.set(next.value, buffer.length);
            buffer = merged;
          }
        }
        if (buffer.length > 0) {
          const take = Math.min(BACKUP_FRAME, buffer.length);
          controller.enqueue(
            backupFrame(key, index++, buffer.subarray(0, take), false),
          );
          buffer = buffer.slice(take);
          return;
        }
        controller.enqueue(
          backupFrame(key, index++, new Uint8Array(0), true),
        );
        controller.close();
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

/** Decrypt an encrypted backup back to the plain ZIP bytes. */
export function decryptBackupBytes(bytes: Uint8Array): Uint8Array {
  const keys = [encryptionKey(), oldEncryptionKey()].filter(Boolean) as Buffer[];
  const key = keys[0];
  if (!key)
    throw new Error(
      "This backup is encrypted. Set TAPONE_SECRET_ENCRYPTION_KEY to the same key it was downloaded with, then restore again.",
    );
  const chunks: Uint8Array[] = [];
  let total = 0;
  let at = BACKUP_MAGIC.length;
  let index = 0;
  for (;;) {
    if (at + 32 > bytes.length)
      throw new Error("This encrypted backup is damaged or incomplete.");
    const len = new DataView(
      bytes.buffer,
      bytes.byteOffset + at,
      4,
    ).getUint32(0, true);
    if (len > BACKUP_FRAME || at + 32 + len > bytes.length)
      throw new Error("This encrypted backup is damaged or incomplete.");
    const iv = bytes.subarray(at + 4, at + 16);
    const tag = bytes.subarray(at + 16, at + 32);
    const ciphertext = bytes.subarray(at + 32, at + 32 + len);
    const isLast = at + 32 + len === bytes.length;
    let plain: Buffer | null = null;
    for (const final of isLast ? [true, false] : [false]) {
      for (const tryKey of keys) {
      try {
        const decipher = createDecipheriv("aes-256-gcm", tryKey, iv);
        decipher.setAAD(
          Buffer.from(
            `tapone-backup-v1:${index}:${final ? "final" : "data"}`,
          ),
        );
        decipher.setAuthTag(tag);
        plain = Buffer.concat([
          decipher.update(ciphertext),
          decipher.final(),
        ]);
        if (final) {
          if (len !== 0)
            throw new Error("This encrypted backup is damaged.");
          const out = new Uint8Array(total);
          let pos = 0;
          for (const c of chunks) {
            out.set(c, pos);
            pos += c.length;
          }
          return out;
        }
        break;
      } catch (err) {
        if (err instanceof Error && err.message.includes("damaged"))
          throw err;
        plain = null;
      }
      if (plain) break;
      }
    }
    if (!plain)
      throw new Error(
        "This encrypted backup cannot be opened — the server key does not match, or the file is damaged.",
      );
    chunks.push(plain);
    total += plain.length;
    at += 32 + len;
    index++;
  }
}
