// TapOne actions: Google / email sign-in with IP/country lock
// (VPN connections are allowed since 2026-11-27 — owner order:
// a VPN sign-up must create the account; the offerwalls reject such
// users' offers themselves), content (offerwalls / surveys / games)
// (offerwalls / surveys / games) managed by the admin and read by everyone,
// dollar withdrawals by country, admin approve/reject, help + live chat,
// affiliate commissions, and the partner offerwall callbacks.

import {
defineAction,
z,
type ActionsModule,
type Ctx,
} from "@hatch/space-sdk";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, notLike, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import {
  allowedLanguagesForCountry,
  languageOptionsForUser,
  normalizeLanguage,
  type LanguageCode,
} from "./languages";
import {
  allowedCurrenciesForCountry,
  currencyOptionsForUser,
  COUNTRY_MAIN_CURRENCY,
  FALLBACK_RATES,
  normalizeCurrency,
  rateForCurrency,
} from "./currencies";
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { checkProxycheck, isVpnOrg } from "./vpnDetect";
import { assertPublicUrl, safeFetch } from "./safeFetch";

const scryptAsync = promisify(scrypt);

type DB = ReturnType<Ctx["db"]>;

// Admin list pagination/search (#23): every Admin list pages on the
// server with a total count, so old entries are never silently cut
// off. Search is a plain substring match (LIKE wildcards escaped).
function adminSearchPattern(search: string): string | null {
  const q = search.trim();
  if (!q) return null;
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}


// Final recheck #5: adminSearchPattern escapes _ % \ with a
// backslash, but SQLite LIKE has no default escape character —
// without ESCAPE '\' a search for "ahmee_1" matched nothing.
// Every Admin search LIKE goes through this helper.
function likeEscaped(column: unknown, pattern: string) {
  return sql`${column as never} LIKE ${pattern} ESCAPE ${"\\"}`;
}

// Audit #18: clamp a page offset to the last page that really
// exists. Approving/deleting the last rows of the last page
// shrinks the total under the client's current page; without
// this the list came back empty ("Showing 101-100 of 100") and
// the owner was stranded. The client pager clamps the same way.
// Scale search (#22): substring LIKE '%q%' cannot use a B-tree
// index, so at lakhs of users every Admin search scanned the whole
// table. Migration 0061 adds FTS5 trigram indexes over the big
// searchable tables (users, withdrawals); a query of 3+ characters
// first narrows to FTS candidates, then the exact LIKE below still
// decides, so search meaning is unchanged. Shorter queries keep
// the plain LIKE (a trigram needs 3 characters).
function adminFtsPhrase(search: string): string | null {
  const q = search.trim();
  if (q.length < 3 || !/[\p{L}\p{N}]/u.test(q)) return null;
  return `"${q.replace(/"/g, '""')}"`;
}

function clampedAdminOffset(offset: number, limit: number, total: number): number {
  if (total <= 0 || limit <= 0) return 0;
  const lastPageOffset = Math.floor((total - 1) / limit) * limit;
  return Math.min(Math.max(0, offset), lastPageOffset);
}

// Upload file-type check (fix #55): the claimed mime type is never
// trusted on its own — the decoded bytes must really be that image
// kind (magic bytes + basic structure), so a renamed script/HTML/
// executable cannot be stored and later served as a "photo". The
// detected type is what gets stored. Same user message as before.
type UploadImageMime = "image/png" | "image/jpeg" | "image/webp";
function detectImageMime(bytes: Buffer): UploadImageMime | null {
  // PNG: 8-byte signature, IHDR first chunk, IEND trailer.
  if (
    bytes.length >= 33 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e &&
    bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a &&
    bytes[6] === 0x1a && bytes[7] === 0x0a &&
    bytes.toString("ascii", 12, 16) === "IHDR" &&
    bytes.toString("ascii", bytes.length - 8, bytes.length - 4) === "IEND"
  )
    return "image/png";
  // JPEG: SOI + marker start, EOI at the very end.
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff &&
    bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9
  )
    return "image/jpeg";
  // WebP: RIFF container whose size field covers the whole file,
  // WEBP form type, and a VP8/VP8L/VP8X image chunk first.
  if (
    bytes.length >= 21 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.readUInt32LE(4) >= bytes.length - 9 &&
    bytes.readUInt32LE(4) <= bytes.length - 8 &&
    bytes.toString("ascii", 8, 12) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(bytes.toString("ascii", 12, 16))
  )
    return "image/webp";
  return null;
}
function decodeImageUpload(
  dataBase64: string,
  claimedMimeType: string,
): { bytes: Buffer; mimeType: UploadImageMime } {
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(claimedMimeType) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(dataBase64)
  )
    throw new Error("Please choose a PNG, JPG or WebP image.");
  const bytes = Buffer.from(dataBase64, "base64");
  const detected = detectImageMime(bytes);
  if (!detected || detected !== claimedMimeType)
    throw new Error("Please choose a PNG, JPG or WebP image.");
  return { bytes, mimeType: detected };
}

// ------------------------------------------- persistent abuse-limit store
//
// Fresh audit #32 (owner order 2026-12-17): every limit below used
// to live only in process memory — a restart/redeploy reset login
// lockouts and rate-limit buckets, and the maps only ever dropped
// STALE entries, so rotating IPs/identities with live entries grew
// them without bound. Now:
//   - the standalone server registers its SQLite handle at boot
//     (loadAbuseLimits) and live rows are preloaded into the maps;
//   - every change is written through synchronously to the
//     abuse_limits table (migration 0062), so a lockout earned
//     before a redeploy is still locked after it;
//   - each map has a HARD cap: stale entries go first, then the
//     oldest — memory is bounded no matter how keys rotate;
//   - persisted rows older than the longest window (24h, the
//     stored-upload bucket) are pruned and the table itself is
//     capped, so the database cannot grow without bound either.
// Evicting a live entry from memory under a key flood does not
// delete its persisted row; it reloads on the next boot. If no
// database is registered (unit contexts) the limits still work
// in-memory exactly as before.
type AbuseLimitDb = {
  exec(sql: string): void;
  query(sql: string): {
    run(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
  };
};
let abuseLimitDb: AbuseLimitDb | null = null;
const ABUSE_LIMIT_MAX_KEYS_PER_MAP = 20000;
const ABUSE_LIMIT_MAX_TABLE_ROWS = 40000;
const ABUSE_LIMIT_MAX_AGE_MS = 25 * 60 * 60 * 1000;
let abuseLimitWrites = 0;

function persistAbuseLimit(key: string, payload: unknown | null): void {
  if (!abuseLimitDb) return;
  try {
    if (payload === null) {
      abuseLimitDb.query("DELETE FROM abuse_limits WHERE key = ?").run(key);
    } else {
      abuseLimitDb
        .query(
          `INSERT INTO abuse_limits (key, payload_json, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET
             payload_json = excluded.payload_json,
             updated_at = excluded.updated_at`,
        )
        .run(key, JSON.stringify(payload), Date.now());
    }
    // Occasional housekeeping, never on the hot path of every hit:
    // drop rows past the longest window, then cap the table by
    // deleting the oldest rows (a key flood cannot grow it forever).
    if (++abuseLimitWrites % 1000 === 0) {
      abuseLimitDb
        .query("DELETE FROM abuse_limits WHERE updated_at < ?")
        .run(Date.now() - ABUSE_LIMIT_MAX_AGE_MS);
      const row = abuseLimitDb
        .query("SELECT COUNT(*) AS n FROM abuse_limits")
        .get() as { n: number } | null;
      const excess = (row?.n ?? 0) - ABUSE_LIMIT_MAX_TABLE_ROWS;
      if (excess > 0)
        abuseLimitDb
          .query(
            `DELETE FROM abuse_limits WHERE key IN
               (SELECT key FROM abuse_limits ORDER BY updated_at ASC LIMIT ?)`,
          )
          .run(excess);
    }
  } catch (err) {
    // A limit write must never break sign-in itself; the in-memory
    // limit still applies for this process either way.
    console.warn(
      `[tapone] abuse-limit persist failed: ${err instanceof Error ? err.message : "unknown error"}`,
    );
  }
}

// Hard memory bound for every limit map: preferred evictions first
// (stale / not-locked entries), then oldest insertion order. Map
// setters below delete+set so insertion order tracks recency.
function trimLimitMap<V>(
  map: Map<string, V>,
  evictFirst?: (key: string, value: V) => boolean,
): void {
  if (map.size <= ABUSE_LIMIT_MAX_KEYS_PER_MAP) return;
  if (evictFirst)
    for (const [k, v] of [...map]) {
      if (map.size <= ABUSE_LIMIT_MAX_KEYS_PER_MAP) break;
      if (evictFirst(k, v)) map.delete(k);
    }
  for (const k of [...map.keys()]) {
    if (map.size <= ABUSE_LIMIT_MAX_KEYS_PER_MAP) break;
    map.delete(k);
  }
}
function setLimitEntry<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
}

// ------------------------------------------------- login brute-force lockout
//
// Password logins (email sign-in + admin login + promoter panel)
// lock for 15 minutes after 5 failed attempts (audit fix
// 2026-12-07, B3). Fix #13 (2026-12-17): the lock keys on the
// identity AND the connection IP together, never the identity
// alone — before, anyone could type 5 wrong passwords for the
// owner's admin username (or a user's email) and lock the real
// owner/user out for 15 minutes. Now an attacker's failures lock
// only the attacker's own IP for that identity; the real person
// signing in from their own connection is unaffected. A second,
// wider cap locks an IP that fails 20 logins across ANY identities
// (password spraying), so rotating usernames from one connection
// does not help. When a lock expires the count resets to zero —
// before, the count stayed at 5+, so one more failure re-locked
// instantly, forever. Failures also decay: a count whose last
// failure is over 15 minutes old starts fresh. Persisted (fix
// #32): a restart/redeploy no longer resets the counts. A
// successful login clears that identity+IP pair (the IP-wide spray
// count is left to decay, so logging into your own account cannot
// reset a spray run).
const LOGIN_LOCKOUT_MAX_ATTEMPTS = 5;
const LOGIN_IP_MAX_ATTEMPTS = 20;
const LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
type LoginFailureRec = { count: number; lockedUntil: number; lastAt: number };
const loginFailures = new Map<string, LoginFailureRec>();

function loginPairKey(identity: string, ip: string | null): string {
  return `${identity}|${ip ?? "unknown"}`;
}
function loginIpKey(ip: string | null): string {
  return `ip|${ip ?? "unknown"}`;
}
// A record whose lock has expired, or whose last failure is older
// than the lock window, no longer counts — the next failure starts
// a fresh count instead of re-locking on the first try.
function liveLoginFailure(key: string): LoginFailureRec | null {
  const rec = loginFailures.get(key);
  if (!rec) return null;
  const now = Date.now();
  if (rec.lockedUntil > now) return rec;
  if (rec.lockedUntil !== 0 || now - rec.lastAt > LOGIN_LOCKOUT_MS) {
    loginFailures.delete(key);
    persistAbuseLimit(`login:${key}`, null);
    return null;
  }
  return rec;
}

function checkLoginLockout(identity: string, ip: string | null): void {
  for (const key of [loginPairKey(identity, ip), loginIpKey(ip)]) {
    const rec = liveLoginFailure(key);
    if (rec && rec.lockedUntil > Date.now())
      throw new Error("Too many wrong attempts — try again in 15 minutes.");
  }
}

function recordLoginFailure(identity: string, ip: string | null): void {
  const now = Date.now();
  const bump = (key: string, max: number) => {
    const count = (liveLoginFailure(key)?.count ?? 0) + 1;
    const rec: LoginFailureRec = {
      count,
      lockedUntil: count >= max ? now + LOGIN_LOCKOUT_MS : 0,
      lastAt: now,
    };
    setLimitEntry(loginFailures, key, rec);
    persistAbuseLimit(`login:${key}`, rec);
  };
  bump(loginPairKey(identity, ip), LOGIN_LOCKOUT_MAX_ATTEMPTS);
  bump(loginIpKey(ip), LOGIN_IP_MAX_ATTEMPTS);
  // Fresh audit #45: also count failures for the identity across
  // ALL connections, so rotating IPs cannot guess forever (the
  // pair lock above only ever sees 5 failures per IP). The count
  // feeds loginAttemptGate below — a brake, never a hard lock, so
  // a stranger still cannot lock the real person out (fix #13).
  recordRateLimitHit("login-global", identity, LOGIN_GLOBAL_WINDOW_MS);
  // Hard bound (fix #32): rotating identities/IPs cannot grow the
  // map forever — unlocked records go first, a live lock is the
  // last thing evicted from memory (its row stays persisted).
  trimLimitMap(loginFailures, (_k, rec) => rec.lockedUntil <= now);
}

function clearLoginFailures(identity: string, ip: string | null): void {
  const key = loginPairKey(identity, ip);
  if (loginFailures.delete(key)) persistAbuseLimit(`login:${key}`, null);
}

// Admin reset-login: clear every IP's pair for the identity, so a
// user locked out on their own connection can sign in at once with
// the login the owner just set up for them.
function clearLoginFailuresForIdentity(identity: string): void {
  const prefix = `${identity}|`;
  for (const key of [...loginFailures.keys()])
    if (key.startsWith(prefix)) {
      loginFailures.delete(key);
      persistAbuseLimit(`login:${key}`, null);
    }
}

// Identity-wide credential-stuffing brake (fresh audit #45): once
// an identity has failed LOGIN_GLOBAL_MAX_FAILURES times inside
// the window across every connection, each further login attempt
// for that identity waits in a serial per-identity queue before
// the password is even checked. Parallel guesses queue behind
// each other, so distributed guessing is capped at one attempt
// per LOGIN_GLOBAL_DELAY_MS no matter how many IPs it rotates
// through — while the real person, with the right password,
// still signs in after the wait. A successful login does not
// clear the count: the brake belongs to the attack, not to the
// victim, and it lifts on its own as failures age out.
const LOGIN_GLOBAL_MAX_FAILURES = 20;
const LOGIN_GLOBAL_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_GLOBAL_DELAY_MS = 5000;
const loginGateChains = new Map<string, Promise<void>>();
async function loginAttemptGate(identity: string): Promise<void> {
  if (
    !rateLimitExceeded(
      "login-global",
      identity,
      LOGIN_GLOBAL_MAX_FAILURES,
      LOGIN_GLOBAL_WINDOW_MS,
    )
  )
    return;
  const prev = loginGateChains.get(identity) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const chain = prev.then(() => mine);
  loginGateChains.set(identity, chain);
  await prev;
  try {
    await new Promise((r) => setTimeout(r, LOGIN_GLOBAL_DELAY_MS));
  } finally {
    release();
    if (loginGateChains.get(identity) === chain)
      loginGateChains.delete(identity);
  }
}

// Email-account check (sign-in card first step, owner order
// 2026-12-13): the card asks whether an email already has an account
// so it can route to log-in vs sign-up. That necessarily reveals
// existence (sign-up already did: email_in_use), so it is rate
// limited per connection: 30 checks per rolling hour, persisted
// like the login lockout above (fix #32).
const EMAIL_CHECK_MAX_PER_HOUR = 30;
// Public Support form (owner order 2026-12-13): anyone can send, so
// cap submissions per connection + sender email: 10 per rolling hour.
const SUPPORT_MAX_PER_HOUR = 10;
const supportSends = new Map<string, number[]>();
function checkSupportRate(key: string): void {
  const now = Date.now();
  const recent = (supportSends.get(key) ?? []).filter(
    (t) => now - t < 60 * 60 * 1000,
  );
  if (recent.length >= SUPPORT_MAX_PER_HOUR)
    throw new Error("Too many messages — please try again later.");
  recent.push(now);
  setLimitEntry(supportSends, key, recent);
  persistAbuseLimit(`support:${key}`, recent);
  trimLimitMap(supportSends, (_k, times) =>
    times.every((t) => now - t >= 60 * 60 * 1000),
  );
}
const emailChecks = new Map<string, number[]>();
function checkEmailCheckRate(key: string): void {
  const now = Date.now();
  const recent = (emailChecks.get(key) ?? []).filter(
    (t) => now - t < 60 * 60 * 1000,
  );
  if (recent.length >= EMAIL_CHECK_MAX_PER_HOUR)
    throw new Error("Too many attempts — please try again later.");
  recent.push(now);
  setLimitEntry(emailChecks, key, recent);
  persistAbuseLimit(`emailcheck:${key}`, recent);
  trimLimitMap(emailChecks, (_k, times) =>
    times.every((t) => now - t >= 60 * 60 * 1000),
  );
}

// Route-word check (fix 2026-12-16): the public client no longer
// receives the Admin/panel words. It sends only the hash word the
// visitor typed and the server answers which panel it opens, if any.
// Wrong guesses are capped per connection (30/hour) so the words
// cannot be brute-forced through this check.
const ROUTE_WORD_MISS_MAX_PER_HOUR = 30;
const routeWordMisses = new Map<string, number[]>();
function routeWordMissLimited(key: string): boolean {
  const now = Date.now();
  const recent = (routeWordMisses.get(key) ?? []).filter(
    (t) => now - t < 60 * 60 * 1000,
  );
  setLimitEntry(routeWordMisses, key, recent);
  return recent.length >= ROUTE_WORD_MISS_MAX_PER_HOUR;
}
function recordRouteWordMiss(key: string): void {
  const now = Date.now();
  const recent = (routeWordMisses.get(key) ?? []).filter(
    (t) => now - t < 60 * 60 * 1000,
  );
  recent.push(now);
  setLimitEntry(routeWordMisses, key, recent);
  persistAbuseLimit(`routeword:${key}`, recent);
  trimLimitMap(routeWordMisses, (_k, times) =>
    times.every((t) => now - t >= 60 * 60 * 1000),
  );
}
// Fix #32 (2026-12-17): the miss cap used to answer "none" to
// EVERY word once hit — including the owner's correct word, so
// anyone sharing his connection (mobile NAT) could lock him out
// of his own Admin link for an hour. Now an over-limit connection
// is only SLOWED: each check waits in a per-connection queue
// before the word is even looked at, so guessing stays braked
// (parallel guesses cannot slip past — they queue), while the
// correct word still opens the panel after the wait. The chain
// map holds one entry per connection CURRENTLY waiting and each
// entry deletes itself when its turn finishes, so it is bounded
// by concurrent requests, never by total guesses.
const ROUTE_WORD_LIMITED_DELAY_MS = 3000;
const routeWordChains = new Map<string, Promise<void>>();
async function routeWordGate(key: string): Promise<void> {
  if (!routeWordMissLimited(key)) return;
  const prev = routeWordChains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const chain = prev.then(() => mine);
  routeWordChains.set(key, chain);
  await prev;
  try {
    await new Promise((r) => setTimeout(r, ROUTE_WORD_LIMITED_DELAY_MS));
  } finally {
    release();
    if (routeWordChains.get(key) === chain) routeWordChains.delete(key);
  }
}

// Abuse rate limits (fix #71, owner order 2026-12-16): signup,
// redeem guessing, image uploads and Click Ads session minting were
// unlimited, so one connection/account could hammer them (fake
// signups + code emails, code guessing, storage fill, pending-click
// row spam). Sliding-window caps, persisted like the lockouts above
// (fix #32 — a restart no longer resets them). Limits are
// deliberately generous: many real users share one mobile-network
// IP, so per-IP caps sit far above normal use, and the tighter caps
// key on the account/email itself.
const rateLimitBuckets = new Map<string, number[]>();
function recentRateHits(
  bucket: string,
  key: string,
  windowMs: number,
): number[] {
  const now = Date.now();
  return (rateLimitBuckets.get(`${bucket}:${key}`) ?? []).filter(
    (t) => now - t < windowMs,
  );
}
// Peek without recording (fresh audit #45): a quota that counts
// unauthenticated REQUESTS can be burned by a stranger against a
// victim's email before any mail is sent, locking the real owner
// out of signup/reset mail. Callers that spend a real resource
// (a code mail) peek first and record only when it is spent.
function rateLimitExceeded(
  bucket: string,
  key: string,
  max: number,
  windowMs: number,
): boolean {
  return recentRateHits(bucket, key, windowMs).length >= max;
}
function recordRateLimitHit(
  bucket: string,
  key: string,
  windowMs: number,
): void {
  const now = Date.now();
  const mapKey = `${bucket}:${key}`;
  const recent = recentRateHits(bucket, key, windowMs);
  recent.push(now);
  setLimitEntry(rateLimitBuckets, mapKey, recent);
  persistAbuseLimit(`rate:${mapKey}`, recent);
  // Hard bound (fix #32): an attacker rotating keys cannot grow
  // the map forever — expired buckets go first, then the oldest.
  trimLimitMap(rateLimitBuckets, (_k, times) =>
    times.every((t) => now - t >= windowMs),
  );
}
function checkRateLimit(
  bucket: string,
  key: string,
  max: number,
  windowMs: number,
  message: string,
): void {
  if (rateLimitExceeded(bucket, key, max, windowMs)) {
    // Keep the pruned bucket persisted, as before.
    const mapKey = `${bucket}:${key}`;
    const recent = recentRateHits(bucket, key, windowMs);
    setLimitEntry(rateLimitBuckets, mapKey, recent);
    persistAbuseLimit(`rate:${mapKey}`, recent);
    throw new Error(message);
  }
  recordRateLimitHit(bucket, key, windowMs);
}
function clientIpFromCtx(ctx: Ctx): string | null {
  const ip = (ctx as { clientIp?: unknown }).clientIp;
  return typeof ip === "string" && ip.trim() !== ""
    ? ip.trim().slice(0, 64)
    : null;
}
const RATE_LIMIT_MESSAGE = "Too many attempts — please try again later.";
const HOUR_MS = 60 * 60 * 1000;

// Boot preload (fix #32): the standalone server calls this once,
// after migrations, with its SQLite handle. Live limit rows are
// loaded back into the maps above (newest first, hard-capped), so
// lockouts and buckets survive restarts/redeploys. The table is
// created IF NOT EXISTS so a restored older backup without
// migration 0062 still boots — its limits simply start empty.
export function loadAbuseLimits(db: AbuseLimitDb): void {
  abuseLimitDb = db;
  try {
    db.exec(
      `CREATE TABLE IF NOT EXISTS abuse_limits (
         key TEXT PRIMARY KEY,
         payload_json TEXT NOT NULL,
         updated_at INTEGER NOT NULL
       );
       CREATE INDEX IF NOT EXISTS abuse_limits_updated_idx
         ON abuse_limits (updated_at);`,
    );
    db.query("DELETE FROM abuse_limits WHERE updated_at < ?").run(
      Date.now() - ABUSE_LIMIT_MAX_AGE_MS,
    );
    const rows = db
      .query(
        `SELECT key, payload_json FROM abuse_limits
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(ABUSE_LIMIT_MAX_TABLE_ROWS) as {
      key: string;
      payload_json: string;
    }[];
    const now = Date.now();
    const hits = (value: unknown): number[] | null => {
      if (!Array.isArray(value)) return null;
      const times = value
        .filter(
          (t): t is number =>
            typeof t === "number" && Number.isFinite(t) && t <= now,
        )
        .slice(-1000);
      return times.length > 0 ? times : null;
    };
    // Oldest first, so map insertion order tracks recency for the
    // hard-cap eviction above.
    for (const row of [...rows].reverse()) {
      let payload: unknown;
      try {
        payload = JSON.parse(row.payload_json) as unknown;
      } catch {
        continue;
      }
      const sep = row.key.indexOf(":");
      if (sep < 0) continue;
      const kind = row.key.slice(0, sep);
      const key = row.key.slice(sep + 1);
      if (kind === "login") {
        const rec = payload as Partial<LoginFailureRec> | null;
        if (
          rec &&
          typeof rec.count === "number" &&
          typeof rec.lockedUntil === "number" &&
          typeof rec.lastAt === "number" &&
          (rec.lockedUntil > now || now - rec.lastAt <= LOGIN_LOCKOUT_MS)
        )
          setLimitEntry(loginFailures, key, {
            count: rec.count,
            lockedUntil: rec.lockedUntil,
            lastAt: rec.lastAt,
          });
      } else if (kind === "support" || kind === "emailcheck" || kind === "routeword" || kind === "rate") {
        const times = hits(payload);
        if (!times) continue;
        const map =
          kind === "support"
            ? supportSends
            : kind === "emailcheck"
              ? emailChecks
              : kind === "routeword"
                ? routeWordMisses
                : rateLimitBuckets;
        setLimitEntry(map, key, times);
      }
    }
    trimLimitMap(loginFailures, (_k, rec) => rec.lockedUntil <= now);
    trimLimitMap(supportSends);
    trimLimitMap(emailChecks);
    trimLimitMap(routeWordMisses);
    trimLimitMap(rateLimitBuckets);
  } catch (err) {
    console.warn(
      `[tapone] abuse-limit preload failed: ${err instanceof Error ? err.message : "unknown error"}`,
    );
  }
}

// Chat / support / upload abuse (fresh audit #29, 2026-12-17):
// Live Chat had NO send limit at all — one account could flood the
// shared room and grow chat_messages without bound. Signed-in Help
// was bounded only by the shared 30/hour upload cap, and every Help
// message also emails the owner inbox. Uploads had an hourly cap
// but no daily stored quota, so help/proof screenshots (kept
// forever, no delete path) could accumulate ~30 x 2 MB per hour
// per account indefinitely. The same limits apply to every user:
//   chat:    15 messages/minute per account, 60/minute per IP
//            (multi-account flood from one connection);
//   help:    10 messages/hour per account (each one emails owner);
//   stored:  20 help+proof images per rolling 24h per account,
//            counted in the DATABASE (survives restart) plus a
//            synchronous in-memory bucket so concurrent requests
//            cannot all pass the count check at once. Avatar is
//            exempt (replacing deletes the old blob) and face scan
//            is exempt (only sendable when a scan is owed, and a
//            re-send needs an owner reject first) — a quota must
//            never block withdrawal verification.
const CHAT_MAX_PER_MINUTE = 15;
const CHAT_IP_MAX_PER_MINUTE = 60;
const HELP_MAX_PER_HOUR = 10;
const STORED_UPLOADS_MAX_PER_DAY = 20;
const DAY_MS = 24 * HOUR_MS;
async function checkStoredUploadDailyQuota(
  db: DB,
  userId: number,
): Promise<void> {
  checkRateLimit(
    "upload-stored-day",
    String(userId),
    STORED_UPLOADS_MAX_PER_DAY,
    DAY_MS,
    "Too many uploads today — please try again tomorrow.",
  );
  const since = new Date(Date.now() - DAY_MS);
  const [help] = await db
    .select({ n: sql<number>`count(*)` })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.userId, userId),
        eq(schema.messages.sender, "user"),
        isNotNull(schema.messages.imageUrl),
        gte(schema.messages.createdAt, since),
      ),
    );
  const [proof] = await db
    .select({ n: sql<number>`count(*)` })
    .from(schema.proofSubmissions)
    .where(
      and(
        eq(schema.proofSubmissions.userId, userId),
        gte(schema.proofSubmissions.createdAt, since),
      ),
    );
  if (Number(help?.n ?? 0) + Number(proof?.n ?? 0) >= STORED_UPLOADS_MAX_PER_DAY)
    throw new Error("Too many uploads today — please try again tomorrow.");
}

// ---------------------------------------------------------------- settings

const DEFAULT_SETTINGS: Record<string, string> = {
  google_client_id:
    "34580127521-1jbjmo47er7e64jd42s4b13m2kkje2r1.apps.googleusercontent.com",
  admin_username: "admin",
  // No default admin_password (security fix 2026-12-14): the old
  // hardcoded default was public in the repo. Admin login works
  // only with a password the owner saved in Admin (stored hashed)
  // or, before one is saved, the ADMIN_PASSWORD environment value.
  // Route words are NOT defaults here (fix #32): the first-boot
  // seed words live in routeWordsFrom and are persisted into the
  // settings table on first use, so the database — changeable in
  // Admin — is the source of truth, not this file.
  // Health-check link word (fix #58, owner order 2026-12-16;
  // fresh audit #25): NOT a default here — a guessable /health
  // defeats the secret word. ensureHealthWord generates
  // health-<random> into settings on first use; the owner reads
  // and can change it in Admin → Settings → Health link.
  min_withdraw_cents: "500",
  user_share_pct: "70",
  // Click Ads (owner order 2026-12-12, Adsterra pop-under): the
  // GROSS value of ONE completed click, in MILLICENTS (thousandths
  // of a cent). Default 200 = $0.002 gross per click; the user
  // keeps 50% ($0.001) and TapOne keeps 50%. The pop-under network
  // sends no per-click price, so this is an Admin-set value: the
  // per-click share is sub-cent, which is why clicks accumulate in
  // millicents and only whole cents ever reach the balance (see
  // click_ad_clicks / users.click_ads_paid_cents). 0 disables
  // Click Ads rewards (the section still opens, but no click earns
  // anything).
  click_ads_gross_millicents: "200",
  // Click Ads ad-network codes (owner order 2026-12-14): editable
  // in Admin -> Click Ads so a network change needs no GitHub.
  // verify = website-verify meta/link HTML served in <head>;
  // ad = Smartlink URL or pop-under script tag (default: owner Adsterra Smartlink).
  click_ads_verify_code: "",
  click_ads_ad_code:
    "https://asiafilm.org/4/34578d425acf1f3da171957bc53362a7",
  // Affiliate commissions (owner order 2026-11-28 — withdrawal-based,
  // REPLACES the old 8%-of-earnings model): affiliate_earning_pct is
  // the inviter's % of an invitee's FIRST approved withdrawal
  // (default 8); affiliate_spending_pct is the inviter's % of EVERY
  // later approved withdrawal, for life (default 5). The keys keep
  // their old names so saved admin values keep working — only their
  // meaning changed, and the Admin labels say the new meaning.
  affiliate_earning_pct: "8",
  affiliate_spending_pct: "5",
  // TheoremReach app Secret Key (publisher dashboard → app details).
  // Used ONLY to verify the HMAC-SHA1 signature on TheoremReach reward
  // callbacks; empty = callbacks are refused (never credited unverified).
  theoremreach_secret: "",
  // PubScale S2S secret key (PubScale dashboard → Settings → API Key,
  // provided along with the App API key). Used ONLY to verify the MD5
  // signature on PubScale reward callbacks; empty = PubScale callbacks
  // are refused (never credited unverified).
  pubscale_secret_key: "",
  // PubScale Offers API Pub-Key (PubScale dashboard → Offerwall →
  // Documentation, generated 7 Dec 2026). DIFFERENT key from
  // pubscale_secret_key above (the S2S callback secret) — never mix
  // them up, and never put a real key here; the owner pastes it into
  // Admin → Settings himself.
  pubscale_pub_key: "",
  // GemiAd Secret Key (GemiAd publisher dashboard → Profile Settings).
  // Used ONLY to verify the plain SHA256(userId + offerId + txId +
  // secretKey) signature on GemiAd reward + reversal callbacks;
  // empty = GemiAd callbacks are refused (never credited unverified).
  gemiad_secret_key: "",
  // Weekly check-in (owner-editable in Admin → Settings → Money): the
  // daily earnings goal and the 7 calendar-day rewards Mon..Sun, in
  // cents. Defaults are the owner's decided ladder ($3.00/week total).
  checkin_goal_cents: "100",
  checkin_rewards_cents: "20,25,30,40,50,65,70",
  // Levels (owner-editable in Admin → Settings → Levels & Title
  // Rewards): cents of lifetime earnings per level, and the title
  // table as JSON [{name, level, standardPct, enhancedPct,
  // rewardCents}]. Empty JSON = the built-in table below (unlock
  // levels verified; rewards the owner's $1,000 split).
  level_cents_per_level: "100",
  level_titles_json: "",
  // Daily Contest (owner-approved 2026-11-26, Admin → Settings →
  // Money): the total prize pool paid out every day, in cents.
  // Default $20.00. The owner can lower or raise it; the ladder
  // below rescales proportionally (dailyContestLadder).
  daily_contest_total_cents: "2000",
  // One-time proof rewards (owner order 2026-11-28, Admin → Settings
  // → Money): what a user earns when the owner Approves their proof
  // that they followed TapOne on Facebook, or reviewed TapOne on
  // Trustpilot. Default $0.10 each (10 cents). The amount in force at
  // Approve time is what is credited — not the amount at submit time.
  // POLICY WARNING: paying for a Facebook follow violates Meta's rule
  // against incentivizing follows, and paying for a Trustpilot review
  // violates Trustpilot's rule against incentivized reviews. The
  // screenshot proof only stops fake claims; it does not make the
  // reward policy-compliant. The owner runs this with eyes open.
  facebook_proof_amount_cents: "10",
  trustpilot_proof_amount_cents: "10",
  // Welcome bonus popup (owner order 2026-12-02, Admin → Settings →
  // Money): the one-time amount a NEW user gets when they click
  // Continue on the welcome popup right after signup + login.
  // Default $0.50 (owner corrected $1.00 back to $0.50, 2026-12-02).
  // The owner can raise or lower it in Admin; the popup text and
  // the claim credit both read this value live, so a change applies
  // to every bonus still waiting — never to one already paid.
  welcome_bonus_amount_cents: "50",
  // Welcome bonus ON/OFF (owner order 2026-12-02): the owner turns
  // the popup on or off himself in Admin. "1" = ON (default): new
  // users see the popup and can claim. "0" = OFF: no new user sees
  // the popup at all, and claimWelcomeBonus refuses. The pending
  // flag on the user row is NOT cleared by turning it off — if the
  // owner turns it back ON, users still waiting see the popup then.
  welcome_bonus_enabled: "1",
  // "Sign ups in the past 24 hours" line on the sign-in card (owner
  // order 2026-12-02): OFF by default — the line shows to nobody
  // until the owner turns it ON in Admin. "1" = ON: the card shows
  // the REAL count of verified signups in the last 24 hours.
  show_signup_count_24h: "0",
  // New signups ON/OFF (owner fix #41, 2026-12-16): emergency switch
  // in Admin → Settings. "1" = ON (default): new Google/email
  // accounts can be created. "0" = OFF: no new account is created
  // and an unverified email signup cannot activate, while existing
  // users sign in exactly as before.
  signups_enabled: "1",
  // One-time proof rewards INVITE notification (owner order
  // 2026-11-28, title-only since fix round 2, 2026-11-29): the
  // notification is ONLY the title "Two quick tasks — earn $0.20"
  // (rendered in renderProofInviteMessage) — the message below is
  // the DESCRIPTION line, and it is EMPTY by default, so no
  // description goes out at all. {facebook_amount},
  // {trustpilot_amount} and {total_amount} are replaced with the
  // current Admin amounts when a custom message is sent, so raising
  // an amount never leaves the text lying. The owner can write a
  // description in Admin → Settings if he ever wants one.
  // proof_notification_version bumps by 1 every time the owner edits
  // this text in Admin → Settings — a new version is sent once to
  // users who still have an incomplete task; the old version is never
  // re-sent. (Delivery record: proof_notification_sends, one row per
  // user per version.) Version 2 is the title-only notification:
  // every user with a task left gets it once, even if they already
  // saw the long v1 text.
  proof_notification_message: "",
  proof_notification_version: "2",
  // Affiliate Contest (owner-approved 2026-11-28, Admin → Settings →
  // Money): the total prize pool paid out every week, in cents.
  // Default $50.00. The owner can lower or raise it; the ladder
  // below rescales proportionally (affiliateContestLadder).
  affiliate_contest_total_cents: "5000",
  // Contest unlock gate (owner order 2026-12-04, Admin → Settings →
  // Money): the LIFETIME earnings a user must reach before the Daily
  // Contest and the Affiliate Contest unlock for them, in cents.
  // Default $1.00 (100). ONE setting controls BOTH contests. The
  // owner can raise or lower it; it is never 0 — the owner ordered
  // no zero/disable for this gate ("zero wala nahi karna scene"),
  // so the Admin form and adminUpdateSettings both reject $0.
  // contestUnlockAmountFrom() reads this live; a bad stored value
  // falls back to $1.00.
  contest_unlock_cents: "100",
  // Built-in withdraw methods per country, as JSON
  // { "PK": ["easypaisa", ...], "DEFAULT": [...] } written from
  // Admin → Withdraw Methods. Empty = the built-in table in code
  // (METHODS_BY_COUNTRY). A country key present here REPLACES that
  // country's built-in set, so the owner can add/remove built-in
  // methods per country without a redeploy.
  withdraw_methods_json: "",
  // Site Controls (owner order 2026-11-28, Admin → Site Controls):
  // the whole dashboard layout config as JSON — which sections show,
  // what they are called, and the owner's custom menu links. Empty =
  // everything visible with its built-in name (see parseSiteControls).
  site_controls_json: "",
  // Admin section badges (owner order 2026-12-02): the highest
  // chat-message / postback id the owner has already seen in the
  // Admin panel. The Live Chat badge counts user/manager messages
  // above this id; the Postbacks badge counts "unknown_user"
  // postbacks above its id. 0 = nothing seen yet. Written by
  // adminMarkLiveChatRead / adminMarkPostbacksReviewed when the
  // owner opens that Admin section; read by adminGetOverview.
  admin_livechat_last_read_id: "0",
  admin_postbacks_last_reviewed_id: "0",
  // Face verification at withdrawal (owner order 2026-12-02;
  // DEFAULT changed 2026-12-02 ~01:45 PST — the owner said "on kar
  // dena": the toggle is ON when it goes live, and he turns it OFF
  // from Admin any time he wants): "1" = ON (default), "0" = OFF.
  face_verification_enabled: "1",
};

async function getSettings(db: DB): Promise<Record<string, string>> {
  const rows = await db.select().from(schema.settings);
  const out: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of rows) out[row.key] = row.value;
  // Owner switch 2026-12-14: Monetag removed for the Adsterra
  // Smartlink. A previously saved copy of the old Monetag default
  // tag reads as the new default, so the switch applies even if
  // that exact tag was saved in Admin before.
  if (
    (out["click_ads_ad_code"] ?? "").trim() ===
    '<script src="https://al5sm.com/tag.min.js" data-zone="12486464" data-cfasync="false" async></script>'
  )
    out["click_ads_ad_code"] = DEFAULT_SETTINGS["click_ads_ad_code"] ?? "";
  return out;
}

// Click Ads ad value is usable as a plain Smartlink URL or as a
// pop-under script tag with a src (Admin box accepts both).
function clickAdsCodeUsable(code: string): boolean {
  const trimmed = code.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }
  return /<script[^>]+src\s*=\s*["'][^"']+["']/i.test(trimmed);
}

// ------------------------------------------------------- exchange rates
//
// Display currency (owner order 2026-12-02): amounts are stored in
// USD cents and only DISPLAYED in the user's chosen currency. Rates
// are per 1 USD from ExchangeRate-API's free endpoint
// (https://open.er-api.com/v6/latest/USD), cached in the settings
// table for 12 hours so a dashboard load never waits on the network.
// When the fetch fails (offline, blocked, bad response) the static
// snapshot in server/src/currencies.ts (FALLBACK_RATES, taken
// 2026-12-02 00:02 UTC from that same endpoint) is used instead —
// rates are NEVER invented, and a failed refresh never breaks the
// page: the last good rates (or the snapshot) keep serving.
const FX_RATES_URL = "https://open.er-api.com/v6/latest/USD";
const FX_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

async function saveSetting(db: DB, key: string, value: string): Promise<void> {
  await db
    .insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}

// Fresh audit #43/#44: multi-row credential changes commit in ONE
// db.batch transaction, and a session is inserted only if the
// credential that was verified is STILL current at insert time.
// Either the login lands first (and the revocation batch deletes
// it) or the revocation lands first (and the guarded insert
// refuses) — a login verified before a password reset / block /
// suspend / security change can never slip a live session in after
// it. Before, each step was a separate await, so that exact race
// left a working session behind.
function settingStatement(db: DB, key: string, value: string) {
  return db
    .insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}

async function saveSettingsAtomic(
  db: DB,
  entries: [string, string][],
  extra: unknown[] = [],
): Promise<void> {
  const statements = [
    ...entries.map(([key, value]) => settingStatement(db, key, value)),
    ...extra,
  ];
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest] as never);
}

/** Insert a user session only while the account is still unblocked
 *  and verified, and (when given) still on the exact email/password
 *  hash that was verified. Returns false when a concurrent reset,
 *  block or login change won the race. */
async function insertUserSessionIfCurrent(
  db: DB,
  token: string,
  userId: number,
  guard: { email?: string; passwordHash?: string | null } = {},
): Promise<boolean> {
  const rows = (await db.all(sql`
    INSERT INTO sessions (token, user_id, created_at)
    SELECT ${token}, ${userId}, ${Date.now()}
    WHERE EXISTS (
      SELECT 1 FROM users
      WHERE id = ${userId} AND blocked = 0 AND email_verified = 1
        AND (${guard.email ?? null} IS NULL OR email = ${guard.email ?? null})
        AND (${guard.passwordHash === undefined ? 1 : 0} = 1
             OR password_hash IS ${guard.passwordHash ?? null})
    )
    RETURNING token`)) as unknown[];
  return rows.length === 1;
}

/** Same guard for promoter panels: still present, not suspended,
 *  and still on the password hash that was verified. */
async function insertPanelSessionIfCurrent(
  db: DB,
  token: string,
  panelId: number,
  expectedPasswordHash: string,
): Promise<boolean> {
  const rows = (await db.all(sql`
    INSERT INTO promoter_panel_sessions (token, panel_id, created_at)
    SELECT ${token}, ${panelId}, ${Date.now()}
    WHERE EXISTS (
      SELECT 1 FROM promoter_panels
      WHERE id = ${panelId} AND suspended = 0
        AND password_hash = ${expectedPasswordHash}
    )
    RETURNING token`)) as unknown[];
  return rows.length === 1;
}

type AdminCredentialSnapshot = {
  username: string;
  passwordStored: string;
  question: string;
  answerHash: string;
  recoveryHash: string;
};

function adminSnapshotFrom(
  settings: Record<string, string>,
): AdminCredentialSnapshot {
  return {
    username: settings["admin_username"] ?? "",
    passwordStored: settings["admin_password"] ?? "",
    question: (settings["admin_security_question"] ?? "").trim(),
    answerHash: settings["admin_security_answer"] ?? "",
    recoveryHash: settings["admin_security_recovery"] ?? "",
  };
}

/** SQL predicate: the stored Admin credentials still equal the
 *  snapshot that was verified (missing rows read as their defaults:
 *  username "admin", everything else ""). */
function adminSnapshotGuard(snap: AdminCredentialSnapshot) {
  return sql`
    COALESCE((SELECT value FROM settings WHERE key = 'admin_username'), 'admin') = ${snap.username}
    AND COALESCE((SELECT value FROM settings WHERE key = 'admin_password'), '') = ${snap.passwordStored}
    AND trim(COALESCE((SELECT value FROM settings WHERE key = 'admin_security_question'), '')) = ${snap.question}
    AND COALESCE((SELECT value FROM settings WHERE key = 'admin_security_answer'), '') = ${snap.answerHash}
    AND COALESCE((SELECT value FROM settings WHERE key = 'admin_security_recovery'), '') = ${snap.recoveryHash}`;
}

async function insertAdminSessionIfCurrent(
  db: DB,
  token: string,
  snap: AdminCredentialSnapshot,
): Promise<boolean> {
  const rows = (await db.all(sql`
    INSERT INTO sessions (token, user_id, created_at)
    SELECT ${token}, -1, ${Date.now()}
    WHERE ${adminSnapshotGuard(snap)}
    RETURNING token`)) as unknown[];
  return rows.length === 1;
}

/** Live rates map (per 1 USD), from cache, from a fresh fetch, or
 *  from the static snapshot — in that order. Never throws. */
async function getFxRates(
  db: DB,
  settings: Record<string, string>,
): Promise<Record<string, number>> {
  const cachedAt = Number.parseInt(settings["fx_rates_fetched_at"] ?? "0", 10);
  const cachedRaw = (settings["fx_rates_json"] ?? "").trim();
  if (cachedRaw && Number.isFinite(cachedAt) && Date.now() - cachedAt < FX_CACHE_TTL_MS) {
    try {
      const parsed = JSON.parse(cachedRaw) as Record<string, number>;
      if (parsed && typeof parsed === "object" && typeof parsed["PKR"] === "number") {
        return parsed;
      }
    } catch {
      /* stale/corrupt cache — fall through to a refresh */
    }
  }
  try {
    const res = await safeFetch(
      FX_RATES_URL,
      { headers: { accept: "application/json" } },
      { timeoutMs: 5000, maxBytes: 256 * 1024 },
    );
    if (!res.ok) throw new Error(`rates fetch failed: ${res.status}`);
    const data = res.json() as { result?: string; rates?: Record<string, number> };
    if (data.result !== "success" || !data.rates || typeof data.rates["PKR"] !== "number") {
      throw new Error("rates response was not usable");
    }
    const rates = data.rates;
    try {
      await saveSetting(db, "fx_rates_json", JSON.stringify(rates));
      await saveSetting(db, "fx_rates_fetched_at", String(Date.now()));
    } catch {
      /* cache write is best-effort — the fresh rates still serve */
    }
    return rates;
  } catch {
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw) as Record<string, number>;
        if (parsed && typeof parsed === "object" && typeof parsed["PKR"] === "number") {
          return parsed;
        }
      } catch {
        /* fall through to the snapshot */
      }
    }
    return FALLBACK_RATES;
  }
}

// Social links — the owner's social channels, shown with their logo
// in the Redeem Code section (and as text pills in the public footer).
// The list is stored as JSON in the `social_links_json` setting:
// [{ id, label, url, imageUrl, active }] — fully admin-managed (add /
// remove / edit / show / hide), no hard-coded list. When no JSON has
// been saved yet, the list is seeded from the legacy `social_*`
// settings keys, so links the owner already saved keep working: only
// Facebook is shown (active = 1) — TikTok, Twitter, YouTube and the
// rest start hidden (owner order 2026-11-27: "abhi sirf Facebook
// dena"). Default logo images come from the Simple Icons CDN
// (cdn.simpleicons.org — verified 200 for every slug below); the
// owner can replace any image link from the Admin panel.
const SOCIAL_PLATFORMS: { id: string; label: string; key: string }[] = [
  { id: "discord", label: "Discord", key: "social_discord" },
  { id: "twitter", label: "X", key: "social_twitter" },
  { id: "telegram", label: "Telegram", key: "social_telegram" },
  { id: "facebook", label: "Facebook", key: "social_facebook" },
  { id: "youtube", label: "YouTube", key: "social_youtube" },
  { id: "tiktok", label: "TikTok", key: "social_tiktok" },
  { id: "instagram", label: "Instagram", key: "social_instagram" },
];

const SOCIAL_ICON_SLUGS: Record<string, string> = {
  discord: "discord",
  twitter: "x",
  telegram: "telegram",
  facebook: "facebook",
  youtube: "youtube",
  tiktok: "tiktok",
  instagram: "instagram",
};

export type SocialLink = {
  id: string;
  label: string;
  url: string;
  imageUrl: string;
  active: number;
};

function defaultSocialImage(id: string): string {
  return `https://cdn.simpleicons.org/${SOCIAL_ICON_SLUGS[id] ?? id}`;
}

function normalizeSocialLink(raw: unknown): SocialLink | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9_-]{0,29}$/.test(id)) return null;
  const label = typeof r.label === "string" ? r.label.trim().slice(0, 30) : "";
  if (!label) return null;
  const url = typeof r.url === "string" ? r.url.trim().slice(0, 500) : "";
  const imageUrl =
    typeof r.imageUrl === "string" && r.imageUrl.trim() !== ""
      ? r.imageUrl.trim().slice(0, 500)
      : defaultSocialImage(id);
  return {
    id,
    label,
    url,
    imageUrl,
    active: r.active === 0 || r.active === false ? 0 : 1,
  };
}

// The full admin-managed list (every entry, even one with no URL yet
// and even a hidden one — the Admin editor needs them all). Falls back
// to the legacy per-platform settings keys when no JSON is saved yet.
function parseSocialLinks(settings: Record<string, string>): SocialLink[] {
  const raw = (settings["social_links_json"] ?? "").trim();
  if (raw !== "") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const links = parsed
          .map(normalizeSocialLink)
          .filter((l): l is SocialLink => l !== null)
          .slice(0, 50);
        if (links.length > 0) return links;
      }
    } catch {
      // Corrupt JSON: fall through to the legacy seed below.
    }
  }
  // Seed from the legacy social_* keys. Only Facebook is shown — the
  // owner decides the rest from the Admin panel.
  return SOCIAL_PLATFORMS.map((s) => ({
    id: s.id,
    label: s.label,
    url: (settings[s.key] ?? "").trim(),
    imageUrl: defaultSocialImage(s.id),
    active: s.id === "facebook" ? 1 : 0,
  }));
}

// What getPublicHome returns: every link that has a URL (same rule as
// before, so the public footer keeps showing every saved link). The
// Redeem Code section filters on `active` itself; the footer does not.
function socialLinksFrom(settings: Record<string, string>) {
  return parseSocialLinks(settings).map((s) => ({
    platform: s.id,
    label: s.label,
    url: s.url,
    imageUrl: s.imageUrl,
    active: s.active,
  })).filter((s) => s.url !== "");
}

// Site Controls — owner-managed dashboard sections (owner order
// 2026-11-28: everything he used to do in GitHub should be doable
// from the Admin panel). One JSON setting (`site_controls_json`):
// { tabs: { <tabId>: { visible, label } }, home: { <id>: { visible,
// label } }, customLinks: [{ id, label, url }] }. The dashboard reads
// it from getPublicHome; the Admin panel edits it in the Site Controls
// tab and saves it through adminUpdateSettings. Missing keys and bad
// JSON fall back to "everything visible with its built-in name", so a
// bad save can never hide the whole dashboard. Mirrors the lists in
// client/src/siteControls.ts — keep the two in sync.
const SITE_CONTROL_TABS: { id: string; label: string; canHide: boolean }[] = [
  { id: "dashboard", label: "Dashboard", canHide: false },
  { id: "offers", label: "Offers", canHide: true },
  { id: "surveys", label: "Surveys", canHide: true },
  { id: "playtime", label: "Games", canHide: true },
  { id: "partners", label: "Surveys partners", canHide: true },
  { id: "click-ads", label: "Click Ads", canHide: true },
  { id: "level", label: "Level & Privileges", canHide: true },
  { id: "cashout", label: "Live Cashout", canHide: true },
  { id: "contest", label: "Daily Contest", canHide: true },
  { id: "affiliate-contest", label: "Affiliate Contest", canHide: true },
  { id: "withdraw", label: "Withdraw", canHide: true },
  { id: "invite", label: "Invite Friends", canHide: true },
  { id: "history", label: "History", canHide: true },
  { id: "profile", label: "Profile", canHide: true },
  { id: "help", label: "Help", canHide: true },
  { id: "contact", label: "Redeem Code", canHide: true },
];

const SITE_CONTROL_HOME: { id: string; label: string }[] = [
  { id: "balance", label: "Balance" },
  { id: "level", label: "Level progress" },
  { id: "earn", label: "Earn shortcuts" },
  { id: "checkin", label: "Weekly check-in" },
];

export type SiteControls = {
  tabs: Record<string, { visible: boolean; label: string }>;
  home: Record<string, { visible: boolean; label: string }>;
  customLinks: { id: string; label: string; url: string }[];
};

function normalizeSiteControlSection(
  raw: unknown,
  fallbackLabel: string,
  forceVisible: boolean,
): { visible: boolean; label: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const label =
    typeof r.label === "string" && r.label.trim() !== ""
      ? r.label.trim().slice(0, 30)
      : fallbackLabel;
  const visible = forceVisible ? true : r.visible !== false && r.visible !== 0;
  return { visible, label };
}

// Full normalisation of a parsed Site Controls config: unknown tab/home
// ids are dropped, missing ones are filled with their built-in values,
// the Dashboard tab is forced visible, and custom links are capped at
// 20 with a valid http(s) URL and a unique id.
function normalizeSiteControlsConfig(raw: unknown): SiteControls {
  const out: SiteControls = { tabs: {}, home: {}, customLinks: [] };
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const tabsRaw = (r.tabs && typeof r.tabs === "object" ? r.tabs : {}) as Record<string, unknown>;
  for (const t of SITE_CONTROL_TABS)
    out.tabs[t.id] = normalizeSiteControlSection(tabsRaw[t.id], t.label, !t.canHide);
  const homeRaw = (r.home && typeof r.home === "object" ? r.home : {}) as Record<string, unknown>;
  for (const s of SITE_CONTROL_HOME)
    out.home[s.id] = normalizeSiteControlSection(homeRaw[s.id], s.label, false);
  const linksRaw = Array.isArray(r.customLinks) ? r.customLinks : [];
  const seen = new Set<string>();
  for (const entry of linksRaw.slice(0, 20)) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const label = typeof e.label === "string" ? e.label.trim().slice(0, 40) : "";
    const url = typeof e.url === "string" ? e.url.trim().slice(0, 500) : "";
    if (!label) continue;
    if (!url.startsWith("http://") && !url.startsWith("https://")) continue;
    let id = typeof e.id === "string" ? e.id.trim().slice(0, 40) : "";
    if (!id || seen.has(id)) id = `link_${randomCode(6).toLowerCase()}`;
    seen.add(id);
    out.customLinks.push({ id, label, url });
  }
  return out;
}

function parseSiteControls(settings: Record<string, string>): SiteControls {
  const raw = (settings["site_controls_json"] ?? "").trim();
  if (raw === "") return normalizeSiteControlsConfig({});
  try {
    return normalizeSiteControlsConfig(JSON.parse(raw));
  } catch {
    return normalizeSiteControlsConfig({});
  }
}

const siteControlsSectionShape = z.object({
  visible: z.boolean(),
  label: z.string(),
});

const siteControlsShape = z.object({
  tabs: z.record(z.string(), siteControlsSectionShape),
  home: z.record(z.string(), siteControlsSectionShape),
  customLinks: z.array(
    z.object({ id: z.string(), label: z.string(), url: z.string() }),
  ),
});

function settingInt(settings: Record<string, string>, key: string): number {
  const n = Number.parseInt(settings[key] ?? "0", 10);
  return Number.isFinite(n) ? n : 0;
}

// Welcome bonus amount in force (owner order 2026-12-02): the Admin
// setting, default $0.50. A missing or non-positive stored value
// falls back to the $0.50 default — the popup never offers $0.00.
function welcomeBonusAmountFrom(settings: Record<string, string>): number {
  const n = settingInt(settings, "welcome_bonus_amount_cents");
  return n > 0 ? n : 50;
}

// Welcome bonus ON/OFF in force (owner order 2026-12-02): the Admin
// toggle. Default ON — a missing setting means ON, so the popup
// works until the owner turns it off himself. Only an explicit "0"
// (or "false") turns it off.
function welcomeBonusEnabledFrom(settings: Record<string, string>): boolean {
  const v = (settings["welcome_bonus_enabled"] ?? "").trim().toLowerCase();
  return v !== "0" && v !== "false";
}

// "Sign ups in the past 24 hours" line ON/OFF in force (owner order
// 2026-12-02): the Admin toggle. Default OFF — a missing setting
// means OFF, so the line shows to nobody until the owner turns it on
// himself. Only an explicit "1" (or "true") turns it on.
function showSignupCount24hFrom(settings: Record<string, string>): boolean {
  const v = (settings["show_signup_count_24h"] ?? "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "on" || v === "yes";
}

// New signups ON/OFF in force (owner fix #41, 2026-12-16): default
// ON — only an explicit "0"/"false" from the Admin emergency switch
// stops new accounts. Existing-user sign-in never reads this.
function signupsEnabledFrom(settings: Record<string, string>): boolean {
  const v = (settings["signups_enabled"] ?? "").trim().toLowerCase();
  return v !== "0" && v !== "false";
}

// ---------------------------------------------------------------- helpers

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function randomCode(length: number): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

function newToken(prefix: string): string {
  return `${prefix}_${globalThis.crypto.randomUUID().replaceAll("-", "")}${randomCode(8)}`;
}

type UserRow = typeof schema.users.$inferSelect;

// Fresh audit #48: a blocked or email-unverified account receives
// NO money — not from offerwall callbacks, contests, referral /
// promoter commission, level rewards or check-in bonuses. Callback
// money is held for Admin (never lost, never auto-credited) and
// can be credited manually once the account is unblocked/verified.
function canReceiveMoney(u: { blocked: number; emailVerified: number }): boolean {
  return u.blocked === 0 && u.emailVerified === 1;
}

// A user may change their display name at most 3 times in the whole
// life of the account (owner rule 2026-11-21). The count lives on the
// user row (users.name_changes); at the limit the name is locked.
const MAX_NAME_CHANGES = 3;

function nameChangesLeft(u: UserRow): number {
  return Math.max(0, MAX_NAME_CHANGES - u.nameChanges);
}

// Usernames are UNIQUE, case-insensitively (owner order 2026-11-27):
// no two accounts may hold the same username, however it is cased
// ("Nexon" and "nexon" are the same username). This code check gives
// the friendly error; audit fix #35 added a unique DB index on
// lower(name) behind it (ensured at boot in server.ts, legacy
// duplicates renamed there first), so two simultaneous sign-ups or
// renames can no longer both slip through — the loser hits the index
// and each caller below turns that into the same plain answer.
async function isUsernameTaken(
  db: DB,
  username: string,
  excludeUserId?: number,
): Promise<boolean> {
  const rows = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(sql`lower(${schema.users.name}) = ${username.toLowerCase()}`)
    .limit(1);
  const found = rows[0];
  if (!found) return false;
  if (excludeUserId !== undefined && found.id === excludeUserId) return false;
  return true;
}

// True when a write lost a race against a UNIQUE index (email,
// username, user code, referral code, offer token — fix #35).
function isUniqueViolation(err: unknown): boolean {
  return /unique|constraint/i.test(
    err instanceof Error ? err.message : String(err),
  );
}

// Returns a username that is free, appending a number (2, 3, …) when
// the base is taken. Used for names the user did not choose — the
// email-prefix default at email sign-up and the Google account name
// at Google sign-up — so a sign-up is never blocked by a collision
// and never creates a duplicate.
// Usernames are ALWAYS lowercase (owner order 2026-12-13): every
// signup path (email, Google), username change and existing account
// (migration 0052) stores small letters only, so every screen shows
// the username small, like every big platform.
export function normalizeUsername(name: string): string {
  return name.trim().toLowerCase();
}

// Reserved usernames (owner order 2026-12-16): nobody may take a name
// that looks like the site itself — admin, admins, owner, tapone,
// support and friends — at sign-up or by renaming. Existing accounts
// are never touched: re-saving your current name stays allowed, and
// no migration renames anyone. Emoji and symbol characters are also
// refused in NEW usernames (letters, numbers, space, dot, dash and
// underscore only, like every big platform).
const RESERVED_USERNAMES = new Set([
  "admin", "admins", "administrator", "administrators",
  "owner", "owners", "tapone", "support", "moderator", "moderators",
  "mod", "mods", "staff", "official", "system", "root", "helpdesk",
  "help", "team", "ceo", "founder",
]);

export function isReservedUsername(name: string): boolean {
  const clean = normalizeUsername(name);
  // Any word of the name being reserved counts ("admin ahmed",
  // "tapone.support"), and so does the whole name with separators
  // and trailing numbers removed ("a.d.m.i.n", "admin123").
  const words = clean.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (words.some((w) => RESERVED_USERNAMES.has(w))) return true;
  const squashed = clean.replace(/[^\p{L}\p{N}]+/gu, "").replace(/\d+$/, "");
  return RESERVED_USERNAMES.has(squashed);
}

// Throws a plain error when a NEW username may not be used. Callers
// skip this when the user is keeping the name they already have.
export function validateNewUsername(name: string): void {
  const clean = normalizeUsername(name);
  if (clean.length > 40)
    throw new Error("Username can be at most 40 characters.");
  if (!/^[\p{L}\p{M}\p{N} ._-]+$/u.test(clean) || !/[\p{L}\p{N}]/u.test(clean))
    throw new Error(
      "Username can only use letters, numbers, spaces, dots, dashes and underscores — no emoji or symbols.",
    );
  if (isReservedUsername(clean))
    throw new Error("This username is reserved — please choose another.");
}

// Google names are not chosen by the user, so instead of refusing
// them, strip emoji/symbols out; a name that ends up empty or
// reserved falls back to a plain "tapone user" base.
function sanitizeUsernameBase(name: string): string {
  const clean = normalizeUsername(name)
    .replace(/[^\p{L}\p{M}\p{N} ._-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
  if (!clean || !/[\p{L}\p{N}]/u.test(clean) || isReservedUsername(clean))
    return "tapone user";
  return clean;
}

async function uniqueUsername(db: DB, base: string): Promise<string> {
  const clean = sanitizeUsernameBase(base);
  if (!(await isUsernameTaken(db, clean))) return clean;
  const stem = clean.length > 38 ? clean.slice(0, 38) : clean;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem}${n}`;
    if (!(await isUsernameTaken(db, candidate))) return candidate;
  }
  return `${stem}${Date.now() % 100000}`;
}

// Letter-avatar palette index from an email — FNV-1a + xor-fold, so the
// same email always maps to the same colour and different emails spread
// across all 8 colours. Verified on 20 real-looking emails (all 8 colours
// used) and 200 synthetic emails (17–38 per colour). Lower-cased first,
// so "Ahmed99@GMAIL.com" and "ahmed99@gmail.com" map together.
export function letterAvatarColorIndex(email: string): number {
  const s = email.trim().toLowerCase();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (((h ^ (h >>> 16)) >>> 0) % 8);
}

// Email-signup users with no photo ONLY. Google users get null (their
// avatar is untouched). A set photo gets null (photo always wins).
// Empty/missing email gets null — never a crash, never a "?" letter.
// The raw email is NEVER returned to any client — only { letter,
// colorIndex } leaves the server.
export function letterAvatarFor(u: {
  email: string;
  loginMethod: string;
  pictureUrl: string | null | undefined;
}): { letter: string; colorIndex: number } | null {
  if (u.loginMethod !== "email") return null;
  if (u.pictureUrl) return null;
  const first = (u.email ?? "").trim().charAt(0);
  if (!first) return null;
  return { letter: first.toUpperCase(), colorIndex: letterAvatarColorIndex(u.email) };
}

// Face verification toggle (owner order 2026-12-02; DEFAULT changed
// 2026-12-02 ~01:45 PST — the owner said "on kar dena": ON when it
// goes live). Enabled by default: only the exact string "0" turns it
// OFF (set from Admin). A missing key means ON.
export function faceVerificationEnabledFrom(settings: Record<string, string>) {
  return settings.face_verification_enabled !== "0";
}

// One entry of a face verification submission's photos_json array
// (migration 0041): one photo per direction step, each with its own
// duplicate-picture flag (the earliest other account whose scan
// contains the exact same picture bytes, or nulls when there is
// none). The legacy image_url / image_hash / duplicate_of_* columns
// mirror the FIRST photo (left) only.
type FacePhotoEntry = {
  direction: string;
  imageUrl: string;
  imageHash: string | null;
  duplicateOfUserId: number | null;
  duplicateOfUsername: string | null;
  duplicateOfEmail: string | null;
  duplicateOfImageUrl: string | null;
};

// Canonical direction order for a submission: left, right, up, down.
// The "bring face closer" step takes no photo.
const FACE_PHOTO_DIRECTIONS = ["left", "right", "up", "down"] as const;

// Parses the photos_json column (migration 0041). Returns [] for old
// single-photo rows (photos_json NULL) and for corrupt JSON — those
// rows display via the legacy image_url columns.
function parseFacePhotosJson(raw: string | null | undefined): FacePhotoEntry[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null)
      .map((p) => ({
        direction: typeof p.direction === "string" ? p.direction : "photo",
        imageUrl: typeof p.imageUrl === "string" ? p.imageUrl : "",
        imageHash: typeof p.imageHash === "string" ? p.imageHash : null,
        duplicateOfUserId: typeof p.duplicateOfUserId === "number" ? p.duplicateOfUserId : null,
        duplicateOfUsername: typeof p.duplicateOfUsername === "string" ? p.duplicateOfUsername : null,
        duplicateOfEmail: typeof p.duplicateOfEmail === "string" ? p.duplicateOfEmail : null,
        duplicateOfImageUrl: typeof p.duplicateOfImageUrl === "string" ? p.duplicateOfImageUrl : null,
      }))
      .filter((p) => p.imageUrl !== "");
  } catch {
    return [];
  }
}

function publicUser(
  u: UserRow,
  titles: readonly TitleDef[] = DEFAULT_TITLES,
  welcomeBonusAmountCents = 50,
  welcomeBonusEnabled = true,
  faceVerificationEnabled = false,
) {
  return {
    id: u.id,
    userCode: u.userCode,
    // The user's OWN unique Offer Token (shown on their Profile; every
    // user has a different one). Falls back to the user code only for
    // rows created before the offer_token column existed.
    offerToken: u.offerToken ?? u.userCode,
    name: u.name,
    nameChangesLeft: nameChangesLeft(u),
    email: u.email,
    pictureUrl: u.pictureUrl ?? null,
    loginMethod: u.loginMethod,
    letterAvatar: letterAvatarFor(u),
    // Country name + flag are sent to the user's own client so Profile
    // can show them (owner order 2026-11-30, display only).
    countryName: u.countryName ?? null,
    flagEmoji: u.flagEmoji ?? null,
    // NOTE: no `ip` and no `countryCode` here on purpose — a user's IP
    // and country code are visible ONLY to the admin (adminListUsers
    // adds them back for admins). They are never sent to the user's own
    // client. The country still lives on the user row and still drives
    // withdraw methods, content visibility and country rules server-side.
    balanceCents: u.balanceCents,
    totalEarnedCents: u.totalEarnedCents,
    level: u.level,
    title: titleForLevel(u.level, titles)?.name ?? null,
    theme: u.theme === "dark" ? "dark" : "light",
    // App language (owner order 2026-11-30): "en" unless the user
    // picked their country's main language from Profile. Anything
    // stored that has no dictionary reads back as "en".
    // languageOptions is the dropdown for this user: English always,
    // plus the country's main language when it has a dictionary.
    // Each option carries its country's flag — English → US flag,
    // the second language → the user's stored flagEmoji (the SAME
    // value the Profile Country row shows), so the flags always
    // match. Computed server-side from the locked signup-IP country.
    language: normalizeLanguage(u.language),
    languageOptions: languageOptionsForUser(u.countryCode, u.flagEmoji),
    // Display currency (owner order 2026-12-02): "USD" unless the
    // user picked their account country's currency from Profile →
    // Currency. Anything stored that is not USD or that country's
    // currency reads back as "USD". currencyOptions is the dropdown
    // for this user: USD always (US flag), plus the country's
    // currency with that country's flag when it is not USD — so a
    // US user sees USD only. Options are computed server-side from
    // the locked signup-IP country, exactly like the Language row.
    // The per-USD exchange rate for the chosen currency is NOT here
    // (this function has no DB access): getMe / getDashboard /
    // getWithdrawInfo return it as a top-level currencyRate, and the
    // client falls back to 1 (USD) anywhere else.
    currency: normalizeCurrency(u.currency),
    currencyOptions: currencyOptionsForUser(u.countryCode, u.flagEmoji),
    referralCode: u.referralCode,
    blocked: u.blocked === 1,
    // Welcome bonus popup (owner order 2026-12-02, corrected
    // 2026-12-02: default $0.50, separate Admin section with an
    // ON/OFF toggle): see userShape. The amount is passed in by the
    // callers that load settings (getMe / getDashboard); every other
    // caller gets the $0.50 default, which is what the popup offers.
    // The pending flag is exposed ONLY while the Admin toggle is ON
    // — when OFF, no user sees the popup at all, even if their row
    // still says pending (the row flag is kept, so turning it back
    // ON shows the popup to users still waiting).
    welcomeBonusPending: welcomeBonusEnabled && u.welcomeBonusPending === 1,
    welcomeBonusAmountCents,
    // Face verification (owner order 2026-12-02): whether this user is
    // verified forever, and whether a scan is owed right now. While the
    // Admin toggle is OFF the status is always reported as "none" —
    // the whole scene is completely inactive and nothing leaks to the
    // client before the user clicks Continue on a withdrawal.
    faceVerified: u.faceVerified === 1,
    faceVerificationStatus: faceVerificationEnabled
      ? (u.faceVerificationStatus as "none" | "required" | "pending")
      : "none",
    createdAt: u.createdAt.toISOString(),
  };
}

/** Generates an Offer Token that no other user has (DB-unique column). */
async function uniqueOfferToken(db: DB): Promise<string> {
  let offerToken = `OT-${randomCode(10)}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const clash = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.offerToken, offerToken))
      .limit(1);
    if (!clash[0]) break;
    offerToken = `OT-${randomCode(10)}`;
  }
  return offerToken;
}

async function requireUser(ctx: Ctx, token: string): Promise<UserRow> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.token, token))
    .limit(1);
  const session = rows[0];
  if (!session || session.userId <= 0) throw new Error("Please sign in again.");
  const userRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, session.userId))
    .limit(1);
  const user = userRows[0];
  if (!user) throw new Error("Account not found. Please sign in again.");
  if (user.blocked === 1)
    throw new Error("This account has been blocked. Contact support via Help.");
  if (user.emailVerified !== 1)
    throw new Error("Please verify your email first.");
  return user;
}

async function requireAdmin(ctx: Ctx, token: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.token, token))
    .limit(1);
  const session = rows[0];
  if (!session || session.userId !== -1)
    throw new Error("Admin sign-in required.");
  const ageMs = Date.now() - session.createdAt.getTime();
  if (ageMs > 24 * 60 * 60 * 1000)
    throw new Error("Admin session expired. Sign in again.");
}

// Audit fix #19: one resolver for manual credit — the confirm
// lookup and the credit itself resolve the typed ref the exact
// same way (user code, then Offer Token, then email).
async function resolveManualCreditUser(
  db: DB,
  userRef: string,
): Promise<UserRow | null> {
  const ref = userRef.trim();
  let rows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.userCode, ref))
    .limit(1);
  if (!rows[0])
    rows = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.offerToken, ref))
      .limit(1);
  if (!rows[0])
    rows = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, ref.toLowerCase()))
      .limit(1);
  return rows[0] ?? null;
}

// ------------------------------------------------------- outbound help email
//
// Every new Help appeal is also emailed to the business inbox
// (info@tapone.store). There is no SMTP server in this stack, so mail is
// sent with the Resend HTTP API (plain fetch — no new dependency).
// BLOCKED ON KEY: this only runs when RESEND_API_KEY is set in the
// server environment (FadeHost → environment variables). Without the key
// the appeal is still saved and still shows in the admin Inbox — the
// email step is skipped and a warning is logged, never a user-facing
// failure. The owner creates the key at resend.com (free tier) and sets
// RESEND_API_KEY; HELP_EMAIL overrides the destination if ever needed.
const HELP_EMAIL_TO =
  process.env.HELP_EMAIL?.trim() || "info@tapone.store";

async function notifyHelpByEmail(args: {
  userName: string;
  userEmail: string;
  subject: string;
  body: string;
  imageUrl: string | null;
  messageId: number;
  // "Help appeal" (signed-in Help) or "Support message" (public
  // footer Support form, owner order 2026-12-13).
  label?: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    console.warn(
      "[tapone] RESEND_API_KEY is not set — help appeal #" +
        args.messageId +
        " was saved but NOT emailed to " +
        HELP_EMAIL_TO +
        ". Set RESEND_API_KEY in the server environment to enable it.",
    );
    return;
  }
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const kind = args.label ?? "Help appeal";
  const subjectLine =
    "New " + kind +
    (args.subject ? ": " + args.subject : "") +
    " — " +
    args.userName;
  const text =
    "A user sent a new " + kind + " on TapOne.\n\n" +
    "User: " +
    args.userName +
    " <" +
    args.userEmail +
    ">\n" +
    "Subject: " +
    (args.subject || "(none)") +
    "\n\n" +
    args.body +
    "\n\n" +
    (args.imageUrl
      ? "Attached image: " + args.imageUrl + "\n\n"
      : "") +
    "Status: Pending — approve it in Admin → Inbox after solving it.";
  try {
    const res = await safeFetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: "TapOne <info@tapone.store>",
        to: [HELP_EMAIL_TO],
        reply_to: args.userEmail,
        subject: subjectLine,
        text,
        html:
          "<p>A user sent a new " + kind + " on TapOne.</p>" +
          "<p><strong>User:</strong> " +
          esc(args.userName) +
          " &lt;" +
          esc(args.userEmail) +
          "&gt;</p>" +
          "<p><strong>Subject:</strong> " +
          esc(args.subject || "(none)") +
          "</p>" +
          "<p>" +
          esc(args.body).replace(/\n/g, "<br>") +
          "</p>" +
          (args.imageUrl
            ? '<p><strong>Attached image:</strong> <a href="' +
              esc(args.imageUrl) +
              '">view image</a></p>'
            : "") +
          "<p><strong>Status:</strong> Pending — approve it in Admin → Inbox after solving it.</p>",
      }),
    }, { timeoutMs: 10_000, maxBytes: 64 * 1024 });
    if (!res.ok) {
      console.warn(
        "[tapone] Help email to " +
          HELP_EMAIL_TO +
          " failed (" +
          res.status +
          "): " +
          res.text.slice(0, 300),
      );
    }
  } catch (e) {
    console.warn(
      "[tapone] Help email to " + HELP_EMAIL_TO + " failed: " + String(e),
    );
  }
}

// ------------------------------------------------------- outbound help reply
//
// When the admin replies to a Help appeal from Admin → Inbox, the reply
// is emailed DIRECTLY to the user, from the business address
// info@tapone.store. There is no in-site Mailbox any more (owner order
// 2026-11-26): the user sees only a note in Help — "Your reply will be
// sent to your email by TapOne." — and the reply itself lands in their
// email inbox. Best effort like notifyHelpByEmail: a mail failure never
// loses the reply itself (it is still saved in the admin Inbox thread).
async function notifyHelpReplyByEmail(args: {
  userName: string;
  userEmail: string;
  subject: string;
  body: string;
}): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    console.warn(
      "[tapone] RESEND_API_KEY is not set — help reply to " +
        args.userEmail +
        " was saved but NOT emailed. Set RESEND_API_KEY in the server environment to enable it.",
    );
    return;
  }
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const subjectLine =
    "TapOne Help — reply to your message" +
    (args.subject ? ": " + args.subject : "");
  // Branded like every other user email (logo + Hi {first name} +
  // Start Earning Now button); the reply text itself is unchanged.
  const branded = brandUserEmail({
    firstName: firstNameOf(args.userName),
    bodyText:
      args.body +
      "\n\n— The TapOne team\n\n(You sent a Help message on TapOne; this is our reply.)",
    bodyHtml:
      "<p>" +
      esc(args.body).replace(/\n/g, "<br>") +
      "</p>" +
      "<p>— The TapOne team</p>" +
      "<p><small>You sent a Help message on TapOne; this is our reply.</small></p>",
  });
  try {
    const res = await safeFetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: "TapOne <info@tapone.store>",
        to: [args.userEmail],
        subject: subjectLine,
        text: branded.text,
        html: branded.html,
      }),
    }, { timeoutMs: 10_000, maxBytes: 64 * 1024 });
    if (!res.ok) {
      console.warn(
        "[tapone] Help reply email to " +
          args.userEmail +
          " failed (" +
          res.status +
          "): " +
          res.text.slice(0, 300),
      );
    }
  } catch (e) {
    console.warn(
      "[tapone] Help reply email to " +
        args.userEmail +
        " failed: " +
        String(e),
    );
  }
}

// ------------------------------------------------- email + password login
//
// Email sign-up / login (owner order 2026-11-27) sits next to Google
// on the login page. Passwords are stored ONLY as a
// scrypt hash (salt + hash, never the password itself). A new email
// account activates ONLY after the owner of the address types the
// 6-digit code sent to that address; the code itself is never stored
// — only a salted scrypt hash bound to the email + purpose (fix #12:
// an unsalted SHA-256 of a 6-digit code is reversible from a leaked
// database in seconds) — and it lives 15 minutes with 5 attempts. Codes are sent with the same Resend setup as the Help
// mail, from the same business address (info@tapone.store).

const EMAIL_CODE_TTL_MS = 15 * 60 * 1000;
const EMAIL_CODE_MAX_ATTEMPTS = 5;
const EMAIL_CODE_RESEND_MS = 60 * 1000;

function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  if (email.length > 254) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$v1$${salt.toString("hex")}$${hash.toString("hex")}`;
}

async function verifyPassword(
  password: string,
  stored: string | null,
): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt" || parts[1] !== "v1")
    return false;
  try {
    const salt = Buffer.from(parts[2] ?? "", "hex");
    const expected = Buffer.from(parts[3] ?? "", "hex");
    if (salt.length === 0 || expected.length === 0) return false;
    const hash = (await scryptAsync(password, salt, expected.length)) as Buffer;
    if (hash.length !== expected.length) return false;
    return timingSafeEqual(hash, expected);
  } catch {
    return false;
  }
}

// ------------------------------------------------------- admin password
//
// Security fix 2026-12-14: the admin password used to have a
// hardcoded plaintext default in this public repo. Now there is no
// default: a password saved by the owner in Admin is stored only as
// a scrypt hash, and before one is saved the ADMIN_PASSWORD
// environment value is the only way in (it is hashed into settings
// on first successful login). A previously saved plaintext password
// still works once and is migrated to a hash on that login — except
// the old public default itself, which is refused forever (only its
// SHA-256 digest is kept here, to recognise and reject it).
const OLD_PUBLIC_ADMIN_PASSWORD_SHA256 =
  "7bb5c55b35f076b1aa6dd87c37e7a1024090ce76590bb79feac44ab44aa0314c";

function isOldPublicAdminPassword(candidate: string): boolean {
  return (
    createHash("sha256").update(candidate).digest("hex") ===
    OLD_PUBLIC_ADMIN_PASSWORD_SHA256
  );
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Checks an admin username + password against the saved settings
 *  (scrypt hash, legacy plaintext, or the ADMIN_PASSWORD env value
 *  before one is saved). Shared by adminLogin and the security
 *  question set/remove actions, which re-ask the current password. */
async function verifyAdminCredentials(
  settings: Record<string, string>,
  username: string,
  password: string,
): Promise<{ ok: boolean; migrateToHash: boolean }> {
  if (username !== (settings["admin_username"] ?? ""))
    return { ok: false, migrateToHash: false };
  const stored = settings["admin_password"] ?? "";
  if (stored.startsWith("scrypt$v1$"))
    return { ok: await verifyPassword(password, stored), migrateToHash: false };
  if (stored !== "") {
    const ok =
      !isOldPublicAdminPassword(password) &&
      timingSafeStringEqual(password, stored);
    return { ok, migrateToHash: ok };
  }
  const envPassword = process.env.ADMIN_PASSWORD ?? "";
  const ok =
    envPassword !== "" &&
    !isOldPublicAdminPassword(password) &&
    timingSafeStringEqual(password, envPassword);
  return { ok, migrateToHash: ok };
}

// ------------------------------------------------- admin security question
//
// Owner fix #45 (2026-12-16): an optional second step on the Admin
// login — after the username + password prove correct, the owner
// answers his own security question before a session is issued. The
// question is set/changed/removed from Admin → Settings (current
// password re-asked); the answer is stored ONLY as a scrypt hash of
// its normalized form (trimmed, lower-cased, spaces collapsed), so
// "  Blue   Sky " and "blue sky" match but the answer itself is
// never readable anywhere. The question is revealed only after a
// correct password — a stranger never sees it.
//
// Recovery: setting/changing the question issues a one-time recovery
// code (shown once in Admin, stored only as a scrypt hash). If the
// owner forgets the answer, the code signs him in once and turns
// the security question OFF, so he can set a fresh one from Admin —
// he can never be locked out for good, and a used code never works
// twice. Wrong answers/codes count toward the same 5-attempt /
// 15-minute login lockout as a wrong password.
function normalizeSecurityAnswer(raw: string): string {
  return raw.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function adminSecurityQuestionFrom(
  settings: Record<string, string>,
): string {
  const question = (settings["admin_security_question"] ?? "").trim();
  const answerHash = settings["admin_security_answer"] ?? "";
  // Both halves must exist; a half-saved scene reads as OFF so the
  // owner is never locked out by corrupt settings.
  return question && answerHash.startsWith("scrypt$v1$") ? question : "";
}

async function clearAdminSecurityQuestion(
  db: DB,
  extra: unknown[] = [],
): Promise<void> {
  // One batch (#44): question + answer + recovery clear together,
  // so a crash can never leave the old recovery code valid against
  // a half-cleared question.
  await saveSettingsAtomic(
    db,
    [
      ["admin_security_question", ""],
      ["admin_security_answer", ""],
      ["admin_security_recovery", ""],
    ],
    extra,
  );
}

/** Plain Resend send, shared by the code mails below. Best effort:
 *  returns false (and logs) when the key is missing or the send
 *  fails — the caller turns that into a user-facing message. */
async function sendResendEmail(args: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    console.warn(
      "[tapone] RESEND_API_KEY is not set — email to " +
        args.to +
        " was NOT sent. Set RESEND_API_KEY in the server environment to enable it.",
    );
    return false;
  }
  try {
    const res = await safeFetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: "TapOne <info@tapone.store>",
        to: [args.to],
        subject: args.subject,
        text: args.text,
        html: args.html,
      }),
    }, { timeoutMs: 10_000, maxBytes: 64 * 1024 });
    if (!res.ok) {
      console.warn(
        "[tapone] Email to " +
          args.to +
          " failed (" +
          res.status +
          "): " +
          res.text.slice(0, 300),
      );
      return false;
    }
    return true;
  } catch (e) {
    console.warn("[tapone] Email to " + args.to + " failed: " + String(e));
    return false;
  }
}

// ------------------------------------------------------- branded user email
//
// Every email TapOne sends to a USER shares one branded wrapper (owner
// order 2026-12-01, from the Freelancer email he showed): the TapOne
// squirrel logo + "TapOne" at the top, a personal "Hi {first name},"
// greeting, and a yellow "Start Earning Now" button linking to the
// live site below the message. The message/code content itself is
// unchanged — only the header + greeting + footer wrap it. The
// plain-text version carries the same greeting and a link line (text
// mail cannot show images or buttons). The internal admin alert
// (notifyHelpByEmail, to info@tapone.store) is NOT wrapped: it is an
// alert to the owner, not a message to a user.
const TAPONE_LOGO_URL =
  "https://raw.githubusercontent.com/ahmeetrades-coder/tapone/main/client/src/assets/squirrel-logo-small.webp";
const TAPONE_SITE_URL = "https://www.tapone.store";

/** First word of a stored name ("Mohammed Ahmed" -> "Mohammed"). */
export function firstNameOf(name: string): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Wraps already-built body content in the shared TapOne email brand. */
export function brandUserEmail(args: {
  firstName: string; // "" -> plain "Hi," (the old behaviour)
  bodyHtml: string; // already-escaped inner content
  bodyText: string; // plain-text inner content
}): { text: string; html: string } {
  const greet = args.firstName ? `Hi ${args.firstName},` : "Hi,";
  return {
    text:
      greet +
      "\n\n" +
      args.bodyText +
      "\n\nStart earning now: " +
      TAPONE_SITE_URL,
    html:
      '<div style="font-family:Arial,Helvetica,sans-serif;color:#333333;max-width:560px;margin:0 auto;">' +
      '<div style="padding:8px 0 16px;">' +
      '<img src="' +
      TAPONE_LOGO_URL +
      '" alt="TapOne" width="40" height="40" style="vertical-align:middle;border:0;" />' +
      '<span style="font-size:22px;font-weight:bold;vertical-align:middle;margin-left:8px;">TapOne</span>' +
      "</div>" +
      "<p>" +
      escapeHtml(greet) +
      "</p>" +
      args.bodyHtml +
      '<div style="text-align:center;padding:24px 0 8px;">' +
      '<a href="' +
      TAPONE_SITE_URL +
      '" style="display:inline-block;background:#f7cb05;color:#333333;font-weight:bold;text-decoration:none;padding:12px 28px;border-radius:8px;">Start Earning Now</a>' +
      "</div>" +
      "</div>",
  };
}

/** What a 6-digit code is for. Only two purposes exist: "signup"
 *  (email sign-up verification) and "reset" (forgot-password reset).
 *  The Profile change-password flow — and its "change" purpose — were
 *  removed completely by owner order 2026-11-27, so no code is ever
 *  issued or checked for it any more. One live code per (email,
 *  purpose), so the two flows never overwrite each other's codes. */
type EmailCodePurpose = "signup" | "reset";

// Face verification emails (owner order 2026-12-02): the user is told
// by email AND by bell notification at each step — when the scan is
// first required, and when the owner approves or rejects it. Branded
// like every other user email (logo + Hi {first name} + Start Earning
// Now button). Best-effort: sendResendEmail returns false (no throw)
// when no Resend key is set, so a missing key never breaks the flow.
async function sendFaceVerificationEmail(
  user: UserRow,
  stage: "required" | "approved" | "rejected",
): Promise<boolean> {
  const subject =
    stage === "required"
      ? "Verify your identity to withdraw — TapOne"
      : stage === "approved"
        ? "Your TapOne verification was approved"
        : "Your TapOne verification was rejected";
  const bodyText =
    stage === "required"
      ? "Before your withdrawal can be sent, please complete a quick face scan. Open TapOne and tap the notification to start the scan. Your withdrawal is waiting until the review is done — usually within 24 hours."
      : stage === "approved"
        ? "Your face verification was approved — you are verified and can withdraw anytime now. Your withdrawal is now in the queue."
        : "Your face verification was rejected. The withdrawal amount has been returned to your balance. Please complete the face scan again and request your withdrawal.";
  const bodyHtml = "<p>" + escapeHtml(bodyText) + "</p>";
  const branded = brandUserEmail({
    firstName: firstNameOf(user.name),
    bodyText,
    bodyHtml,
  });
  return sendResendEmail({
    to: user.email,
    subject,
    text: branded.text,
    html: branded.html,
  });
}

function sendVerificationCodeEmail(
  email: string,
  code: string,
  purpose: EmailCodePurpose,
  firstName = "",
): Promise<boolean> {
  const subject =
    purpose === "reset"
      ? "Your TapOne password reset code"
      : "Your TapOne verification code";
  const line =
    purpose === "reset"
      ? "You asked to reset your TapOne password. Use this code to set a new password:"
      : "Use this code to verify your email and activate your TapOne account:";
  const branded = brandUserEmail({
    firstName,
    bodyText:
      line +
      "\n\n" +
      code +
      "\n\nThis code expires in 15 minutes. If you did not ask for this, ignore this email.\n\n— The TapOne team",
    bodyHtml:
      "<p>" +
      line +
      "</p><p style=\"font-size:24px;font-weight:bold;letter-spacing:4px;\">" +
      code +
      "</p><p>This code expires in 15 minutes. If you did not ask for this, ignore this email.</p><p>— The TapOne team</p>",
  });
  return sendResendEmail({
    to: email,
    subject,
    text: branded.text,
    html: branded.html,
  });
}

/**
 * Issues a fresh 6-digit code for (email, purpose): deletes every
 * older row for that pair, stores only a salted scrypt hash of the
 * code bound to (email, purpose), and emails the code. Returns
 * "sent" when the mail went out, "unavailable" when Resend is not
 * set up or the send failed, and "too_soon" when a code was sent
 * less than a minute ago (the caller tells the user to wait — no
 * second mail is sent). `pending` carries a re-signup's typed
 * password hash + username: they are stored on the code row and
 * applied to the account ONLY when the code is verified (fix #12 —
 * before, re-signing up with someone else's unverified email changed
 * that account's password/username with no proof of the inbox).
 * Issuing is serialised per (email, purpose) so concurrent requests
 * cannot each pass the one-minute check and send several mails.
 */
const emailCodeIssueChains = new Map<string, Promise<unknown>>();
async function issueEmailCode(
  db: DB,
  email: string,
  purpose: EmailCodePurpose,
  pending?: {
    passwordHash: string;
    name: string;
    referralCode?: string | null;
  },
): Promise<"sent" | "unavailable" | "too_soon"> {
  const key = `${purpose}:${email}`;
  const priorChain = emailCodeIssueChains.get(key) ?? Promise.resolve();
  const run = priorChain.then(() =>
    issueEmailCodeInner(db, email, purpose, pending),
  );
  const settled = run.catch(() => undefined);
  emailCodeIssueChains.set(key, settled);
  try {
    return await run;
  } finally {
    if (emailCodeIssueChains.get(key) === settled)
      emailCodeIssueChains.delete(key);
  }
}

async function issueEmailCodeInner(
  db: DB,
  email: string,
  purpose: EmailCodePurpose,
  pending?: {
    passwordHash: string;
    name: string;
    referralCode?: string | null;
  },
): Promise<"sent" | "unavailable" | "too_soon"> {
  const now = new Date();
  const prior = await db
    .select()
    .from(schema.emailVerifications)
    .where(
      and(
        eq(schema.emailVerifications.email, email),
        eq(schema.emailVerifications.purpose, purpose),
      ),
    )
    .orderBy(desc(schema.emailVerifications.id))
    .limit(1);
  if (
    prior[0] &&
    now.getTime() - prior[0].createdAt.getTime() < EMAIL_CODE_RESEND_MS
  ) {
    return "too_soon";
  }
  // Full 000000–999999 range, always shown as 6 digits (owner rule:
  // the code stays 6 digits).
  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  await db
    .delete(schema.emailVerifications)
    .where(
      and(
        eq(schema.emailVerifications.email, email),
        eq(schema.emailVerifications.purpose, purpose),
      ),
    );
  await db.insert(schema.emailVerifications).values({
    email,
    codeHash: await hashPassword(`${email}:${purpose}:${code}`),
    purpose,
    attempts: 0,
    // A plain resend carries the pending re-signup credentials
    // forward instead of dropping them with the old code row.
    pendingPasswordHash:
      pending?.passwordHash ?? prior[0]?.pendingPasswordHash ?? null,
    pendingName: pending?.name ?? prior[0]?.pendingName ?? null,
    // Fresh audit #54: the invite code typed at (re-)signup rides
    // the code row too - the unverified row's referredById is
    // never trusted at activation. A plain resend carries it
    // forward; a fresh (re-)signup replaces it (null = no invite).
    pendingReferralCode:
      pending !== undefined
        ? (pending.referralCode ?? null)
        : (prior[0]?.pendingReferralCode ?? null),
    expiresAt: new Date(now.getTime() + EMAIL_CODE_TTL_MS),
  });
  // Greet the user by first name from their own stored row, so the
  // code mail is branded like every other user email. A missing row
  // falls back to plain "Hi," (the old behaviour).
  const userRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .limit(1);
  const firstName = userRows[0] ? firstNameOf(userRows[0].name) : "";
  const sent = await sendVerificationCodeEmail(email, code, purpose, firstName);
  return sent ? "sent" : "unavailable";
}

type CodeCheck =
  | "ok"
  | "not_found"
  | "expired"
  | "wrong"
  | "too_many";
type CodeCheckResult = {
  status: CodeCheck;
  pendingPasswordHash: string | null;
  pendingName: string | null;
  pendingReferralCode: string | null;
};

/** Deletes every code row for (email, purpose). Used whenever a code
 *  reaches a terminal outcome (used, expired, or guessed too many
 *  times) so no older code for the same address stays live behind
 *  it — a code is a single-factor credential, and only the newest
 *  one may ever work. */
async function deleteCodes(
  db: DB,
  email: string,
  purpose: EmailCodePurpose,
): Promise<void> {
  await db
    .delete(schema.emailVerifications)
    .where(
      and(
        eq(schema.emailVerifications.email, email),
        eq(schema.emailVerifications.purpose, purpose),
      ),
    );
}

/**
 * Checks a 6-digit code against the live row for (email, purpose).
 * The attempt is claimed FIRST with one guarded atomic increment
 * (fix #12: the old read-modify-write let concurrent guesses each
 * read attempts=0 and all get through, far past the 5 limit), so at
 * most 5 guesses — right or wrong — are ever checked against one
 * code. An expired row is dead. "ok" consumes the row with a
 * guarded delete so the same code can never succeed twice, and
 * returns any pending re-signup password/name for the caller to
 * apply now that the inbox is proven.
 */
async function checkEmailCode(
  db: DB,
  email: string,
  purpose: EmailCodePurpose,
  code: string,
): Promise<CodeCheckResult> {
  const none = {
    pendingPasswordHash: null,
    pendingName: null,
    pendingReferralCode: null,
  };
  const rows = await db
    .select()
    .from(schema.emailVerifications)
    .where(
      and(
        eq(schema.emailVerifications.email, email),
        eq(schema.emailVerifications.purpose, purpose),
      ),
    )
    .orderBy(desc(schema.emailVerifications.id))
    .limit(1);
  const row = rows[0];
  if (!row) return { status: "not_found", ...none };
  if (row.expiresAt.getTime() < Date.now()) {
    await deleteCodes(db, email, purpose);
    return { status: "expired", ...none };
  }
  const claimed = await db
    .update(schema.emailVerifications)
    .set({ attempts: sql`${schema.emailVerifications.attempts} + 1` })
    .where(
      and(
        eq(schema.emailVerifications.id, row.id),
        lt(schema.emailVerifications.attempts, EMAIL_CODE_MAX_ATTEMPTS),
        gt(schema.emailVerifications.expiresAt, new Date()),
      ),
    )
    .returning({ attempts: schema.emailVerifications.attempts });
  if (!claimed[0]) {
    // Attempts exhausted (or the row expired/was consumed between
    // the read and the claim). Do NOT delete here: a correct guess
    // that already claimed one of the 5 attempts may still be
    // verifying, and deleting would kill it. The row stays at the
    // cap, so every later guess fails this same claim.
    return { status: "too_many", ...none };
  }
  const ok = await verifyPassword(
    `${email}:${purpose}:${code.trim()}`,
    row.codeHash,
  );
  if (!ok) {
    if (claimed[0].attempts >= EMAIL_CODE_MAX_ATTEMPTS) {
      // Cap reached: later guesses fail the claim above. No delete
      // here either — an in-flight correct guess must still win.
      return { status: "too_many", ...none };
    }
    return { status: "wrong", ...none };
  }
  const consumed = await db
    .delete(schema.emailVerifications)
    .where(eq(schema.emailVerifications.id, row.id))
    .returning({ id: schema.emailVerifications.id });
  if (!consumed[0]) return { status: "not_found", ...none };
  await deleteCodes(db, email, purpose);
  return {
    status: "ok",
    pendingPasswordHash: row.pendingPasswordHash,
    pendingName: row.pendingName,
    pendingReferralCode: row.pendingReferralCode,
  };
}

/** Rate limits for code guessing + code mail (fix #12, reworked
 *  fresh audit #45): password reset had no cap at all (~1
 *  mail/minute to any inbox, forever), and fresh codes could be
 *  minted to keep guessing past the per-code 5 attempts. The
 *  first caps keyed on the email alone and counted every
 *  unauthenticated request — so a stranger could burn a victim's
 *  whole signup/reset mail quota (and code-guess quota) without
 *  proving anything, and the real owner then got no code for an
 *  hour. Now the tight caps key on email+connection together,
 *  mail quota is recorded only when a code is actually issued,
 *  and a much higher per-email ceiling still bounds total mail /
 *  guesses to one inbox under a distributed attack. The victim
 *  on their own connection is unaffected by an attacker's burn. */
const CODE_MAIL_PAIR_MAX_PER_HOUR = 5;
const CODE_MAIL_EMAIL_MAX_PER_HOUR = 20;
const CODE_GUESS_PAIR_MAX_PER_HOUR = 20;
const CODE_GUESS_EMAIL_MAX_PER_HOUR = 100;
function checkCodeGuessRate(ctx: Ctx, email: string, purpose: EmailCodePurpose): void {
  const ip = clientIpFromCtx(ctx);
  if (ip) checkRateLimit("code-guess-ip", ip, 60, HOUR_MS, RATE_LIMIT_MESSAGE);
  checkRateLimit(
    `code-guess-${purpose}-pair`,
    `${email}|${ip ?? "unknown"}`,
    CODE_GUESS_PAIR_MAX_PER_HOUR,
    HOUR_MS,
    RATE_LIMIT_MESSAGE,
  );
  checkRateLimit(
    `code-guess-${purpose}`,
    email,
    CODE_GUESS_EMAIL_MAX_PER_HOUR,
    HOUR_MS,
    RATE_LIMIT_MESSAGE,
  );
}
/** Peek only — records nothing, so probing/validation failures
 *  never burn a victim's mail quota. */
function checkCodeMailQuota(ctx: Ctx, email: string): void {
  const ip = clientIpFromCtx(ctx);
  if (
    rateLimitExceeded(
      "code-mail-pair",
      `${email}|${ip ?? "unknown"}`,
      CODE_MAIL_PAIR_MAX_PER_HOUR,
      HOUR_MS,
    ) ||
    rateLimitExceeded(
      "code-mail-email",
      email,
      CODE_MAIL_EMAIL_MAX_PER_HOUR,
      HOUR_MS,
    )
  )
    throw new Error(RATE_LIMIT_MESSAGE);
}
/** Issues a code under the mail quota: peek, issue, and record
 *  the spend only when a code was actually minted (sent, or the
 *  mail provider failed after the code was created). A
 *  "too_soon" answer spends nothing. */
async function issueEmailCodeRateLimited(
  db: DB,
  ctx: Ctx,
  email: string,
  purpose: EmailCodePurpose,
  pending?: {
    passwordHash: string;
    name: string;
    referralCode?: string | null;
  },
): Promise<"sent" | "unavailable" | "too_soon"> {
  checkCodeMailQuota(ctx, email);
  const issued = await issueEmailCode(db, email, purpose, pending);
  if (issued !== "too_soon") {
    const ip = clientIpFromCtx(ctx);
    recordRateLimitHit(
      "code-mail-pair",
      `${email}|${ip ?? "unknown"}`,
      HOUR_MS,
    );
    recordRateLimitHit("code-mail-email", email, HOUR_MS);
  }
  return issued;
}

/** Creates a signed-in session for an already-loaded user row. */
async function issueSession(
  db: DB,
  ctx: Ctx,
  user: UserRow,
  settings: Record<string, string>,
  guard: {
    email?: string;
    passwordHash?: string | null;
    onStale?: "blocked" | "wrong-password";
  } = {},
): Promise<SignInResult> {
  const token = newToken("sess");
  // Guarded insert (#43): if a block / password reset / login reset
  // landed while this sign-in was verifying, no session is issued.
  if (!(await insertUserSessionIfCurrent(db, token, user.id, guard))) {
    if (guard.onStale === "wrong-password") {
      const now = await db
        .select({ blocked: schema.users.blocked })
        .from(schema.users)
        .where(eq(schema.users.id, user.id))
        .limit(1);
      if (now[0]?.blocked !== 1)
        throw new Error("Wrong email or password.");
    }
    return { status: "blocked", token: null, user: null };
  }
  // One-time proof-rewards invite (owner order 2026-11-28): a user
  // who still has a proof task incomplete gets the invite in their
  // notification bell once per message version — this covers both
  // email sign-up (via verifyEmailCode) and email sign-in, since both
  // come through here. A failure here must never break sign-in, so it
  // is swallowed: the user simply gets the invite on their next
  // sign-in instead.
  try {
    await maybeSendProofInviteNotification(db, user.id, settings);
  } catch {
    // Invite is best-effort; the sign-in above already succeeded.
  }
  ctx.invalidateQueries();
  return {
    status: "ok",
    token,
    user: publicUser(
          user,
          levelConfigFrom(settings).titles,
          welcomeBonusAmountFrom(settings),
          welcomeBonusEnabledFrom(settings),
          faceVerificationEnabledFrom(settings),
        ),
  };
}

// ------------------------------------------------- proof invite notice
//
// One-time proof-rewards invite notification (owner order
// 2026-11-28): when a user signs up or logs in and still has a
// proof task incomplete (Facebook follow / Trustpilot review not
// yet approved), they get ONE message in their notification bell
// about the two tasks and the reward. It uses the EXISTING bell —
// the announcements table already has per-user rows (userId set)
// and getAnnouncements already shows them with the unread badge,
// so no new bell, no new client code and no new table for the
// message itself was needed. Only the once-only record is new
// (proof_notification_sends, one row per user per message version).
//
// Once-only rule: the message text lives in Admin → Settings
// (proof_notification_message) with a version number
// (proof_notification_version) that bumps by 1 whenever the owner
// edits the text. A user gets a version once, ever: the send row
// and the bell row are written in ONE batch, and the UNIQUE index
// on (user_id, version) makes that batch fail if the row already
// exists — so a repeat login, or two logins at the same instant,
// can never create a second copy. Editing the message creates a
// new version, so users who still have a task left get the new
// text once; users who already saw that version, or who finished
// BOTH tasks, never get it. The amounts in the text are rendered
// from the current Admin amounts at send time ({facebook_amount} /
// {trustpilot_amount} → $0.10, {total_amount} → $0.20 by default),
// so raising an amount never leaves the sent text lying. Fix round
// 2 (2026-11-29): the notification is version 2 and title-only —
// every user with a task left gets it once, even if they already
// saw the long v1 text. The once-only rule is unchanged.
// The exact v1 invite text (the built-in default before fix round 2,
// 2026-11-29). If the stored setting still holds it, the owner never
// set a custom message — treat it as empty, so the outcome never
// depends on stale DB state.
const LEGACY_PROOF_INVITE_MESSAGE =
  "Complete two quick tasks and earn {facebook_amount} each: follow TapOne on Facebook and review TapOne on Trustpilot. Open Redeem Code, submit your screenshot for each task, and the reward will be added to your balance once approved.";

// Effective invite description: "" means the notification is the
// title alone ("Two quick tasks — earn $0.20") with no description
// line (owner order 2026-11-29).
function effectiveProofInviteMessage(settings: Record<string, string>): string {
  const stored = settings["proof_notification_message"];
  if (stored === undefined || stored === LEGACY_PROOF_INVITE_MESSAGE) return "";
  return stored;
}

// Effective invite version: the title-only notification is version
// 2. While the message is still the legacy v1 text (or empty /
// unset), never report below 2, so every user with a task left gets
// it once even if they already saw the long v1.
function effectiveProofInviteVersion(settings: Record<string, string>): number {
  const stored = settings["proof_notification_message"];
  const v = settingInt(settings, "proof_notification_version");
  if (stored === undefined || stored === LEGACY_PROOF_INVITE_MESSAGE || stored === "") return Math.max(v, 2);
  return v;
}
function renderProofInviteMessage(
  settings: Record<string, string>,
): { title: string; body: string } {
  const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const facebookCents = settingInt(settings, "facebook_proof_amount_cents");
  const trustpilotCents = settingInt(settings, "trustpilot_proof_amount_cents");
  // Placeholders rendered from the current Admin amounts at send
  // time — {total_amount} is the two rewards added together (fix
  // round 1, 2026-11-28). Older placeholders still work in a custom
  // Admin text.
  const render = (text: string) =>
    text
      .replaceAll("{facebook_amount}", money(facebookCents))
      .replaceAll("{trustpilot_amount}", money(trustpilotCents))
      .replaceAll("{total_amount}", money(facebookCents + trustpilotCents));
  // Title-only default (fix round 2, 2026-11-29 — owner order: no
  // description line in the notification at all). With default
  // amounts the title reads "Two quick tasks — earn $0.20". The
  // description comes only from the Admin textarea, if the owner
  // ever writes one; editing it bumps the version and the new text
  // goes out once, as before.
  const template = effectiveProofInviteMessage(settings);
  return { title: render("Two quick tasks — earn {total_amount}"), body: render(template) };
}

async function maybeSendProofInviteNotification(
  db: DB,
  userId: number,
  settings: Record<string, string>,
): Promise<void> {
  // Finished both tasks? Never invited again.
  const mine = await db
    .select()
    .from(schema.proofSubmissions)
    .where(eq(schema.proofSubmissions.userId, userId));
  const done = (kind: "facebook_follow" | "trustpilot_review") =>
    mine.some((r) => r.kind === kind && r.status === "approved");
  if (done("facebook_follow") && done("trustpilot_review")) return;
  const version = effectiveProofInviteVersion(settings);
  const { title, body } = renderProofInviteMessage(settings);
  // The send row IS the lock: both rows land in one batch, and the
  // UNIQUE index on (user_id, version) fails the batch when this
  // user already got this version — that failure means "already
  // sent", not an error, so it is swallowed here.
  try {
    const [first, ...rest] = [
      db
        .insert(schema.proofNotificationSends)
        .values({ userId, version }),
      db.insert(schema.announcements).values({
        kind: "announcement",
        userId,
        title,
        body,
        // Tap → Redeem Code ("contact"), where the two task cards
        // live (owner order 2026-11-28).
        target: "contact",
      }),
    ] as BatchItem<"sqlite">[];
    if (first) await db.batch([first, ...rest]);
  } catch {
    // Already sent this version (unique index) — nothing to do.
  }
}


// ------------------------------------------------------- network detection

interface GeoResult {
  ip: string | null;
  countryCode: string | null;
  countryName: string | null;
  flagEmoji: string | null;
  isp: string | null;
  vpnSuspected: boolean;
}

// SPEED (owner order 2026-12-09): geo lookups hit ipwho.is (external,
// ~150–1100ms per call) and getManyWaysGames calls lookupGeo whenever
// the visitor's country is not known yet — which used to happen on
// every tab switch. Cache each IP's result in-process for 5 minutes
// (a country never changes within minutes); the fallback is cached
// too, so a down/slow ipwho.is cannot stall every request.
const geoCache = new Map<string, { at: number; result: GeoResult }>();
const GEO_CACHE_TTL_MS = 5 * 60 * 1000;
// Hard bound (fresh audit #32): the cache key is the visitor IP, so
// rotating IPs grew this map without limit. 5,000 entries is far
// above real concurrent visitors; beyond it the least recently
// used entry goes (hits refresh recency below).
const GEO_CACHE_MAX_ENTRIES = 5000;

async function lookupGeo(
  ip: string | null,
  opts?: { vpnCheck?: boolean },
): Promise<GeoResult> {
  const fallback: GeoResult = {
    ip,
    countryCode: null,
    countryName: null,
    flagEmoji: null,
    isp: null,
    vpnSuspected: false,
  };
  const vpnCheck = opts?.vpnCheck !== false;
  // Cache key separates country-only lookups (games carousel) from
  // full VPN-checked ones, so a country-only result can never be
  // reused as a "No VPN" answer at sign-up.
  const cacheKey = `${ip ?? "self"}:${vpnCheck ? "vpn" : "geo"}`;
  const cached = geoCache.get(cacheKey);
  if (cached && Date.now() - cached.at < GEO_CACHE_TTL_MS) {
    // Refresh recency so the hard cap evicts cold IPs, not hot ones.
    geoCache.delete(cacheKey);
    geoCache.set(cacheKey, cached);
    return cached.result;
  }
  const done = (result: GeoResult): GeoResult => {
    geoCache.delete(cacheKey);
    geoCache.set(cacheKey, { at: Date.now(), result });
    while (geoCache.size > GEO_CACHE_MAX_ENTRIES) {
      const oldest = geoCache.keys().next().value;
      if (oldest === undefined) break;
      geoCache.delete(oldest);
    }
    return result;
  };
  try {
    const url = ip ? `https://ipwho.is/${encodeURIComponent(ip)}` : "https://ipwho.is/";
    const res = await safeFetch(
      url,
      { headers: { accept: "application/json" } },
      { timeoutMs: 5000, maxBytes: 64 * 1024 },
    );
    if (!res.ok) return done(fallback);
    const data = res.json() as {
      success?: boolean;
      ip?: string;
      country_code?: string;
      country?: string;
      flag?: { emoji?: string };
      connection?: { asn?: number; org?: string; isp?: string };
    };
    if (data.success === false) return done(fallback);
    const org = `${data.connection?.org ?? ""} ${data.connection?.isp ?? ""}`;
    const resolvedIp = data.ip ?? ip;
    let vpnSuspected = isVpnOrg(org, data.connection?.asn ?? null);
    // Premium VPNs exit through hosting orgs with no VPN word in
    // the name, so when keywords/ASN say clean, ask proxycheck.io
    // (free, no key needed) before answering "No VPN". Skipped
    // for country-only lookups to save the free daily quota.
    if (!vpnSuspected && vpnCheck && resolvedIp)
      vpnSuspected = await checkProxycheck(resolvedIp);
    return done({
      ip: resolvedIp,
      countryCode: data.country_code ?? null,
      countryName: data.country ?? null,
      flagEmoji: data.flag?.emoji ?? null,
      isp: org.trim() || null,
      vpnSuspected,
    });
  } catch {
    return done(fallback);
  }
}

// Audit fix #3 (2026-12-17): country/VPN are decided ONLY from the
// IP the server itself observed on the request (ctx.clientIp, set in
// server.ts from the Cloudflare/socket connection). Any ip/country a
// client sends in args is ignored — a forged args.ip previously let a
// visitor lock any country with no VPN flag. With no server-observed
// IP the country stays unknown; we never look up the server's own
// egress IP (lookupGeo(null)) and call that the visitor's country.
// A real VPN still signs up normally — its exit IP is what the server
// observes, so the account is created and vpnSuspected flags it.
async function lookupGeoForRequest(
  ctx: Ctx,
  opts?: { vpnCheck?: boolean },
): Promise<GeoResult> {
  const ip = clientIpFromCtx(ctx);
  if (!ip)
    return {
      ip: null,
      countryCode: null,
      countryName: null,
      flagEmoji: null,
      isp: null,
      vpnSuspected: false,
    };
  return lookupGeo(ip, opts);
}

// ------------------------------------------------------- withdraw methods

interface MethodField {
  key: string;
  label: string;
}
interface MethodDef {
  id: string;
  label: string;
  fields: MethodField[];
  /**
   * Logo image link (owner-added methods). Built-in methods carry
   * null here — the client renders their official bundled logos by
   * method id (METHOD_LOGOS in client/src/lib.tsx).
   */
  imageUrl?: string | null;
}

const NAME_FIELD: MethodField = { key: "accountName", label: "Account holder name" };

const METHODS: Record<string, MethodDef> = {
  easypaisa: {
    id: "easypaisa",
    label: "Easypaisa",
    fields: [NAME_FIELD, { key: "accountNumber", label: "Easypaisa mobile number" }],
  },
  jazzcash: {
    id: "jazzcash",
    label: "JazzCash",
    fields: [NAME_FIELD, { key: "accountNumber", label: "JazzCash mobile number" }],
  },
  bank: {
    id: "bank",
    label: "Bank Transfer",
    fields: [
      { key: "bankName", label: "Bank name" },
      NAME_FIELD,
      { key: "accountNumber", label: "Account number / IBAN" },
    ],
  },
  bank_ach: {
    id: "bank_ach",
    label: "Bank Transfer (ACH)",
    fields: [
      { key: "bankName", label: "Bank name" },
      NAME_FIELD,
      { key: "routingNumber", label: "Routing number" },
      { key: "accountNumber", label: "Account number" },
    ],
  },
  paypal: {
    id: "paypal",
    label: "PayPal",
    fields: [{ key: "email", label: "PayPal email" }],
  },
  binance: {
    id: "binance",
    label: "Binance USDT",
    fields: [{ key: "wallet", label: "Binance USDT address / UID" }],
  },
  wise: {
    id: "wise",
    label: "Wise",
    fields: [{ key: "email", label: "Wise email" }],
  },
  payoneer: {
    id: "payoneer",
    label: "Payoneer",
    fields: [{ key: "email", label: "Payoneer email" }],
  },
  upi: {
    id: "upi",
    label: "UPI",
    fields: [NAME_FIELD, { key: "upiId", label: "UPI ID" }],
  },
};

/** Owner scope (2026-12-17, fresh audit #27): ONLY payout fields
 *  that ask for an email (PayPal, Payoneer, Wise, and any owner-added
 *  custom field whose key/label says email) get checked, and the
 *  ONLY check is that the value contains "@" with something before
 *  and after it — business emails and every kind are allowed, no
 *  domain/dot format is required. A bare name like "ahmed" is
 *  rejected. Every other field (mobile number, wallet, UPI ID,
 *  account number…) is untouched. */
function isEmailPayoutField(field: MethodField): boolean {
  return /email/i.test(field.key) || /\bemail\b/i.test(field.label);
}

function hasEmailAtSign(value: string): boolean {
  const v = value.trim();
  const at = v.indexOf("@");
  return at > 0 && at < v.length - 1;
}

// Built-in withdraw method sets per country (owner spec 2026-11-21,
// superseding the earlier lists): Pakistan — Easypaisa, JazzCash,
// Binance, Payoneer. India — Payoneer, UPI, PayPal + Bank Transfer.
// USA — PayPal, Bank Transfer (ACH), Wise, Payoneer, Binance USDT.
// UK — PayPal, Bank Transfer, Wise, Payoneer. Every other country —
// PayPal + Bank Transfer + Wise. The owner can REPLACE any of these
// sets from Admin → Withdraw Methods (stored in the
// withdraw_methods_json setting) without a redeploy — see
// builtinMethodIdsFor below.
const METHODS_BY_COUNTRY: Record<string, string[]> = {
  PK: ["easypaisa", "jazzcash", "binance", "payoneer"],
  US: ["paypal", "bank_ach", "wise", "payoneer", "binance"],
  GB: ["paypal", "bank", "wise", "payoneer"],
  IN: ["payoneer", "upi", "paypal", "bank"],
};
const DEFAULT_METHOD_IDS = ["paypal", "bank", "wise"];

/** The owner's Admin → Withdraw Methods override of the built-in
 *  per-country sets, parsed from the withdraw_methods_json setting.
 *  Keys are ISO country codes or "DEFAULT"; values are method ids
 *  from the METHODS catalogue (unknown ids are dropped). A malformed
 *  setting yields no overrides — the code table above applies. */
function builtinMethodsOverride(
  settings: Record<string, string>,
): Record<string, string[]> {
  const raw = (settings["withdraw_methods_json"] ?? "").trim();
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    const out: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      const ids = value.filter(
        (v): v is string => typeof v === "string" && METHODS[v] != null,
      );
      out[key.toUpperCase()] = [...new Set(ids)];
    }
    return out;
  } catch {
    return {};
  }
}

/** Built-in method ids for a country: the owner's admin override for
 *  that country (or for DEFAULT) wins over the code table. */
function builtinMethodIdsFor(
  settings: Record<string, string> | undefined,
  countryCode: string | null,
): string[] {
  const override = settings ? builtinMethodsOverride(settings) : {};
  const code = countryCode ? countryCode.toUpperCase() : null;
  if (code && override[code] !== undefined) return override[code];
  if (override["DEFAULT"] !== undefined && !(code && METHODS_BY_COUNTRY[code]))
    return override["DEFAULT"];
  return (code ? METHODS_BY_COUNTRY[code] : undefined) ?? DEFAULT_METHOD_IDS;
}

function methodsForCountry(
  countryCode: string | null,
  settings?: Record<string, string>,
): MethodDef[] {
  return builtinMethodIdsFor(settings, countryCode)
    .map((id) => METHODS[id])
    .filter((m): m is MethodDef => m != null);
}

// --------------------------------- owner-added withdraw methods
// The owner can add EXTRA withdraw methods for any country from Admin
// → Withdraw Methods (owner order 2026-11-19 ~23:49 PST). They live in
// the withdraw_methods table and are merged into that country's
// method list everywhere the list is used — the Withdraw page
// (getWithdrawInfo) and submission validation (requestWithdrawal) —
// so a method added for a country shows to ALL users whose locked
// (login-IP) country matches, next to the built-in methods above,
// which stay exactly as they are. A custom method's id is
// "custom_<row id>".

type WithdrawMethodRow = typeof schema.withdrawMethods.$inferSelect;

function customMethodDef(row: WithdrawMethodRow): MethodDef {
  let fields: MethodField[] = [];
  try {
    const parsed: unknown = JSON.parse(row.fieldsJson);
    if (Array.isArray(parsed)) {
      fields = parsed
        .filter(
          (f): f is MethodField =>
            !!f &&
            typeof f === "object" &&
            typeof (f as MethodField).key === "string" &&
            typeof (f as MethodField).label === "string",
        )
        .map((f) => ({ key: f.key, label: f.label }));
    }
  } catch {
    fields = [];
  }
  if (fields.length === 0)
    fields = [{ key: "account", label: "Account details" }];
  return {
    id: `custom_${row.id}`,
    label: row.label,
    fields,
    imageUrl: row.imageUrl ?? null,
  };
}

/** A method as sent to clients: imageUrl always present (null when
 *  the method has no logo link — built-ins use bundled logos). */
interface MethodDefOut {
  id: string;
  label: string;
  fields: MethodField[];
  imageUrl: string | null;
}

/** Built-in methods for the country PLUS the owner's active custom ones. */
async function methodsForCountryWithCustom(
  db: DB,
  countryCode: string | null,
): Promise<MethodDefOut[]> {
  const builtins = methodsForCountry(countryCode, await getSettings(db));
  if (!countryCode)
    return builtins.map((m) => ({
      id: m.id,
      label: m.label,
      fields: m.fields,
      imageUrl: m.imageUrl ?? null,
    }));
  const rows = await db
    .select()
    .from(schema.withdrawMethods)
    .where(
      and(
        eq(schema.withdrawMethods.countryCode, countryCode.toUpperCase()),
        eq(schema.withdrawMethods.active, 1),
      ),
    )
    .orderBy(schema.withdrawMethods.id);
  const seen = new Set(builtins.map((m) => m.label.toLowerCase()));
  const custom = rows
    .map(customMethodDef)
    .filter((m) => !seen.has(m.label.toLowerCase()));
  // Normalise: every method the client receives has an explicit
  // imageUrl (null for built-ins — their logos are bundled client-side).
  return [...builtins, ...custom].map((m) => ({
    id: m.id,
    label: m.label,
    fields: m.fields,
    imageUrl: m.imageUrl ?? null,
  }));
}

/** id → label for every custom method ever added (incl. removed ones,
    so past withdrawals keep showing the method's real name). */
async function customMethodLabels(db: DB): Promise<Map<string, string>> {
  const rows = await db.select().from(schema.withdrawMethods);
  return new Map(rows.map((r) => [`custom_${r.id}`, r.label]));
}

// ------------------------------------------------------------ levels
// Levels (pace + title unlock levels verified
// 2026-11-19): every $1 earned = +1 level. Titles: Bronze L5, Silver
// L31, Gold L101, Diamond L501, Champion L2001, Master L10001.
// (The pace and the title table below are the DEFAULTS — the owner can
// change both in Admin → Settings → Levels & Title Rewards, stored in
// the level_cents_per_level / level_titles_json settings and read live
// by levelConfigFrom on every use.)
//
// LEVEL REWARDS (owner-confirmed scheme, 2026-11-21): each title pays a
// ONE-TIME cash reward the moment a user reaches it — automatically,
// for every user, exactly once per title per user (tracked in
// users.title_rewards_paid_json). The six default rewards total
// exactly $1,000: Bronze $5, Silver $5, Gold $15, Diamond $25,
// Champion $50, Master $900. This REPLACES the old per-10-levels
// percentage Title Bonus — that bonus is gone, so a user can never
// collect more than the title rewards. A user who passed a title
// before this scheme existed is paid that title's reward on their
// next earning (checkLevelUps pays every reached-but-unpaid title).
// The standardPct / enhancedPct fields survive only so title tables
// saved by the older admin panel keep parsing; nothing pays from them.
// Because the level derives from lifetime earnings, a negative
// adjustment (chargeback) lowers it again — but a reward already paid
// is never taken back and never paid twice.

interface TitleDef {
  name: string;
  level: number;
  standardPct: number;
  enhancedPct: number;
  /** One-time reward (cents) credited when a user first reaches this
   *  title. 0 = the title pays no reward. */
  rewardCents: number;
}

/** Built-in title table — used until the owner saves his own in
 *  Admin → Settings → Levels & Title Rewards. */
const DEFAULT_TITLES: TitleDef[] = [
  { name: "Bronze", level: 5, standardPct: 1, enhancedPct: 2, rewardCents: 500 },
  { name: "Silver", level: 31, standardPct: 3, enhancedPct: 4, rewardCents: 500 },
  { name: "Gold", level: 101, standardPct: 5, enhancedPct: 6, rewardCents: 1500 },
  { name: "Diamond", level: 501, standardPct: 7, enhancedPct: 8, rewardCents: 2500 },
  { name: "Champion", level: 2001, standardPct: 9, enhancedPct: 10, rewardCents: 5000 },
  { name: "Master", level: 10001, standardPct: 11, enhancedPct: 12, rewardCents: 90000 },
];

/** The built-in one-time reward for a title name (case-insensitive),
 *  or 0 when the name is not one of the built-in titles. Used when a
 *  stored title table predates the reward field. */
function defaultRewardForTitle(name: string): number {
  const found = DEFAULT_TITLES.find(
    (t) => t.name.toLowerCase() === name.trim().toLowerCase(),
  );
  return found?.rewardCents ?? 0;
}

interface LevelConfig {
  titles: TitleDef[];
  centsPerLevel: number;
}

/**
 * The live level configuration: the owner's title table from settings
 * (`level_titles_json`) when it is present and valid — 1–8 titles with
 * strictly increasing levels and 0–100 percentages — otherwise the
 * built-in table. A stored entry without a valid `rewardCents` (a
 * table saved before Level Rewards existed) falls back to the
 * built-in reward for a title of the same name, else 0.
 * `level_cents_per_level` is how many cents of lifetime earnings make
 * one level (default 100 = $1 per level).
 */
function levelConfigFrom(settings: Record<string, string>): LevelConfig {
  const centsRaw = settingInt(settings, "level_cents_per_level");
  const centsPerLevel =
    centsRaw >= 1 && centsRaw <= 1_000_000 ? centsRaw : 100;
  const raw = (settings["level_titles_json"] ?? "").trim();
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length >= 1 && parsed.length <= 8) {
        const out: TitleDef[] = [];
        let prev = 0;
        let valid = true;
        for (const entry of parsed) {
          if (typeof entry !== "object" || entry === null) {
            valid = false;
            break;
          }
          const r = entry as Record<string, unknown>;
          const name = typeof r.name === "string" ? r.name.trim() : "";
          const level = typeof r.level === "number" ? r.level : Number.NaN;
          const standardPct =
            typeof r.standardPct === "number" ? r.standardPct : Number.NaN;
          const enhancedPct =
            typeof r.enhancedPct === "number" ? r.enhancedPct : Number.NaN;
          const rewardCents =
            typeof r.rewardCents === "number" &&
            Number.isInteger(r.rewardCents) &&
            r.rewardCents >= 0 &&
            r.rewardCents <= 100_000_000
              ? r.rewardCents
              : defaultRewardForTitle(name);
          if (
            !name ||
            name.length > 30 ||
            !Number.isInteger(level) ||
            level <= prev ||
            level > 1_000_000 ||
            !Number.isFinite(standardPct) ||
            standardPct < 0 ||
            standardPct > 100 ||
            !Number.isFinite(enhancedPct) ||
            enhancedPct < 0 ||
            enhancedPct > 100
          ) {
            valid = false;
            break;
          }
          prev = level;
          out.push({ name, level, standardPct, enhancedPct, rewardCents });
        }
        if (valid && out.length > 0) return { titles: out, centsPerLevel };
      }
    } catch {
      // Invalid stored JSON — fall back to the built-in table.
    }
  }
  return { titles: DEFAULT_TITLES, centsPerLevel };
}

function levelForEarned(totalEarnedCents: number, centsPerLevel = 100): number {
  return Math.max(0, Math.floor(totalEarnedCents / Math.max(1, centsPerLevel)));
}

function titleForLevel(
  level: number,
  titles: readonly TitleDef[] = DEFAULT_TITLES,
): TitleDef | null {
  let found: TitleDef | null = null;
  for (const title of titles) {
    if (level >= title.level) found = title;
  }
  return found;
}

function nextTitleForLevel(
  level: number,
  titles: readonly TitleDef[] = DEFAULT_TITLES,
): TitleDef | null {
  for (const title of titles) {
    if (level < title.level) return title;
  }
  return null;
}

/** Chargeback rate for a user, in percent. No chargebacks are recorded yet. */
async function chargebackRatePct(db: DB, userId: number): Promise<number> {
  const rows = await db
    .select()
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.userId, userId),
        eq(schema.transactions.kind, "admin_adjust"),
      ),
    )
    .limit(1000);
  const reversed = rows
    .filter((r) => r.amountCents < 0 && r.note.toLowerCase().includes("chargeback"))
    .reduce((s, r) => s - r.amountCents, 0);
  if (reversed <= 0) return 0;
  const userRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  const earned = userRows[0]?.totalEarnedCents ?? 0;
  if (earned <= 0) return 100;
  return Math.min(100, (reversed / earned) * 100);
}

/** Title names whose one-time Level Reward a user has already been
 *  paid, parsed from users.title_rewards_paid_json. Corrupt JSON reads
 *  as "nothing paid" — the ledger check in checkLevelUps still stops
 *  a double payment in that case. */
function paidTitleRewards(user: UserRow): Set<string> {
  try {
    const parsed: unknown = JSON.parse(user.titleRewardsPaidJson || "[]");
    if (Array.isArray(parsed)) {
      return new Set(
        parsed.filter((x): x is string => typeof x === "string"),
      );
    }
  } catch {
    // fall through to the empty set
  }
  return new Set();
}

/**
 * Syncs a user's stored level with their lifetime earnings and pays
 * any due one-time Level Rewards. Called after every credit (and
 * lazily from getLevel), so level, progress and rewards are never
 * display-only.
 *
 * A title's reward is paid when ALL of these hold: the user's level
 * has reached the title, the title's reward is above $0, and the
 * title is not in the user's paid set. The paid set lives on the user
 * row AND every payment writes a `level_reward` ledger row whose note
 * names the title; before paying, the ledger is checked too, so even
 * a lost/corrupt paid set can never pay a title twice. Rewards count
 * toward lifetime earnings (and therefore the level), exactly like
 * the old Title Bonus did — the loop re-checks after each payment
 * because a reward can itself carry the user into the next title.
 */
async function checkLevelUps(db: DB, userId: number): Promise<void> {
  // Fix #26 (level reward double-pay race): two credits landing at the
  // same moment both used to read the same unpaid title and both pay
  // it. The claim below is a compare-and-swap on the paid set: the
  // update only lands if title_rewards_paid_json still equals the
  // value this call read, so exactly one concurrent call claims (and
  // pays) a title. The loser re-reads and re-checks — by then the
  // title is in the paid set, so it pays nothing for it (a further
  // title the other credit unlocked is still picked up).
  for (let attempt = 0; attempt < 8; attempt++) {
    const rows = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    const user = rows[0];
    if (!user) return;
    // #48: no level reward while blocked/unverified — the paid set
    // is untouched, so due rewards pay on the next credit after
    // the account is unblocked/verified.
    if (!canReceiveMoney(user)) return;
    // Level pace + title table come from the owner's settings (Admin →
    // Settings → Levels & Title Rewards), defaulting to $1 per level and
    // the built-in table with the $1,000 reward split.
    const settings = await getSettings(db);
    const levelCfg = levelConfigFrom(settings);
    // Contest unlock gate amount in force (owner order 2026-12-04).
    const unlockCents = contestUnlockAmountFrom(settings);
    const paid = paidTitleRewards(user);
    // Belt-and-braces duplicate guard: titles already present in the
    // ledger as a Level Reward count as paid even if the row's paid set
    // was lost. Old per-10-levels bonus rows ("Title Bonus — Level …")
    // do NOT match the "Level Reward — " prefix, so they never block a
    // title's one-time reward.
    const ledger = await db
      .select()
      .from(schema.transactions)
      .where(
        and(
          eq(schema.transactions.userId, userId),
          eq(schema.transactions.kind, "level_reward"),
        ),
      );
    for (const row of ledger) {
      for (const title of levelCfg.titles) {
        if (row.note.startsWith(`Level Reward — ${title.name} `)) {
          paid.add(title.name);
        }
      }
    }
    let totalEarned = user.totalEarnedCents;
    let balance = user.balanceCents;
    const rewardRows: { amountCents: number; note: string }[] = [];
    for (let guard = 0; guard < 20; guard++) {
      const levelNow = levelForEarned(totalEarned, levelCfg.centsPerLevel);
      const due = levelCfg.titles.find(
        (t) => levelNow >= t.level && t.rewardCents > 0 && !paid.has(t.name),
      );
      if (!due) break;
      paid.add(due.name);
      rewardRows.push({
        amountCents: due.rewardCents,
        note: `Level Reward — ${due.name} (Level ${due.level})`,
      });
      balance += due.rewardCents;
      totalEarned += due.rewardCents;
    }
    const newLevel = levelForEarned(totalEarned, levelCfg.centsPerLevel);
    const paidJson = JSON.stringify([...paid]);
    // Contest unlock gate (owner order 2026-12-04): the moment the
    // user's FINAL lifetime (after any level reward above) reaches the
    // Admin-set gate amount, the unlock becomes permanent — set the
    // stored flag so raising the gate later never re-locks them. The
    // flag is never cleared, not even by a chargeback.
    const contestUnlocked =
      user.contestUnlocked === 1 || totalEarned >= unlockCents ? 1 : 0;
    if (
      newLevel <= user.level &&
      rewardRows.length === 0 &&
      paidJson === (user.titleRewardsPaidJson || "[]") &&
      contestUnlocked === user.contestUnlocked
    ) {
      return;
    }
    // The claim: paid set + reward increments land only if nobody else
    // changed the paid set since the read above. Level and the contest
    // flag only ever move forward (max), so a stale read can never
    // regress what a concurrent credit already raised.
    const claimed = await db
      .update(schema.users)
      .set({
        level: sql`max(${schema.users.level}, ${newLevel})`,
        titleRewardsPaidJson: paidJson,
        // Atomic increments (balance-race fix): a credit landing
        // between the read above and this claim must not be erased
        // by writing back the stale absolute totals.
        balanceCents: sql`${schema.users.balanceCents} + ${balance - user.balanceCents}`,
        totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${totalEarned - user.totalEarnedCents}`,
        contestUnlocked: sql`max(${schema.users.contestUnlocked}, ${contestUnlocked})`,
      })
      .where(
        and(
          eq(schema.users.id, user.id),
          eq(
            schema.users.titleRewardsPaidJson,
            user.titleRewardsPaidJson ?? "[]",
          ),
        ),
      )
      .returning({ id: schema.users.id });
    if (claimed.length === 0) continue; // lost the race — re-read
    // Ledger rows only after the claim is won, so a losing call never
    // writes a duplicate History row. (A crash between claim and
    // ledger loses only the History row: balance and paid set are
    // already correct and the title can never pay again.)
    for (const r of rewardRows) {
      await db.insert(schema.transactions).values({
        userId: user.id,
        kind: "level_reward",
        amountCents: r.amountCents,
        note: r.note,
      });
    }
    return;
  }
}

// ------------------------------------------------------------ check-in

function dayKeyOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// NOTE (v2 check-in patch): shiftDayKey was removed with the calendar-day
// streak — its only caller was the old check-in code. dayKeyOf is still
// used (completion dates become checkins day_keys).



// ------------------------------------------------------- weekly check-in
// WEEKLY CHECK-IN — ROLLING 24-HOUR STREAK (owner order 2026-11-29, v2;
// replaces the calendar-day streak that was live for a few hours on
// 2026-11-29): every user has their OWN 24-hour clock — there is no
// midnight, no calendar week, no Monday.
//
//   * Every user — new or old — starts at Day 1. Day 1's window opens
//     immediately: for a brand-new user at signup, and after a broken
//     streak at the moment the missed window expired. The day
//     completes only when the user earns the daily goal INSIDE that
//     day's 24-hour window [windowOpen, windowOpen + 24h) — from ANY
//     earning source: offers/surveys/games (offer_credit), Click Ads
//     whole-cent payouts (click_ads, #35) and
//     invite-friend withdrawal commissions (affiliate_earning — 8%
//     of an invitee's first approved withdrawal, 5% of every later
//     one; the old affiliate_spending kind is retired and never
//     credited any more, but stays listed below so old rows keep
//     parsing). There is NO claim button: a day completes
//     automatically the moment the goal is crossed inside its window,
//     and the day's bonus is credited to the balance in that same
//     moment (the postback handler calls syncWeeklyCheckin right
//     after crediting, and getCheckin settles any missed day lazily).
//   * The NEXT day's window opens exactly 24 hours after the
//     previous day's completion moment (completion + 24h) — NOT at
//     midnight, NOT at the next calendar day. Day 2 opens only after
//     Day 1 is complete, Day 3 only after Day 2, and so on.
//   * If a 24h window expires without the goal being earned, the
//     streak breaks: Day 1 opens IMMEDIATELY (no waiting, no timer).
//     The next day is Day 1 again — even if the user had reached Day
//     5 or anywhere else.
//   * Earnings made OUTSIDE an open window do NOT count: earnings
//     after completing a day but before the next window opens (the
//     24h wait) are ignored for check-in, as are earnings from
//     before the current window opened. Only earnings inside the open
//     window count toward that day's goal.
//   * Rewards follow the STREAK POSITION, not the calendar weekday:
//     position 1 pays the 1st amount in settings, position 2 the
//     2nd, … position 7 the 7th. After 7 consecutive days the next
//     cycle's Day 1 opens exactly 24h after the Day 7 completion
//     moment, and the countdown timer shows during that wait.
//   * AMOUNTS ARE NEVER HARDCODED HERE: the 7 amounts and the daily
//     goal are the owner's live settings (Admin → Settings → Money,
//     keys checkin_rewards_cents / checkin_goal_cents) and are read
//     fresh on every sync and read. The owner set the live total to
//     $15.00 in Admin (2026-11-29); this patch does not set or change
//     any amount. The ladder below is ONLY the fallback used if no
//     setting is saved. If the owner changes the amounts in Admin
//     later, the streak follows the new amounts automatically, with
//     no code change.
//   * A day pays at most once, via its checkins row (UNIQUE
//     (user_id, day_key) in the DB). The row's day_key is the
//     calendar date of the completion moment; completions are at
//     least 24h apart, so no two completions of one user share a
//     day_key. No already-paid bonus is ever clawed back or
//     rewritten — how rows paid under the old calendar rules are
//     handled is documented in
//     ~/workspace/tapone-checkin-24h/PATCH.md ("Existing paid rows").
//   * COUNTDOWN TIMER (owner order 2026-11-29): after any day
//     completes, getCheckin returns the next window's open time
//     (nextDayStartsAt) and the client shows a live countdown
//     ("Day N+1 starts in Xh Ym") until it opens. When the user is
//     on Day 1 because the streak broke, the window is open
//     immediately, so there is NO timer (nextDayStartsAt is null).
//   * DEADLINE TIMER (owner order 2026-12-01): while a day is OPEN,
//     getCheckin also returns the window's end time (todayEndsAt)
//     and the client shows a live countdown to it — on open days
//     Day 2–7 ONLY. Open Day 1 has no deadline timer (Day 1 is
//     already set/open), and while waiting for the next window only
//     the "Day N+1 starts in" countdown shows. Timer only — no
//     warning text. The reset-on-expiry behaviour is unchanged
//     (lazy settle in getCheckin).
const DEFAULT_CHECKIN_REWARDS_CENTS = [20, 25, 30, 40, 50, 65, 70];
const DEFAULT_CHECKIN_GOAL_CENTS = 100;

/** The 7 streak-position check-in rewards from settings. */
function checkinRewardsFrom(settings: Record<string, string>): number[] {
  const parts = (settings["checkin_rewards_cents"] ?? "")
    .split(",")
    .map((s) => Number.parseInt(s.trim(), 10));
  if (
    parts.length === 7 &&
    parts.every((n) => Number.isFinite(n) && n >= 0 && n <= 100_000)
  ) {
    return parts;
  }
  return [...DEFAULT_CHECKIN_REWARDS_CENTS];
}

/** The daily earnings goal that completes a check-in day, from settings. */
function checkinGoalFrom(settings: Record<string, string>): number {
  const n = settingInt(settings, "checkin_goal_cents");
  return n >= 1 && n <= 1_000_000 ? n : DEFAULT_CHECKIN_GOAL_CENTS;
}

// Fresh audit #38: check-in rules are NOT retroactive. Every Admin
// goal/reward change is recorded with its effective moment (same
// pattern as contest pool history); a 24h window keeps the goal +
// reward ladder that were in force when THAT window opened. Lowering
// the goal can no longer pay an old window, raising it can no longer
// erase an unpaid completion, and a reward change never reprices a
// day already in progress. The first recorded entry is the rule
// already in force (effective from the epoch), seeded on the first
// change, so history before this fix keeps the then-current rule.
interface CheckinRuleEntry {
  effectiveAt: number;
  goalCents: number;
  rewardsCents: number[];
}
function checkinRulesHistoryFrom(
  settings: Record<string, string>,
): CheckinRuleEntry[] {
  try {
    const v: unknown = JSON.parse(settings["checkin_rules_history_json"] ?? "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter(
        (e): e is CheckinRuleEntry =>
          !!e &&
          typeof e === "object" &&
          Number.isFinite((e as CheckinRuleEntry).effectiveAt) &&
          Number.isFinite((e as CheckinRuleEntry).goalCents) &&
          Array.isArray((e as CheckinRuleEntry).rewardsCents) &&
          (e as CheckinRuleEntry).rewardsCents.length === 7 &&
          (e as CheckinRuleEntry).rewardsCents.every(
            (n) => Number.isFinite(n) && n >= 0 && n <= 100_000,
          ),
      )
      .map((e) => ({
        effectiveAt: e.effectiveAt,
        goalCents: Math.min(1_000_000, Math.max(1, Math.round(e.goalCents))),
        rewardsCents: e.rewardsCents.map((n) => Math.round(n)),
      }))
      .sort((a, b) => a.effectiveAt - b.effectiveAt);
  } catch {
    return [];
  }
}
/** Goal + ladder in force at `atMs` (a window's open moment). */
function checkinRulesAt(
  settings: Record<string, string>,
  atMs: number,
  fallbackGoalCents?: number,
): { goalCents: number; rewardsCents: number[] } {
  let rule: { goalCents: number; rewardsCents: number[] } = {
    goalCents: fallbackGoalCents ?? checkinGoalFrom(settings),
    rewardsCents: checkinRewardsFrom(settings),
  };
  for (const e of checkinRulesHistoryFrom(settings)) {
    if (e.effectiveAt <= atMs)
      rule = { goalCents: e.goalCents, rewardsCents: [...e.rewardsCents] };
    else break;
  }
  return rule;
}
const CHECKIN_EARNING_KINDS = [
  "offer_credit",
  "affiliate_earning",
  "affiliate_spending",
  // Click Ads whole-cent payouts (#35) count like any earning.
  "click_ads",
] as const;
/** One check-in "day": a rolling 24-hour window. */
const CHECKIN_WINDOW_MS = 24 * 60 * 60 * 1000;
/** How far back the streak is traced, in days. The streak is computed
 *  from earnings transactions, so the replay needs the earnings of
 *  every day of the current run. 400 days bounds the scan; the site is
 *  10 days old, so no real run can approach it. */
const CHECKIN_LOOKBACK_DAYS = 400;
/** How far back sync pays unpaid completed days. Completions older
 *  than this that are somehow unpaid are left alone — in practice
 *  sync runs on every credit and every check-in read, so a completion
 *  is paid within a day of happening. */
const CHECKIN_PAY_WINDOW_DAYS = 14;

/** One completed streak day, found by replaying the user's earnings. */
interface RollingCompletion {
  /** Streak position of the completed day (1..7). */
  position: number;
  /** When this day's 24h window opened. */
  windowOpenAt: Date;
  /** When the goal was crossed inside the window (= the completion moment). */
  completedAt: Date;
  /** Earnings inside the window at the moment the goal was crossed. */
  earnedCents: number;
  /** Goal in force when this window opened (#38, never repriced). */
  goalCents: number;
  /** Reward for this position under the window-open ladder (#38). */
  rewardCents: number;
}

interface RollingCheckinState {
  /** Every completion found by the replay, oldest first. */
  completions: RollingCompletion[];
  /** Paid check-in rows, by dayKey (all history). */
  paidByDay: Map<string, number>;
  /** Streak position of the day in progress or next up (1..7). */
  position: number;
  /** True while the next window has not opened yet (a day was completed). */
  waiting: boolean;
  /** When the current/next window opens (null = open now). */
  windowOpenAt: Date | null;
  /** When the currently open window ends (null while waiting for the next window). */
  windowEndsAt: Date | null;
  /** Earnings inside the currently open window (0 while waiting). */
  windowEarnedCents: number;
  /** Positions completed in the cycle shown in the 7 boxes. */
  cycleCompletedPositions: number[];
  /** Earned cents per completed position in the shown cycle. */
  cycleEarnedByPosition: Map<number, number>;
  /** Completion per position in the shown cycle. */
  cycleCompletionByPosition: Map<number, RollingCompletion>;
  /** Window-open time per position in the shown cycle (projected for future ones). */
  cycleWindowOpenByPosition: Map<number, Date>;
  /** Latest completion in the shown cycle (null if none yet). */
  lastCompleted: RollingCompletion | null;
  /** Goal locked for the current/next window (#38). */
  windowGoalCents: number;
  /** Reward ladder locked for the current/next window (#38). */
  windowRewardsCents: number[];
  /** Reward per shown-cycle position under each window's own ladder. */
  cycleRewardByPosition: Map<number, number>;
}

/**
 * Replays the user's earnings into rolling 24h windows and returns the
 * live streak state at `now`. The replay is deterministic from the
 * transactions alone: Day 1's first window opens at signup
 * (`anchorMs`, the account's createdAt), each next window opens
 * exactly 24h after the previous day's completion moment, and a
 * window that ends without the goal breaks the streak (Day 1 reopens
 * at the expiry moment). Earnings before a window opens — the 24h
 * wait after a completion — never count. `now` is a parameter so
 * tests can pin it; production callers pass the real current time.
 */
async function loadRollingCheckinState(
  db: DB,
  userId: number,
  goalCents: number = DEFAULT_CHECKIN_GOAL_CENTS,
  now: Date = new Date(),
  anchorMs?: number,
): Promise<RollingCheckinState> {
  const nowMs = now.getTime();
  const settings = await getSettings(db);
  // #28: earning kinds filtered in SQL, needed columns only, and NO
  // row cap — the old unordered limit(10000) silently dropped a
  // heavy user's earnings and broke their check-in hisaab.
  const txns = await db
    .select({
      id: schema.transactions.id,
      kind: schema.transactions.kind,
      amountCents: schema.transactions.amountCents,
      createdAt: schema.transactions.createdAt,
    })
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.userId, userId),
        inArray(schema.transactions.kind, [...CHECKIN_EARNING_KINDS]),
        gt(schema.transactions.amountCents, 0),
        gte(
          schema.transactions.createdAt,
          new Date(nowMs - CHECKIN_LOOKBACK_DAYS * CHECKIN_WINDOW_MS),
        ),
      ),
    )
    .orderBy(asc(schema.transactions.createdAt), asc(schema.transactions.id));
  // One replay event per earning: real earnings (offer_credit /
  // affiliate_earning / affiliate_spending, amount > 0) plus the
  // admin's manual check-in adjustments (kind "checkin_cents" in
  // admin_adjustments — see the ADMIN ADJUST comment block above
  // adminAdjustBalance). An adjustment is a timestamped event at its
  // created_at, exactly like an earning at that moment: inside an
  // open window it moves that day's progress (up on an add, down on
  // a reduce / set-to-zero), during the 24h wait after a completion
  // it is skipped exactly like an earning there, and after a window
  // expires it belongs to the fresh Day 1 window. `adjust` marks the
  // manual events: they may be NEGATIVE (a reduce / zero), so unlike
  // real earnings they are never dropped for being <= 0 — the replay
  // loop clamps the window total at $0.00 instead. `seq` orders
  // events that share a millisecond (real transactions first, then
  // adjustments, each in id order).
  const earned: { t: number; cents: number; seq: number; adjust: boolean }[] =
    [];
  for (const t of txns) {
    if (!(CHECKIN_EARNING_KINDS as readonly string[]).includes(t.kind))
      continue;
    if (t.amountCents <= 0) continue;
    earned.push({
      t: t.createdAt.getTime(),
      cents: t.amountCents,
      seq: t.id,
      adjust: false,
    });
  }
  const checkinAdjustments = await db
    .select({
      id: schema.adminAdjustments.id,
      deltaCents: schema.adminAdjustments.deltaCents,
      createdAt: schema.adminAdjustments.createdAt,
    })
    .from(schema.adminAdjustments)
    .where(
      and(
        eq(schema.adminAdjustments.userId, userId),
        eq(schema.adminAdjustments.kind, "checkin_cents"),
        gte(
          schema.adminAdjustments.createdAt,
          new Date(nowMs - CHECKIN_LOOKBACK_DAYS * CHECKIN_WINDOW_MS),
        ),
      ),
    )
    .orderBy(asc(schema.adminAdjustments.createdAt), asc(schema.adminAdjustments.id));
  for (const a of checkinAdjustments) {
    if (a.deltaCents === 0) continue;
    earned.push({
      t: a.createdAt.getTime(),
      cents: a.deltaCents,
      seq: 1_000_000_000 + a.id,
      adjust: true,
    });
  }
  // Fresh audit #37: a reversed offer credit must not keep counting
  // toward check-in progress. The reversal lands as a negative event
  // at the moment it happened (full credited amount, even when the
  // balance deduction was capped) — inside an open window it pulls
  // progress down (clamped at $0); during the 24h wait after a paid
  // completion it is skipped like any earning there, so a paid bonus
  // is never clawed back and a completed day never re-opens.
  const reversedRows = await db
    .select({
      id: schema.postbacks.id,
      txnId: schema.postbacks.txnId,
      creditedCents: schema.postbacks.creditedCents,
    })
    .from(schema.postbacks)
    .where(
      and(
        eq(schema.postbacks.userId, userId),
        eq(schema.postbacks.status, "reversed"),
        gt(schema.postbacks.creditedCents, 0),
      ),
    );
  if (reversedRows.length > 0) {
    const byId = new Map(reversedRows.map((r) => [r.id, r]));
    const byTxn = new Map(reversedRows.map((r) => [r.txnId, r]));
    const reversalTxns = await db
      .select({
        id: schema.transactions.id,
        note: schema.transactions.note,
        refId: schema.transactions.refId,
        createdAt: schema.transactions.createdAt,
      })
      .from(schema.transactions)
      .where(
        and(
          eq(schema.transactions.userId, userId),
          eq(schema.transactions.kind, "admin_adjust"),
          gte(
            schema.transactions.createdAt,
            new Date(nowMs - CHECKIN_LOOKBACK_DAYS * CHECKIN_WINDOW_MS),
          ),
        ),
      )
      .orderBy(asc(schema.transactions.createdAt), asc(schema.transactions.id));
    const seen = new Set<number>();
    for (const t of reversalTxns) {
      let row = t.refId != null ? byId.get(t.refId) : undefined;
      if (!row) {
        // Legacy rows carry no refId; the note names the partner txn.
        const m =
          t.note.match(/^TheoremReach chargeback \(tx_id (.+)\)$/) ??
          t.note.match(/^PubScale chargeback \(token (.+)\)$/) ??
          t.note.match(/^GemiAd chargeback \(txid (.+)\)$/);
        if (m) {
          const prefix = t.note.startsWith("TheoremReach")
            ? "theoremreach:"
            : t.note.startsWith("PubScale")
              ? "pubscale:"
              : "gemiad:";
          row = byTxn.get(prefix + m[1]);
        } else if (t.note.startsWith("Manual reversal by Admin (")) {
          for (const r of reversedRows)
            if (t.note.includes(` ${r.txnId})`)) row = r;
        }
      }
      if (!row || seen.has(row.id)) continue;
      seen.add(row.id);
      earned.push({
        t: t.createdAt.getTime(),
        cents: -row.creditedCents,
        seq: 2_000_000_000 + t.id,
        adjust: true,
      });
    }
  }
  earned.sort((a, b) => a.t - b.t || a.seq - b.seq);
  const paidRows = await db
    .select({ dayKey: schema.checkins.dayKey, amountCents: schema.checkins.amountCents })
    .from(schema.checkins)
    .where(eq(schema.checkins.userId, userId));
  const paidByDay = new Map<string, number>();
  for (const r of paidRows) paidByDay.set(r.dayKey, r.amountCents);

  // Day 1's first window opens at signup; if the account predates every
  // earning (or the anchor is unknown), open it at the first earning.
  // Clamped to `now` so a future-dated anchor can never hide earnings.
  let anchor = anchorMs ?? nowMs;
  if (earned.length > 0) anchor = Math.min(anchor, earned[0]!.t);
  anchor = Math.min(anchor, nowMs);

  const completions: RollingCompletion[] = [];
  let position = 1;
  let windowOpen = anchor;
  let windowEarned = 0;
  for (const e of earned) {
    // Every window that ended before this earning expired uncompleted:
    // the streak breaks and Day 1 reopens at the expiry moment.
    while (e.t >= windowOpen + CHECKIN_WINDOW_MS) {
      position = 1;
      windowEarned = 0;
      windowOpen += CHECKIN_WINDOW_MS;
    }
    // Earnings before the window opens (the 24h wait after a
    // completion) do not count toward any day.
    if (e.t < windowOpen) continue;
    windowEarned += e.cents;
    // A manual reduce / zero can only take the day's progress down
    // to $0.00 — never below it (and a negative adjustment can never
    // complete a day: the goal check below only fires on a total that
    // reached the goal from below).
    if (windowEarned < 0) windowEarned = 0;
    // #38: this window's goal/reward were locked when it opened.
    const windowRule = checkinRulesAt(settings, windowOpen, goalCents);
    if (windowEarned >= windowRule.goalCents) {
      completions.push({
        position,
        windowOpenAt: new Date(windowOpen),
        completedAt: new Date(e.t),
        earnedCents: windowEarned,
        goalCents: windowRule.goalCents,
        rewardCents: windowRule.rewardsCents[position - 1] ?? 0,
      });
      windowOpen = e.t + CHECKIN_WINDOW_MS;
      windowEarned = 0;
      position = position === 7 ? 1 : position + 1;
    }
  }

  // Settle the present moment: a window that already ended without the
  // goal breaks the streak now (Day 1 reopens at the expiry moment).
  while (nowMs >= windowOpen + CHECKIN_WINDOW_MS) {
    position = 1;
    windowEarned = 0;
    windowOpen += CHECKIN_WINDOW_MS;
  }
  const waiting = nowMs < windowOpen;

  // The cycle shown in the 7 boxes: the cycle in progress — except
  // during the wait after Day 7, when the just-finished cycle (all 7
  // ticked) stays on screen until the new Day 1 window opens.
  const lastCompletion =
    completions.length > 0 ? completions[completions.length - 1]! : null;
  const postSevenWait =
    waiting &&
    position === 1 &&
    lastCompletion !== null &&
    lastCompletion.position === 7;
  const displayCount = postSevenWait ? 7 : position - 1;
  const displayCompletions =
    displayCount === 0 ? [] : completions.slice(-displayCount);
  const cycleCompletedPositions: number[] = [];
  const cycleEarnedByPosition = new Map<number, number>();
  const cycleCompletionByPosition = new Map<number, RollingCompletion>();
  for (const c of displayCompletions) {
    cycleCompletedPositions.push(c.position);
    cycleEarnedByPosition.set(c.position, c.earnedCents);
    cycleCompletionByPosition.set(c.position, c);
  }
  const cycleWindowOpenByPosition = new Map<number, Date>();
  for (let p = 1; p <= 7; p++) {
    const done = cycleCompletionByPosition.get(p);
    if (done) {
      cycleWindowOpenByPosition.set(p, done.windowOpenAt);
    } else if (p === position) {
      cycleWindowOpenByPosition.set(p, new Date(windowOpen));
    } else if (p > position) {
      // Projected: each later day opens 24h after the previous one
      // would — the real open time depends on future completion times.
      cycleWindowOpenByPosition.set(
        p,
        new Date(windowOpen + (p - position) * CHECKIN_WINDOW_MS),
      );
    } else {
      // Unreachable in practice (positions before the current one are
      // always complete in this cycle); fall back to the live window.
      cycleWindowOpenByPosition.set(p, new Date(windowOpen));
    }
  }
  const lastCompleted =
    displayCompletions.length > 0
      ? displayCompletions[displayCompletions.length - 1]!
      : null;
  // #38: an open window keeps its open-moment rule; while waiting,
  // the next window has not opened yet, so the rule in force NOW is
  // the one it will open under (a change during the wait applies).
  const windowRule = checkinRulesAt(
    settings,
    waiting ? nowMs : windowOpen,
    goalCents,
  );
  const cycleRewardByPosition = new Map<number, number>();
  for (let p = 1; p <= 7; p++) {
    const done = cycleCompletionByPosition.get(p);
    if (done) cycleRewardByPosition.set(p, done.rewardCents);
    else {
      const open = cycleWindowOpenByPosition.get(p);
      cycleRewardByPosition.set(
        p,
        checkinRulesAt(settings, waiting && p === position ? nowMs : (open?.getTime() ?? nowMs), goalCents)
          .rewardsCents[p - 1] ?? 0,
      );
    }
  }
  return {
    completions,
    paidByDay,
    position,
    waiting,
    windowOpenAt: waiting ? new Date(windowOpen) : null,
    windowEndsAt: waiting ? null : new Date(windowOpen + CHECKIN_WINDOW_MS),
    windowEarnedCents: waiting ? 0 : windowEarned,
    cycleCompletedPositions,
    cycleEarnedByPosition,
    cycleCompletionByPosition,
    cycleWindowOpenByPosition,
    lastCompleted,
    windowGoalCents: windowRule.goalCents,
    windowRewardsCents: windowRule.rewardsCents,
    cycleRewardByPosition,
  };
}

/**
 * Pays completed-but-unpaid check-in days into the balance. Called
 * right after every credit in the postback handler (so the bonus
 * lands the moment the goal is crossed inside its window) and at the
 * start of getCheckin (lazy settle for any other path). Idempotent: a
 * completion pays at most once, via its checkins row (UNIQUE
 * (user_id, day_key)) — the row's day_key is the calendar date of the
 * completion moment. Each completion pays the reward of ITS streak
 * position — Day 1 pays the 1st settings amount, Day 2 the 2nd, and
 * so on — so a day after a missed window pays Day 1 again.
 */
async function syncWeeklyCheckin(db: DB, userId: number): Promise<void> {
  // Goal + ladder are the owner's live settings (Admin → Settings).
  const settings = await getSettings(db);
  const goalCents = checkinGoalFrom(settings);
  const userRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  const user = userRows[0];
  if (!user) return;
  // #48: no check-in bonus while blocked/unverified.
  if (!canReceiveMoney(user)) return;
  const state = await loadRollingCheckinState(
    db,
    userId,
    goalCents,
    new Date(),
    user.createdAt.getTime(),
  );
  let balance = user.balanceCents;
  let totalEarned = user.totalEarnedCents;
  const statements: BatchItem<"sqlite">[] = [];
  const cutoffMs = Date.now() - CHECKIN_PAY_WINDOW_DAYS * CHECKIN_WINDOW_MS;
  // Pay every completed, unpaid day in the recent window, oldest
  // first, at its own streak position.
  for (const c of state.completions) {
    if (c.completedAt.getTime() < cutoffMs) continue;
    const key = dayKeyOf(c.completedAt);
    if (state.paidByDay.has(key)) continue;
    // #38: pay the ladder locked when this window opened.
    const reward = c.rewardCents;
    if (reward <= 0) continue;
    statements.push(
      db.insert(schema.checkins).values({
        userId,
        dayKey: key,
        amountCents: reward,
      }),
    );
    statements.push(
      db.insert(schema.transactions).values({
        userId,
        kind: "checkin_bonus",
        amountCents: reward,
        note: `Weekly check-in — Day ${c.position} of 7 (earned $${(c.goalCents / 100).toFixed(2)} within 24 hours)`,
      }),
    );
    balance += reward;
    totalEarned += reward;
  }
  if (statements.length === 0) return;
  statements.push(
    db
      .update(schema.users)
      .set({
        // Atomic increments — never overwrite a concurrent credit.
        balanceCents: sql`${schema.users.balanceCents} + ${balance - user.balanceCents}`,
        totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${totalEarned - user.totalEarnedCents}`,
      })
      .where(eq(schema.users.id, userId)),
  );
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
  await checkLevelUps(db, userId);
}

// ------------------------------------------------------- admin adjustments
// ADMIN ADJUST (owner order 2026-11-29) — from Admin → Users the owner
// can change ONE chosen user's numbers in EITHER direction (add,
// reduce, set to zero) in four places: balance (adminAdjustBalance),
// Weekly Check-in progress (adminAdjustCheckin), Daily Contest
// earnings for today (adminAdjustDailyContest), and Affiliate Contest
// valid invites for this week (adminAdjustAffiliateInvites). A balance
// add also takes a "counts in" choice (adminAdjustBalance's countsIn):
// Weekly Check-in / Daily Contest / Affiliate earnings / balance only.
// A panel ADD (check-in / Daily Contest) ALSO credits the user's
// balance by the same amount, like a real earning (owner order
// 2026-11-29); a panel REDUCE / ZERO never touches the balance.
// Affiliate Contest invites are counts, not money, so they can
// never credit a balance — affiliate EARNINGS (money) are adjusted
// only through "Adjust balance" → "Affiliate earnings", which
// already credits the balance.
// Full semantics, per kind, in ~/workspace/tapone-admin-adjust/PATCH.md
// and in the adminAdjustments table comment in server/src/schema.ts.
// The rules that hold for every kind:
//   * Every adjustment is ONE durable row in admin_adjustments — a
//     delta against the section total, never a rewritten total, never
//     a fake account / fake withdrawal / fake earning row. No row is
//     ever edited or deleted, so the history is always auditable.
//   * A "set to zero" is recorded as minus the whole current total
//     (real + manual) at that moment, so later real earnings still
//     add up from $0.00 / 0 invites.
//   * Each consumer reads ONLY its own kind, so an adjustment counts
//     in exactly one section and never leaks into the others. The
//     ONE exception is the Daily Contest (owner order 2026-11-29):
//     EVERY positive admin_adjust balance credit also counts in
//     that day's Daily Contest total, whatever countsIn was —
//     except a "daily" add, which counts exactly once through its
//     daily_cents row (see dailyContestTotals). The other sections
//     still read only their own kind.
//   * A paid check-in bonus is NEVER clawed back and a completed day
//     is NEVER re-opened: check-in adjustments only touch the
//     currently OPEN window, and are refused while the user waits for
//     the next window (that day is already complete and paid).
//   * Contest adjustments count in the standings AND therefore in the
//     automatic settlement (which settles from the same standings
//     function) — a manually boosted user can win a prize. An
//     adjustment made after a day/week already settled cannot change
//     that settlement (settlements are idempotent and final).
//   * Nothing here changes any amount, setting, or contest rule.

type AdminAdjustmentKind =
  | "checkin_cents"
  | "daily_cents"
  | "affiliate_cents"
  | "affiliate_invites"
  | "balance_cents"
  | "lifetime_cents";

/**
 * Sums of one kind of manual adjustment for one period, per user.
 * The value is delta_cents, except for "affiliate_invites" where it
 * is delta_count. A user with no rows is absent from the map (not 0).
 */
async function adminAdjustmentSums(
  db: DB,
  kind: AdminAdjustmentKind,
  periodKey: string,
): Promise<Map<number, number>> {
  // Fresh audit #39: aggregate in SQL grouped by user. The old
  // unordered limit(10000) silently dropped adjustment rows past
  // 10,000 in a period, undercounting contest standings at scale.
  const rows = await db
    .select({
      userId: schema.adminAdjustments.userId,
      delta: sql<number>`coalesce(sum(case when ${kind} = 'affiliate_invites' then ${schema.adminAdjustments.deltaCount} else ${schema.adminAdjustments.deltaCents} end), 0)`,
    })
    .from(schema.adminAdjustments)
    .where(
      and(
        eq(schema.adminAdjustments.kind, kind),
        eq(schema.adminAdjustments.periodKey, periodKey),
      ),
    )
    .groupBy(schema.adminAdjustments.userId);
  return new Map(rows.map((r) => [r.userId, r.delta]));
}

/**
 * Same sums as adminAdjustmentSums, plus the latest adjustment time
 * per user — the contest tie-break (#29) needs to know when a manual
 * boost last moved a user's total.
 */
async function adminAdjustmentSumsWithTime(
  db: DB,
  kind: AdminAdjustmentKind,
  periodKey: string,
): Promise<Map<number, { delta: number; lastAtMs: number }>> {
  // Fresh audit #39: same SQL aggregate as adminAdjustmentSums —
  // no unordered 10,000-row cap can undercount a contest period.
  const rows = await db
    .select({
      userId: schema.adminAdjustments.userId,
      delta: sql<number>`coalesce(sum(case when ${kind} = 'affiliate_invites' then ${schema.adminAdjustments.deltaCount} else ${schema.adminAdjustments.deltaCents} end), 0)`,
      lastAtMs: sql<number>`coalesce(max(${schema.adminAdjustments.createdAt}), 0)`,
    })
    .from(schema.adminAdjustments)
    .where(
      and(
        eq(schema.adminAdjustments.kind, kind),
        eq(schema.adminAdjustments.periodKey, periodKey),
      ),
    )
    .groupBy(schema.adminAdjustments.userId);
  return new Map(
    rows.map((r) => [r.userId, { delta: r.delta, lastAtMs: r.lastAtMs }]),
  );
}

/**
 * Manual "Affiliate earnings" balance adds for one user, all time
 * (adminAdjustBalance with countsIn "affiliate"). This is the ONLY
 * place the affiliate-earnings totals read adjustments: the amount
 * shows in the user's total affiliate earnings (dashboard +
 * Invite Friends) and nowhere else — it is not an affiliate_earning
 * transaction, so it never counts toward the Weekly Check-in goal,
 * never counts toward the Daily Contest, and is never attributed to
 * one single referral (there is no invitee behind it).
 */
async function manualAffiliateEarnedCents(
  db: DB,
  userId: number,
): Promise<number> {
  const rows = await db
    .select({
      total: sql<number>`coalesce(sum(${schema.adminAdjustments.deltaCents}), 0)`,
    })
    .from(schema.adminAdjustments)
    .where(
      and(
        eq(schema.adminAdjustments.userId, userId),
        eq(schema.adminAdjustments.kind, "affiliate_cents"),
      ),
    );
  return rows[0]?.total ?? 0;
}

/**
 * One user's total Affiliate earnings (money), all time: real
 * affiliate_earning transactions plus manual "affiliate_cents"
 * adjustments. Used ONLY as the cap when a balance DEBIT with
 * countsIn "affiliate" reduces the section — the reduction can
 * never take the total below $0.00. (Same total the dashboard
 * shows as affiliateEarnedCents.)
 */
async function affiliateEarnedTotalCents(
  db: DB,
  userId: number,
): Promise<number> {
  const rows = await db
    .select({
      total: sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
    })
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.userId, userId),
        eq(schema.transactions.kind, "affiliate_earning"),
      ),
    );
  const real = rows[0]?.total ?? 0;
  const manual = await manualAffiliateEarnedCents(db, userId);
  return Math.max(0, real + manual);
}

// ------------------------------------------------------- daily contest
// DAILY CONTEST (owner-approved 2026-11-26, "haan bana do"). A NEW
// feature — NOT the old Leaderboard with its Daily $100 / Affiliate
// $1500 contests, which the owner ordered removed on 2026-11-22
// (commit d4474b8). Nothing from that removal is restored: the old
// contestJoins / contestPayouts / contestAwards tables are dead
// leftovers and this feature does not touch them.
//
// Rules, exactly as approved:
//  - One contest per UTC calendar day (dayKey "YYYY-MM-DD", 00:00 UTC
//    to 24:00 UTC). The dashboard shows a live countdown to the next
//    UTC midnight; at midnight the contest refreshes.
//  - Ranking: each user's TOTAL earnings during that UTC day, top 30
//    only. EVERY positive earning counts (owner order 2026-11-29 —
//    users were confused that only offer earnings showed):
//    transactions of kinds offer_credit (offers/surveys/games),
//    affiliate_earning (invite-friend withdrawal commissions),
//    checkin_bonus (daily check-in rewards), level_reward, redeem_code,
//    proof_reward and click_ads (Click Ads whole-cent payouts, #35)
//    (see DAILY_CONTEST_EARNING_KINDS below) —
//    PLUS every positive admin_adjust balance credit from Admin
//    (owner order 2026-11-29; see dailyContestTotals for the
//    exactly-once rule on "daily" adds).
//    Deliberately NOT counted, so the totals stay honest:
//      * contest_prize / affiliate_contest_prize — a prize is itself
//        a credit; counting it would let a winner start the next day
//        already ranked (a self-reinforcing loop).
//      * withdrawal / withdrawal_hold / withdrawal_refund — not
//        earnings at all (a refund is money back, not money earned).
//      * any negative row (admin deductions) — only rows with
//        amountCents > 0 are summed. A REVERSED offer credit is the
//        exception (fresh audit #37): its full credited amount is
//        subtracted from the day it was originally credited, so
//        chargeback money can never win a contest. A day already
//        settled stays settled — prizes are never clawed back.
//    affiliate_spending is NOT in the list either: it is a retired
//    kind (see the check-in comment above CHECKIN_EARNING_KINDS) —
//    the old 5%-of-spending commission was display-only and no
//    transaction row of that kind was ever credited, so there is
//    nothing real to count.
//    $0 earners never appear.
//  - Prize pool: the owner's setting daily_contest_total_cents
//    (default $20.00 = 2000 cents). The ladder below is the approved
//    $20.00 split; any other total rescales it proportionally.
//  - Settlement: when a UTC day ends, the top-30 prizes are credited
//    IN FULL to the winners' balances (no 70/30 split — the prize is
//    not an offerwall payout). Settlement is AUTOMATIC (owner order
//    2026-11-29): the server's in-process timer fires at every UTC
//    midnight and once at startup, and every dashboard / contest read
//    also settles due days as a backup — no admin click, and no
//    dashboard visit, is ever needed. It is idempotent per day (see
//    settleDailyContestDay): a redeploy or a repeated call can never
//    double-pay. Each winner also gets a per-user bell notification
//    (kind "contest", target "contest") in the same batch as the
//    credit, so the prize and its notice can never part ways.
//  - A prize is a transactions row of kind "contest_prize", so it
//    shows in the winner's History as "Daily contest prize". It DOES
//    count toward lifetime earnings (totalEarnedCents) and can unlock
//    level rewards (owner order 2026-11-30) — so a prize moves the
//    winner up the Top 100, exactly like any other earning. It still
//    does NOT count in Daily Contest standings (contest_prize is not
//    in DAILY_CONTEST_EARNING_KINDS), so a prize can never feed back
//    into the next day's contest.

const DAILY_CONTEST_MAX_RANK = 30;

// Contest unlock gate (owner orders 2026-11-28 + 2026-12-04) — the
// SAME gate the client reads from getDailyContest /
// getAffiliateContest (unlockCents + contestUnlocked in the
// response; see client/src/contestGate.ts). A user is "unlocked"
// once their LIFETIME total earnings reach the Admin-set amount
// (default $1.00), OR once their stored contest_unlocked flag is 1
// — the flag is set the moment they first cross the amount in
// force, and it NEVER clears, so a user who unlocked at $1 stays
// unlocked forever even if the owner later raises the gate to
// $2/$3 (owner order 2026-12-04). The standings below show ONLY
// unlocked users (owner order 2026-12-01): until a user unlocks
// they do not appear in the Daily or Affiliate Contest boards at
// all — no matter how much they earned that day or how many valid
// invites they have — and they cannot win a prize, because
// settlement pays winners from these same standings functions.
const CONTEST_UNLOCK_DEFAULT_CENTS = 100;

/** The contest unlock amount in force, in cents (default $1.00). */
function contestUnlockAmountFrom(settings: Record<string, string>): number {
  const n = settingInt(settings, "contest_unlock_cents");
  return n >= 1 && n <= 100_000_000 ? n : CONTEST_UNLOCK_DEFAULT_CENTS;
}
const DAILY_CONTEST_DEFAULT_TOTAL_CENTS = 2000;

// Owner-approved ladder at the $20.00 default total, rank 1..30 in
// cents. Sums to exactly 2000: 400+250+150+120+80, then 5×60, 5×50,
// 5×40, 5×30, 5×20.
const DAILY_CONTEST_BASE_LADDER_CENTS: number[] = [
  400, 250, 150, 120, 80,
  60, 60, 60, 60, 60,
  50, 50, 50, 50, 50,
  40, 40, 40, 40, 40,
  30, 30, 30, 30, 30,
  20, 20, 20, 20, 20,
];

interface DailyContestWinner {
  userId: number;
  rank: number;
  earnedCents: number;
  prizeCents: number;
}

/** UTC calendar day key "YYYY-MM-DD" for a date (never local time). */
function utcDayKeyOf(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Milliseconds since epoch of 00:00 UTC on the given UTC day key. */
function utcDayStartMs(dayKey: string): number {
  const [y = 1970, m = 1, d = 1] = dayKey.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

/** The UTC day key `delta` days after `dayKey`. */
function shiftUtcDayKey(dayKey: string, delta: number): string {
  return utcDayKeyOf(new Date(utcDayStartMs(dayKey) + delta * 86400000));
}

/** Milliseconds since epoch of the next UTC midnight after `now`. */
function nextUtcMidnightMs(now = new Date()): number {
  return utcDayStartMs(utcDayKeyOf(now)) + 86400000;
}

/** The owner's daily prize pool, in cents (default $20.00). */
function dailyContestTotalFrom(settings: Record<string, string>): number {
  const n = settingInt(settings, "daily_contest_total_cents");
  return n >= 0 && n <= 100_000_000 ? n : DAILY_CONTEST_DEFAULT_TOTAL_CENTS;
}

/**
 * The prize ladder for a given pool total, rank 1..30 in cents.
 * Each rung is the $20.00 base rung scaled by total/2000 and rounded
 * to cents; the rounding drift (at most a few cents either way) is
 * put on rank 1, so the ladder ALWAYS sums to exactly totalCents —
 * the site never pays a cent more or less than the owner's setting.
 * A total of 0 pays nothing (all rungs 0).
 */
function dailyContestLadder(totalCents: number): number[] {
  if (totalCents <= 0)
    return DAILY_CONTEST_BASE_LADDER_CENTS.map(() => 0);
  const scaled = DAILY_CONTEST_BASE_LADDER_CENTS.map((c) =>
    Math.round((c * totalCents) / DAILY_CONTEST_DEFAULT_TOTAL_CENTS),
  );
  const drift = totalCents - scaled.reduce((s, c) => s + c, 0);
  scaled[0] = (scaled[0] ?? 0) + drift;
  return scaled;
}

/**
 * Transaction kinds that count toward the Daily Contest (owner order
 * 2026-11-29): EVERY positive earning a user makes in the UTC day —
 * offers/surveys/games (offer_credit), invite-friend withdrawal
 * commissions (affiliate_earning), daily check-in rewards
 * (checkin_bonus), level rewards (level_reward), redeem codes
 * (redeem_code), proof rewards (proof_reward) and Click Ads
 * whole-cent payouts (click_ads, #35). Positive
 * admin_adjust balance credits count too (owner order 2026-11-29),
 * but they are summed separately in the two functions below — not
 * in this list — because a "daily" add must be excluded there (it is
 * already counted once through its daily_cents row). What is left out
 * and why is documented in the DAILY CONTEST comment block above.
 */
const DAILY_CONTEST_EARNING_KINDS = [
  "offer_credit",
  "affiliate_earning",
  "checkin_bonus",
  "level_reward",
  "redeem_code",
  "proof_reward",
  // Click Ads whole-cent payouts (#35) count like any earning.
  "click_ads",
] as const;

/** Fresh audit #37: reversed offer credits originally credited in
 *  [start, end), summed per user at their FULL credited amount (the
 *  balance deduction may have been capped — the contest total must
 *  lose the whole earning regardless). */
async function reversedCreditsInRange(
  db: DB,
  start: Date,
  end: Date,
  userId?: number,
): Promise<Map<number, number>> {
  const rows = await db
    .select({
      userId: schema.postbacks.userId,
      cents: sql<number>`coalesce(sum(${schema.postbacks.creditedCents}), 0)`,
    })
    .from(schema.postbacks)
    .where(
      and(
        eq(schema.postbacks.status, "reversed"),
        gt(schema.postbacks.creditedCents, 0),
        gte(schema.postbacks.createdAt, start),
        lt(schema.postbacks.createdAt, end),
        ...(userId !== undefined
          ? [eq(schema.postbacks.userId, userId)]
          : []),
      ),
    )
    .groupBy(schema.postbacks.userId);
  const out = new Map<number, number>();
  for (const r of rows) if (r.userId != null) out.set(r.userId, r.cents);
  return out;
}

/**
 * Every user's Daily Contest total for one UTC day: real earnings
 * from EVERY source (DAILY_CONTEST_EARNING_KINDS, only rows with
 * amountCents > 0 — so a chargeback or admin deduction never reduces
 * the day's total) in [day 00:00 UTC, next day 00:00 UTC), PLUS
 * every positive admin_adjust balance credit from Admin that day
 * (owner order 2026-11-29 — see the exactly-once rule below), PLUS
 * the admin's manual adjustments for that day (kind "daily_cents" —
 * see the ADMIN ADJUST block above). The merged total is clamped at
 * $0.00 when read, so a reduce / set-to-zero can never show negative
 * earnings. Users with no real earnings and no adjustments are absent
 * (not $0).
 * NOTE: no top-30 cut here — the cut belongs to the standings below,
 * because a manual boost can lift a user who is 31st on real earnings
 * alone into the top 30.
 */
async function dailyContestTotals(
  db: DB,
  dayKey: string,
): Promise<Map<number, { earnedCents: number; reachedAtMs: number }>> {
  const start = new Date(utcDayStartMs(dayKey));
  const end = new Date(utcDayStartMs(dayKey) + 86400000);
  const rows = await db
    .select({
      userId: schema.transactions.userId,
      earnedCents:
        sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
      // Tie-break (#29): when this user's counted total last moved.
      // Counted rows are all positive, so the latest one is the
      // moment they reached their final total.
      lastAtMs:
        sql<number>`coalesce(max(${schema.transactions.createdAt}), 0)`,
    })
    .from(schema.transactions)
    .where(
      and(
        inArray(schema.transactions.kind, [...DAILY_CONTEST_EARNING_KINDS]),
        gt(schema.transactions.amountCents, 0),
        gte(schema.transactions.createdAt, start),
        lt(schema.transactions.createdAt, end),
      ),
    )
    .groupBy(schema.transactions.userId);
  const totals = new Map<
    number,
    { earnedCents: number; reachedAtMs: number }
  >();
  const addTotal = (userId: number, delta: number, atMs: number) => {
    const prev = totals.get(userId);
    totals.set(userId, {
      earnedCents: (prev?.earnedCents ?? 0) + delta,
      reachedAtMs: Math.max(prev?.reachedAtMs ?? 0, atMs),
    });
  };
  for (const r of rows) addTotal(r.userId, r.earnedCents, r.lastAtMs);
  // Admin balance adds ALSO count (owner order 2026-11-29): every
  // positive admin_adjust row is a real balance credit, so it counts
  // in the Daily Contest of the day it was made, whatever countsIn
  // was chosen — EXCEPT an add made with countsIn "daily": its
  // transaction note ends with " — counts toward Daily Contest"
  // (appended by adminAdjustBalance in the same batch), and that add
  // is already counted once through its daily_cents row below — so
  // counting the transaction too would double it. The note column is
  // NOT NULL (schema), so NOT LIKE is exact here; the only hole is
  // an admin typing that exact server suffix into a plain add's
  // note, which would be wrongly excluded. Adds with countsIn
  // "checkin" / "affiliate" have no daily_cents row, so their
  // transaction is their only Daily Contest record and counts once
  // (they count in their own section AND in the Daily Contest).
  const adminAdds = await db
    .select({
      userId: schema.transactions.userId,
      earnedCents:
        sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
      lastAtMs:
        sql<number>`coalesce(max(${schema.transactions.createdAt}), 0)`,
    })
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.kind, "admin_adjust"),
        gt(schema.transactions.amountCents, 0),
        notLike(
          schema.transactions.note,
          "% — counts toward Daily Contest",
        ),
        gte(schema.transactions.createdAt, start),
        lt(schema.transactions.createdAt, end),
      ),
    )
    .groupBy(schema.transactions.userId);
  for (const r of adminAdds) addTotal(r.userId, r.earnedCents, r.lastAtMs);
  const manual = await adminAdjustmentSumsWithTime(db, "daily_cents", dayKey);
  for (const [userId, m] of manual) addTotal(userId, m.delta, m.lastAtMs);
  // #37: reversed credits leave the day they were credited in.
  const reversed = await reversedCreditsInRange(db, start, end);
  for (const [userId, cents] of reversed) {
    const prev = totals.get(userId);
    if (prev) prev.earnedCents -= cents;
  }
  return totals;
}

/**
 * The subset of `ids` who are unlocked for the contests: EITHER
 * their stored contest_unlocked flag is 1 (set the moment they
 * first reached the gate amount in force — never cleared, owner
 * order 2026-12-04, so raising the gate never re-locks them) OR
 * their lifetime total earnings have reached the CURRENT gate
 * amount (unlockCents, from contestUnlockAmountFrom). Read fresh
 * on every call — a new earning (or an admin lifetime add) unlocks
 * a user immediately. Empty input → empty set, no query.
 */
async function unlockedUserIds(
  db: DB,
  ids: number[],
  unlockCents: number,
): Promise<Set<number>> {
  if (ids.length === 0) return new Set<number>();
  // Fresh audit #39: chunk the IN list — a contest day with lakhs
  // of earners would otherwise exceed SQLite's bound-variable
  // limit and settlement would fail instead of paying.
  const unlocked = new Set<number>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({
        id: schema.users.id,
        totalEarnedCents: schema.users.totalEarnedCents,
        contestUnlocked: schema.users.contestUnlocked,
        blocked: schema.users.blocked,
        emailVerified: schema.users.emailVerified,
      })
      .from(schema.users)
      .where(inArray(schema.users.id, ids.slice(i, i + 500)));
    for (const r of rows) {
      // #48: blocked/unverified never appear in contest standings
      // and can never win a prize (settlement uses these standings).
      if (
        canReceiveMoney(r) &&
        (r.contestUnlocked === 1 || r.totalEarnedCents >= unlockCents)
      )
        unlocked.add(r.id);
    }
  }
  return unlocked;
}

/**
 * Lazy unlock for one viewer (owner order 2026-12-04): if the
 * user's lifetime already reaches the gate amount in force, set
 * their permanent contest_unlocked flag now. Returns whether the
 * user is unlocked (flag OR lifetime at/above the amount). The
 * flag is never cleared.
 */
async function ensureContestUnlocked(
  db: DB,
  user: { id: number; totalEarnedCents: number; contestUnlocked: number },
  unlockCents: number,
): Promise<boolean> {
  const unlocked =
    user.contestUnlocked === 1 || user.totalEarnedCents >= unlockCents;
  if (unlocked && user.contestUnlocked !== 1) {
    await db
      .update(schema.users)
      .set({ contestUnlocked: 1 })
      .where(eq(schema.users.id, user.id));
  }
  return unlocked;
}

/**
 * Top-30 standings for one UTC day: userId + total earnings from
 * every source in [day 00:00 UTC, next day 00:00 UTC) PLUS manual
 * adjustments for that day, highest first. Only users with earnings
 * > $0 appear (the site-wide rule: $0 never shows) — so a user the
 * admin zeroed drops off the board. Owner order 2026-12-01: only
 * UNLOCKED users appear at all — a locked user never shows,
 * whatever they earned today, and cannot win a prize (settlement
 * settles from this same function, so the filter covers prizes too).
 * A manual boost on a locked user stays hidden until they unlock.
 */
async function dailyContestStandings(
  db: DB,
  dayKey: string,
  limit: number = DAILY_CONTEST_MAX_RANK,
): Promise<{ userId: number; earnedCents: number; reachedAtMs: number }[]> {
  const totals = await dailyContestTotals(db, dayKey);
  const unlockCents = contestUnlockAmountFrom(await getSettings(db));
  const unlocked = await unlockedUserIds(db, [...totals.keys()], unlockCents);
  return [...totals.entries()]
    .filter(([userId]) => unlocked.has(userId))
    .map(([userId, t]) => ({
      userId,
      earnedCents: Math.max(0, t.earnedCents),
      reachedAtMs: t.reachedAtMs,
    }))
    .filter((r) => r.earnedCents > 0)
    // Deterministic tie-break (#29): equal earnings rank by who
    // reached that total FIRST, then by user id — never by the
    // order the database happened to return rows in, so the board
    // and the settlement always agree on rank and prize.
    .sort(
      (a, b) =>
        b.earnedCents - a.earnedCents ||
        a.reachedAtMs - b.reachedAtMs ||
        a.userId - b.userId,
    )
    .slice(0, limit);
}

/**
 * One user's Daily Contest earnings for one UTC day, split into real
 * earnings (every counted kind — same list as dailyContestTotals —
 * PLUS positive admin_adjust balance credits, except a "daily" add,
 * which is counted once through its daily_cents row) and manual
 * adjustments, for the Admin panel (so the owner sees what is real
 * and what he added before adjusting again). Admin adds land in
 * realCents — they ARE real balance credits — while daily_cents
 * stays in manualCents. The response shape is unchanged: realCents
 * is the sum of all counted kinds, manualCents the admin's
 * daily_cents adjustments, totalCents the sum clamped at $0.00.
 */
async function dailyContestEarnedFor(
  db: DB,
  userId: number,
  dayKey: string,
): Promise<{ realCents: number; manualCents: number; totalCents: number }> {
  const start = new Date(utcDayStartMs(dayKey));
  const end = new Date(utcDayStartMs(dayKey) + 86400000);
  const rows = await db
    .select({
      earnedCents:
        sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
    })
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.userId, userId),
        inArray(schema.transactions.kind, [...DAILY_CONTEST_EARNING_KINDS]),
        gt(schema.transactions.amountCents, 0),
        gte(schema.transactions.createdAt, start),
        lt(schema.transactions.createdAt, end),
      ),
    );
  // Same admin-add rule as dailyContestTotals: positive admin_adjust
  // credits count here too, except a "daily" add (already counted
  // once through its daily_cents row below). They land in realCents
  // — they ARE real balance credits.
  const adminAddRows = await db
    .select({
      earnedCents:
        sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
    })
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.userId, userId),
        eq(schema.transactions.kind, "admin_adjust"),
        gt(schema.transactions.amountCents, 0),
        notLike(
          schema.transactions.note,
          "% — counts toward Daily Contest",
        ),
        gte(schema.transactions.createdAt, start),
        lt(schema.transactions.createdAt, end),
      ),
    );
  const reversedCents =
    (await reversedCreditsInRange(db, start, end, userId)).get(userId) ?? 0;
  const realCents =
    (rows[0]?.earnedCents ?? 0) +
    (adminAddRows[0]?.earnedCents ?? 0) -
    reversedCents;
  const manualCents =
    (await adminAdjustmentSums(db, "daily_cents", dayKey)).get(userId) ?? 0;
  return {
    realCents,
    manualCents,
    totalCents: Math.max(0, realCents + manualCents),
  };
}

/**
 * Settle one finished UTC day: credit the top-30 prizes in full.
 * IDEMPOTENT + ATOMIC (#6) — the settlement row (UNIQUE day_key)
 * and every prize land in ONE batch; a crash rolls both back so a
 * retry still pays, and a concurrent settle loses on the UNIQUE
 * index with its payments rolled back. Returns settled:false when the
 * day was already settled. Prizes are real earnings (owner order
 * 2026-11-30): each prize is added to the winner's lifetime
 * totalEarnedCents in the same batch as the balance credit, and
 * checkLevelUps runs for each winner right after the batch, so a
 * prize can move the winner up the Top 100 and unlock a level
 * reward. The prize itself still never counts in Daily Contest
 * standings (contest_prize is not in DAILY_CONTEST_EARNING_KINDS),
 * so there is no feedback loop. The total used is the owner's
 * setting at settlement time.
 */
const contestSettleQueues = new Map<string, Promise<unknown>>();
async function runContestSettleSerialized<T>(
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  const prev = contestSettleQueues.get(key) ?? Promise.resolve();
  const next = prev.then(run, run);
  contestSettleQueues.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

async function settleDailyContestDay(
  db: DB,
  dayKey: string,
  totalCents: number,
): Promise<{
  settled: boolean;
  winners: DailyContestWinner[];
  totalPaidCents: number;
}> {
  return runContestSettleSerialized(`daily:${dayKey}`, () =>
    settleDailyContestDayInner(db, dayKey, totalCents),
  );
}

async function settleDailyContestDayInner(
  db: DB,
  dayKey: string,
  totalCents: number,
): Promise<{
  settled: boolean;
  winners: DailyContestWinner[];
  totalPaidCents: number;
}> {
  const existing = await db
    .select()
    .from(schema.dailyContestSettlements)
    .where(eq(schema.dailyContestSettlements.dayKey, dayKey))
    .limit(1);
  if (existing.length > 0)
    return { settled: false, winners: [], totalPaidCents: 0 };
  // Ask for spare standings (#29): a winner whose user row is gone
  // must not eat a rank/prize or be counted in the paid total — the
  // next real user moves up into the paid ranks instead.
  const standings = await dailyContestStandings(
    db,
    dayKey,
    DAILY_CONTEST_MAX_RANK + 50,
  );
  const ladder = dailyContestLadder(totalCents);
  const users =
    standings.length > 0
      ? await db
          .select()
          .from(schema.users)
          .where(
            inArray(
              schema.users.id,
              standings.map((s) => s.userId),
            ),
          )
      : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  const winners: DailyContestWinner[] = standings
    .filter((s) => { const u = byId.get(s.userId); return !!u && canReceiveMoney(u); })
    .slice(0, DAILY_CONTEST_MAX_RANK)
    .map((s, i) => ({
      userId: s.userId,
      rank: i + 1,
      earnedCents: s.earnedCents,
      prizeCents: ladder[i] ?? 0,
    }))
    .filter((w) => w.prizeCents > 0);
  // Atomic marker + payments (#6): the settlement marker and every
  // prize credit/history/bell land in ONE batch (one SQLite
  // transaction). A crash or failure rolls the marker back with the
  // payments, so the next settle call retries and pays — a marker
  // can never exist without its prizes. A concurrent settle loses
  // on the marker's UNIQUE index and its whole batch (payments
  // included) rolls back, so nobody is paid twice.
  const statements: BatchItem<"sqlite">[] = [
    db.insert(schema.dailyContestSettlements).values({
      dayKey: dayKey,
      totalCents,
      winnersJson: JSON.stringify(winners),
    }),
  ];
  const settleNowMs = Date.now();
  for (const w of winners) {
    const user = byId.get(w.userId);
    if (!user) continue;
    // Fresh audit #39 changes() chain: if the winner row vanished
    // after standings were read, the update changes 0 rows and the
    // History/bell inserts insert nothing — no orphan prize rows.
    statements.push(
      db.run(
        sql`UPDATE users SET balance_cents = balance_cents + ${w.prizeCents}, total_earned_cents = total_earned_cents + ${w.prizeCents} WHERE id = ${w.userId} AND blocked = 0 AND email_verified = 1`,
      ) as BatchItem<"sqlite">,
      db.run(
        sql`INSERT INTO transactions (user_id, kind, amount_cents, note, created_at) SELECT ${w.userId}, 'contest_prize', ${w.prizeCents}, ${`Daily Contest prize — Rank #${w.rank} — ${dayKey}`}, ${settleNowMs} WHERE changes() > 0`,
      ) as BatchItem<"sqlite">,
      db.run(
        sql`INSERT INTO announcements (kind, user_id, title, body, target, created_at, updated_at) SELECT 'contest', ${w.userId}, ${`Daily Contest prize — $${(w.prizeCents / 100).toFixed(2)}`}, ${`You finished Rank #${w.rank} in the Daily Contest for ${dayKey} and won $${(w.prizeCents / 100).toFixed(2)}. The prize is already in your balance.`}, 'contest', ${settleNowMs}, ${settleNowMs} WHERE changes() > 0`,
      ) as BatchItem<"sqlite">,
    );
  }
  try {
    const [first, ...rest] = statements;
    if (first) await db.batch([first, ...rest]);
  } catch (err) {
    // Lost the race (marker UNIQUE) or the batch failed: if a
    // marker now exists, the winner paid — report not-settled.
    // Otherwise nothing was recorded; rethrow so the next call
    // retries the whole settlement.
    const nowExisting = await db
      .select({ id: schema.dailyContestSettlements.id })
      .from(schema.dailyContestSettlements)
      .where(eq(schema.dailyContestSettlements.dayKey, dayKey))
      .limit(1);
    if (nowExisting.length > 0)
      return { settled: false, winners: [], totalPaidCents: 0 };
    throw err;
  }
  // Prizes move levels too: checkLevelUps re-reads each winner
  // after the batch and pays any title reward the prize unlocked.
  for (const w of winners) {
    if (!byId.has(w.userId)) continue;
    await checkLevelUps(db, w.userId);
  }
  return {
    settled: true,
    winners,
    totalPaidCents: winners.reduce((s, w) => s + w.prizeCents, 0),
  };
}

// ------------------------------------------------- settle throttle (#73)
// settleDueContests is reachable without sign-in (the midnight timer
// dispatches it with no token), and every dashboard/contest read
// also settles lazily — so before this gate, anyone could make the
// server re-read all settings and re-check both contests on every
// request, forever, for free. The gate bounds that load:
//   - Once a contest is caught up for the current UTC day/week,
//     further calls in the same period return at once, no DB work.
//     A new period always runs again, so the midnight timer is
//     never throttled by a run from the period before.
//   - Concurrent calls share ONE in-flight run instead of each
//     starting its own settlement scan.
//   - If a run fails or makes no progress, retries in the same
//     period are at most one per 10 seconds; the next dashboard
//     load / timer after that still settles. A run that settled
//     backlog periods may be followed at once — backlog is finite
//     (each period settles once, ever), so that cannot be spammed.
// Settlement itself is unchanged and still idempotent (UNIQUE
// marker), so the gate can only ever delay a retry by seconds —
// it can never skip a period or pay twice.
const SETTLE_RETRY_MIN_MS = 10_000;
interface ContestSettleGateState<R> {
  inFlight: Promise<R> | null;
  caughtUpPeriod: string;
  lastRunPeriod: string;
  lastRunStartedAt: number;
  lastRunProcessed: number;
}
function newSettleGateState<R>(): ContestSettleGateState<R> {
  return { inFlight: null, caughtUpPeriod: "", lastRunPeriod: "", lastRunStartedAt: 0, lastRunProcessed: 0 };
}
async function runSettleGated<R extends { caughtUp: boolean; processed: number }>(
  state: ContestSettleGateState<R>,
  periodKey: string,
  empty: () => R,
  run: () => Promise<R>,
): Promise<R> {
  if (state.caughtUpPeriod === periodKey) return empty();
  if (state.inFlight) return state.inFlight;
  const now = Date.now();
  if (
    state.lastRunPeriod === periodKey &&
    state.lastRunProcessed === 0 &&
    now - state.lastRunStartedAt < SETTLE_RETRY_MIN_MS
  )
    return empty();
  state.lastRunPeriod = periodKey;
  state.lastRunStartedAt = now;
  state.lastRunProcessed = 0;
  const p = (async () => {
    const r = await run();
    state.lastRunProcessed = r.processed;
    if (r.caughtUp) state.caughtUpPeriod = periodKey;
    return r;
  })();
  state.inFlight = p;
  try {
    return await p;
  } finally {
    if (state.inFlight === p) state.inFlight = null;
  }
}
const dailySettleGate = newSettleGateState<{
  settledDays: string[];
  caughtUp: boolean;
  processed: number;
}>();
const affiliateSettleGate = newSettleGateState<{
  settledWeeks: string[];
  caughtUp: boolean;
  processed: number;
}>();

/**
 * Settle every finished UTC day that is not settled yet, from the
 * contest's start day (the first day this code ran — prizes are never
 * paid for days before the feature existed) up to yesterday. The
 * start day is recorded once in settings the first time this runs.
 * Safe to call on any read: already-settled days are skipped, and a
 * failure settles nothing — the next read retries.
 */
async function settleDueDailyContestsRun(
  db: DB,
): Promise<{ settledDays: string[]; caughtUp: boolean; processed: number }> {
  const settings = await ensureContestPoolHistory(db, await getSettings(db));
  const dailyPoolHistory = contestPoolHistoryFrom(settings, "daily_contest_pool_history_json");
  const todayKey = utcDayKeyOf(new Date());
  let startKey = (settings["daily_contest_start_day"] ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startKey)) {
    startKey = todayKey;
    await db
      .insert(schema.settings)
      .values({ key: "daily_contest_start_day", value: startKey })
      .onConflictDoNothing();
  }
  const settledDays: string[] = [];
  // Forever rolling (#38) with no skipped gap (#29): scan from the
  // start day, skip days that already have a settlement row, and
  // settle the UNSETTLED ones — a gap before the latest settled day
  // (a deleted row, a moved start day) is paid, never skipped
  // forever. The per-call cap counts only days actually settled, so
  // old settled days never spend it and recent days are always
  // reached; the next call continues any remaining backlog.
  const settledRows = await db
    .select({ dayKey: schema.dailyContestSettlements.dayKey })
    .from(schema.dailyContestSettlements)
    .where(
      and(
        gte(schema.dailyContestSettlements.dayKey, startKey),
        lt(schema.dailyContestSettlements.dayKey, todayKey),
      ),
    );
  const settledSet = new Set(settledRows.map((r) => r.dayKey));
  let day = startKey;
  let processed = 0;
  while (day < todayKey && processed < 366) {
    if (!settledSet.has(day)) {
      processed++;
      const r = await settleDailyContestDay(db, day,
        contestPoolForPeriodEnd(dailyPoolHistory, utcDayStartMs(day) + 86400000, dailyContestTotalFrom(settings)));
      if (r.settled) settledDays.push(day);
    }
    day = shiftUtcDayKey(day, 1);
  }
  return { settledDays, caughtUp: day >= todayKey, processed };
}

/** Gated entry point — see the settle throttle (#73) above. */
async function settleDueDailyContests(
  db: DB,
): Promise<{ settledDays: string[]; caughtUp: boolean; processed: number }> {
  return runSettleGated(
    dailySettleGate,
    utcDayKeyOf(new Date()),
    () => ({ settledDays: [], caughtUp: true, processed: 0 }),
    () => settleDueDailyContestsRun(db),
  );
}

/** Settle due days, but never let a settlement failure break a read. */
async function settleDueDailyContestsBestEffort(db: DB): Promise<void> {
  try {
    await settleDueDailyContests(db);
  } catch {
    // The next read retries; the page must still load.
  }
}

// ------------------------------------------------- affiliate contest
// AFFILIATE CONTEST (owner-approved 2026-11-28) — a weekly contest
// for inviters, in the dashboard More / All-sections menu (never on
// the public homepage), same shape as the Daily Contest above:
//  - Week: Monday 00:00 UTC to Sunday 23:59 UTC. The dashboard
//    shows a live countdown to the next Monday 00:00 UTC; at Monday
//    the contest refreshes.
//  - Ranking: each user's VALID invites during that UTC week, top 30
//    only. An invite is valid when the invited user took their FIRST
//    withdrawal and the admin approved it inside that week. Signups
//    alone never count, and an invitee's later withdrawals never
//    count again — one invitee can make their inviter count once,
//    ever. Users with no valid invite never appear.
//  - Prize pool: the owner's setting affiliate_contest_total_cents
//    (default $50.00 = 5000 cents). The ladder below is the approved
//    $50.00 split; any other total rescales it proportionally.
//  - Settlement: when a UTC week ends, the top-30 prizes are credited
//    IN FULL to the winners' balances (no 70/30 split). Settlement is
//    AUTOMATIC (owner order 2026-11-29): the server's in-process
//    timer fires at every UTC midnight — an Affiliate week always ends
//    on a Monday 00:00 UTC — and once at startup, and every
//    dashboard / contest read also settles due weeks as a backup — no
//    admin click, and no dashboard visit, is ever needed. It is
//    idempotent per week (see settleAffiliateContestWeek): a redeploy
//    or a repeated call can never double-pay. Each winner also gets a
//    per-user bell notification (kind "contest", target
//    "affiliate-contest") in the same batch as the credit.
//  - A prize is a transactions row of kind "affiliate_contest_prize",
//    so it shows in the winner's History as "Affiliate Contest
//    prize". It DOES count toward lifetime earnings (totalEarnedCents)
//    and can unlock level rewards (owner order 2026-11-30) — so a
//    prize moves the winner up the Top 100, exactly like any other
//    earning. It still never counts in any contest standings, so a
//    prize can never feed back into a contest.

const AFFILIATE_CONTEST_MAX_RANK = 30;
const AFFILIATE_CONTEST_DEFAULT_TOTAL_CENTS = 5000;

// Owner-approved ladder at the $50.00 default total, rank 1..30 in
// cents. Sums to exactly 5000: 1000+625+375+300+200, then 5×150,
// 5×125, 5×100, 5×75, 5×50.
const AFFILIATE_CONTEST_BASE_LADDER_CENTS: number[] = [
  1000, 625, 375, 300, 200,
  150, 150, 150, 150, 150,
  125, 125, 125, 125, 125,
  100, 100, 100, 100, 100,
  75, 75, 75, 75, 75,
  50, 50, 50, 50, 50,
];

interface AffiliateContestWinner {
  userId: number;
  rank: number;
  validInvites: number;
  prizeCents: number;
}

/** UTC Monday ("YYYY-MM-DD") of the week containing the given date. */
function utcWeekKeyOf(d: Date): string {
  const dow = d.getUTCDay(); // 0 = Sunday … 6 = Saturday
  const sinceMonday = (dow + 6) % 7;
  return utcDayKeyOf(
    new Date(
      Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - sinceMonday),
    ),
  );
}

/** The UTC week key `delta` weeks after `weekKey`. */
function shiftUtcWeekKey(weekKey: string, delta: number): string {
  return shiftUtcDayKey(weekKey, delta * 7);
}

/** Milliseconds since epoch of the next Monday 00:00 UTC after `now`. */
function nextUtcMondayMs(now = new Date()): number {
  return utcDayStartMs(shiftUtcWeekKey(utcWeekKeyOf(now), 1));
}

/** The owner's weekly prize pool, in cents (default $50.00). */
function affiliateContestTotalFrom(settings: Record<string, string>): number {
  const n = settingInt(settings, "affiliate_contest_total_cents");
  return n >= 0 && n <= 100_000_000 ? n : AFFILIATE_CONTEST_DEFAULT_TOTAL_CENTS;
}

// Contest pool history (owner fix #68, 2026-12-17): yesterday's prize
// must come from yesterday's pool, never from a pool the owner changed
// today. Every Admin pool change is recorded with the moment it took
// effect; settlement for a finished day/week uses the last pool that
// was in force before that period ended. The first recorded entry is
// the pool that was already in force (effective from the epoch), so a
// change made today can never rewrite an earlier unsettled period.
interface ContestPoolEntry { effectiveAt: number; totalCents: number }
function contestPoolHistoryFrom(settings: Record<string, string>, key: string): ContestPoolEntry[] {
  try {
    const v: unknown = JSON.parse(settings[key] ?? "[]");
    if (!Array.isArray(v)) return [];
    return v
      .filter((e): e is ContestPoolEntry => !!e && typeof e === "object"
        && Number.isFinite((e as ContestPoolEntry).effectiveAt)
        && Number.isFinite((e as ContestPoolEntry).totalCents))
      .map((e) => ({ effectiveAt: e.effectiveAt, totalCents: Math.max(0, Math.round(e.totalCents)) }))
      .sort((a, b) => a.effectiveAt - b.effectiveAt);
  } catch { return []; }
}
function contestPoolForPeriodEnd(history: ContestPoolEntry[], periodEndMs: number, fallbackCents: number): number {
  let pool = fallbackCents;
  for (const e of history) {
    if (e.effectiveAt < periodEndMs) pool = e.totalCents;
    else break;
  }
  return pool;
}
async function ensureContestPoolHistory(db: DB, settings: Record<string, string>): Promise<Record<string, string>> {
  const out = { ...settings };
  for (const [historyKey, current] of [
    ["daily_contest_pool_history_json", dailyContestTotalFrom(settings)],
    ["affiliate_contest_pool_history_json", affiliateContestTotalFrom(settings)],
  ] as const) {
    if (contestPoolHistoryFrom(settings, historyKey).length === 0) {
      const seeded = JSON.stringify([{ effectiveAt: 0, totalCents: current }]);
      await saveSetting(db, historyKey, seeded);
      out[historyKey] = seeded;
    }
  }
  return out;
}

/**
 * The prize ladder for a given pool total, rank 1..30 in cents.
 * Each rung is the $50.00 base rung scaled by total/5000 and rounded
 * to cents; the rounding drift (at most a few cents either way) is
 * put on rank 1, so the ladder ALWAYS sums to exactly totalCents —
 * the site never pays a cent more or less than the owner's setting.
 * A total of 0 pays nothing (all rungs 0).
 */
function affiliateContestLadder(totalCents: number): number[] {
  if (totalCents <= 0)
    return AFFILIATE_CONTEST_BASE_LADDER_CENTS.map(() => 0);
  const scaled = AFFILIATE_CONTEST_BASE_LADDER_CENTS.map((c) =>
    Math.round((c * totalCents) / AFFILIATE_CONTEST_DEFAULT_TOTAL_CENTS),
  );
  const drift = totalCents - scaled.reduce((s, c) => s + c, 0);
  scaled[0] = (scaled[0] ?? 0) + drift;
  return scaled;
}

/**
 * Every user's REAL valid invites for one UTC week: an invited user
 * whose FIRST approved withdrawal was decided inside [week Monday
 * 00:00 UTC, next Monday 00:00 UTC). No manual adjustments here —
 * this is the real count only, so the Admin panel can show real vs
 * manual side by side.
 */
async function affiliateContestRealTotals(
  db: DB,
  weekKey: string,
): Promise<Map<number, { validInvites: number; reachedAtMs: number }>> {
  const startMs = utcDayStartMs(weekKey);
  const endMs = startMs + 7 * 86400000;
  // #28: one SQL aggregate — an invitee counts for their referrer
  // when their FIRST approved withdrawal (earliest decided/created)
  // falls inside this week. No whole users/withdrawals load, no
  // 10,000-row cap that silently dropped later invitees.
  const rows = await db
    .select({
      referredById: schema.users.referredById,
      valid: sql<number>`count(distinct ${schema.withdrawals.userId})`,
      // Tie-break (#29): when this invitee became valid.
      firstAtMs: sql<number>`min(coalesce(${schema.withdrawals.decidedAt}, ${schema.withdrawals.createdAt}))`,
    })
    .from(schema.withdrawals)
    .innerJoin(schema.users, eq(schema.users.id, schema.withdrawals.userId))
    .where(
      and(
        eq(schema.withdrawals.status, "approved"),
        isNotNull(schema.users.referredById),
      ),
    )
    .groupBy(schema.users.referredById, schema.withdrawals.userId)
    .having(
      sql`min(coalesce(${schema.withdrawals.decidedAt}, ${schema.withdrawals.createdAt})) >= ${startMs} and min(coalesce(${schema.withdrawals.decidedAt}, ${schema.withdrawals.createdAt})) < ${endMs}`,
    );
  const counts = new Map<
    number,
    { validInvites: number; reachedAtMs: number }
  >();
  for (const r of rows) {
    if (r.referredById == null) continue;
    const prev = counts.get(r.referredById);
    counts.set(r.referredById, {
      validInvites: (prev?.validInvites ?? 0) + 1,
      // The last valid invite is the moment the final count was reached.
      reachedAtMs: Math.max(prev?.reachedAtMs ?? 0, r.firstAtMs ?? 0),
    });
  }
  return counts;
}

/**
 * Every user's Affiliate Contest total for one UTC week: real valid
 * invites PLUS the admin's manual adjustments for that week (kind
 * "affiliate_invites" — see the ADMIN ADJUST block above). No fake
 * invitee account and no fake withdrawal is ever created — the manual
 * part lives only in admin_adjustments. The merged total is clamped
 * at 0 when read, so a reduce / set-to-zero can never show negative
 * invites. NOTE: no top-30 cut here — a manual boost can lift a user
 * with zero real invites into the top 30.
 */
async function affiliateContestTotals(
  db: DB,
  weekKey: string,
): Promise<Map<number, { validInvites: number; reachedAtMs: number }>> {
  const totals = await affiliateContestRealTotals(db, weekKey);
  const manual = await adminAdjustmentSumsWithTime(
    db,
    "affiliate_invites",
    weekKey,
  );
  for (const [userId, m] of manual) {
    const prev = totals.get(userId);
    totals.set(userId, {
      validInvites: (prev?.validInvites ?? 0) + m.delta,
      reachedAtMs: Math.max(prev?.reachedAtMs ?? 0, m.lastAtMs),
    });
  }
  return totals;
}

/**
 * Top-30 standings for one UTC week: userId + VALID invites in
 * [week Monday 00:00 UTC, next Monday 00:00 UTC), highest first.
 * Valid = an invited user whose FIRST approved withdrawal was
 * decided inside that week, PLUS the admin's manual invites for
 * that week. Only users with at least one valid invite appear — so
 * a user the admin zeroed drops off the board. Owner order
 * 2026-12-01: only UNLOCKED users appear at all — a locked user
 * never shows, however many valid invites they have (even one), and
 * cannot win a prize (settlement settles from this same function,
 * so the filter covers prizes too). A manual boost on a locked user
 * stays hidden until they unlock.
 */
async function affiliateContestStandings(
  db: DB,
  weekKey: string,
  limit: number = AFFILIATE_CONTEST_MAX_RANK,
): Promise<{ userId: number; validInvites: number; reachedAtMs: number }[]> {
  const totals = await affiliateContestTotals(db, weekKey);
  const unlockCents = contestUnlockAmountFrom(await getSettings(db));
  const unlocked = await unlockedUserIds(db, [...totals.keys()], unlockCents);
  return [...totals.entries()]
    .filter(([userId]) => unlocked.has(userId))
    .map(([userId, t]) => ({
      userId,
      validInvites: Math.max(0, t.validInvites),
      reachedAtMs: t.reachedAtMs,
    }))
    .filter((r) => r.validInvites > 0)
    // Deterministic tie-break (#29): equal invites rank by who
    // reached that count FIRST, then by user id — never query order.
    .sort(
      (a, b) =>
        b.validInvites - a.validInvites ||
        a.reachedAtMs - b.reachedAtMs ||
        a.userId - b.userId,
    )
    .slice(0, limit);
}

/**
 * One user's Affiliate Contest invites for one UTC week, split into
 * real valid invites and manual adjustments, for the Admin panel (so
 * the owner sees what is real and what he added before adjusting
 * again).
 */
async function affiliateContestInvitesFor(
  db: DB,
  userId: number,
  weekKey: string,
): Promise<{ realInvites: number; manualInvites: number; validInvites: number }> {
  const realInvites =
    (await affiliateContestRealTotals(db, weekKey)).get(userId)
      ?.validInvites ?? 0;
  const manualInvites =
    (await adminAdjustmentSums(db, "affiliate_invites", weekKey)).get(
      userId,
    ) ?? 0;
  return {
    realInvites,
    manualInvites,
    validInvites: Math.max(0, realInvites + manualInvites),
  };
}

/**
 * Settle one finished UTC week: credit the top-30 prizes in full.
 * IDEMPOTENT + ATOMIC (#6) — the settlement row (UNIQUE week_key)
 * and every prize land in ONE batch; a crash rolls both back so a
 * retry still pays, and a concurrent settle loses on the UNIQUE
 * index with its payments rolled back. Returns settled:false when the
 * week was already settled. Prizes are real earnings (owner order
 * 2026-11-30): each prize is added to the winner's lifetime
 * totalEarnedCents in the same batch as the balance credit, and
 * checkLevelUps runs for each winner right after the batch, so a
 * prize can move the winner up the Top 100 and unlock a level
 * reward. The prize itself still never counts in any contest
 * standings, so there is no feedback loop. The total used is the
 * owner's setting at settlement time.
 */
async function settleAffiliateContestWeek(
  db: DB,
  weekKey: string,
  totalCents: number,
): Promise<{
  settled: boolean;
  winners: AffiliateContestWinner[];
  totalPaidCents: number;
}> {
  return runContestSettleSerialized(`affiliate:${weekKey}`, () =>
    settleAffiliateContestWeekInner(db, weekKey, totalCents),
  );
}

async function settleAffiliateContestWeekInner(
  db: DB,
  weekKey: string,
  totalCents: number,
): Promise<{
  settled: boolean;
  winners: AffiliateContestWinner[];
  totalPaidCents: number;
}> {
  const existing = await db
    .select()
    .from(schema.affiliateContestSettlements)
    .where(eq(schema.affiliateContestSettlements.weekKey, weekKey))
    .limit(1);
  if (existing.length > 0)
    return { settled: false, winners: [], totalPaidCents: 0 };
  // Spare standings (#29): a winner whose user row is gone must not
  // eat a rank/prize or count in the paid total — the next real
  // user moves up into the paid ranks instead.
  const standings = await affiliateContestStandings(
    db,
    weekKey,
    AFFILIATE_CONTEST_MAX_RANK + 50,
  );
  const ladder = affiliateContestLadder(totalCents);
  const users =
    standings.length > 0
      ? await db
          .select()
          .from(schema.users)
          .where(
            inArray(
              schema.users.id,
              standings.map((s) => s.userId),
            ),
          )
      : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  const winners: AffiliateContestWinner[] = standings
    .filter((s) => { const u = byId.get(s.userId); return !!u && canReceiveMoney(u); })
    .slice(0, AFFILIATE_CONTEST_MAX_RANK)
    .map((s, i) => ({
      userId: s.userId,
      rank: i + 1,
      validInvites: s.validInvites,
      prizeCents: ladder[i] ?? 0,
    }))
    .filter((w) => w.prizeCents > 0);
  // Atomic marker + payments (#6): the settlement marker and every
  // prize credit/history/bell land in ONE batch (one SQLite
  // transaction). A crash or failure rolls the marker back with the
  // payments, so the next settle call retries and pays — a marker
  // can never exist without its prizes. A concurrent settle loses
  // on the marker's UNIQUE index and its whole batch (payments
  // included) rolls back, so nobody is paid twice.
  const statements: BatchItem<"sqlite">[] = [
    db.insert(schema.affiliateContestSettlements).values({
      weekKey: weekKey,
      totalCents,
      winnersJson: JSON.stringify(winners),
    }),
  ];
  const settleNowMs = Date.now();
  for (const w of winners) {
    const user = byId.get(w.userId);
    if (!user) continue;
    // Fresh audit #39 changes() chain — same ghost-winner guard as
    // the Daily Contest: no user row, no History/bell orphan rows.
    statements.push(
      db.run(
        sql`UPDATE users SET balance_cents = balance_cents + ${w.prizeCents}, total_earned_cents = total_earned_cents + ${w.prizeCents} WHERE id = ${w.userId} AND blocked = 0 AND email_verified = 1`,
      ) as BatchItem<"sqlite">,
      db.run(
        sql`INSERT INTO transactions (user_id, kind, amount_cents, note, created_at) SELECT ${w.userId}, 'affiliate_contest_prize', ${w.prizeCents}, ${`Affiliate Contest prize — Rank #${w.rank} — week of ${weekKey}`}, ${settleNowMs} WHERE changes() > 0`,
      ) as BatchItem<"sqlite">,
      db.run(
        sql`INSERT INTO announcements (kind, user_id, title, body, target, created_at, updated_at) SELECT 'contest', ${w.userId}, ${`Affiliate Contest prize — $${(w.prizeCents / 100).toFixed(2)}`}, ${`You finished Rank #${w.rank} in the Affiliate Contest for the week of ${weekKey} with ${w.validInvites} valid invite${w.validInvites === 1 ? "" : "s"} and won $${(w.prizeCents / 100).toFixed(2)}. The prize is already in your balance.`}, 'affiliate-contest', ${settleNowMs}, ${settleNowMs} WHERE changes() > 0`,
      ) as BatchItem<"sqlite">,
    );
  }
  try {
    const [first, ...rest] = statements;
    if (first) await db.batch([first, ...rest]);
  } catch (err) {
    // Lost the race (marker UNIQUE) or the batch failed: if a
    // marker now exists, the winner paid — report not-settled.
    // Otherwise nothing was recorded; rethrow so the next call
    // retries the whole settlement.
    const nowExisting = await db
      .select({ id: schema.affiliateContestSettlements.id })
      .from(schema.affiliateContestSettlements)
      .where(eq(schema.affiliateContestSettlements.weekKey, weekKey))
      .limit(1);
    if (nowExisting.length > 0)
      return { settled: false, winners: [], totalPaidCents: 0 };
    throw err;
  }
  // Prizes move levels too: checkLevelUps re-reads each winner
  // after the batch and pays any title reward the prize unlocked.
  for (const w of winners) {
    if (!byId.has(w.userId)) continue;
    await checkLevelUps(db, w.userId);
  }
  return {
    settled: true,
    winners,
    totalPaidCents: winners.reduce((s, w) => s + w.prizeCents, 0),
  };
}

/**
 * Settle every finished UTC week that is not settled yet, from the
 * contest's start week (the first week this code ran — prizes are
 * never paid for weeks before the feature existed) up to last week.
 * The start week is recorded once in settings the first time this
 * runs. Safe to call on any read: already-settled weeks are skipped,
 * and a failure settles nothing — the next read retries.
 */
async function settleDueAffiliateContestsRun(
  db: DB,
): Promise<{ settledWeeks: string[]; caughtUp: boolean; processed: number }> {
  const settings = await ensureContestPoolHistory(db, await getSettings(db));
  const affiliatePoolHistory = contestPoolHistoryFrom(settings, "affiliate_contest_pool_history_json");
  const thisWeekKey = utcWeekKeyOf(new Date());
  let startKey = (settings["affiliate_contest_start_week"] ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startKey)) {
    startKey = thisWeekKey;
    await db
      .insert(schema.settings)
      .values({ key: "affiliate_contest_start_week", value: startKey })
      .onConflictDoNothing();
  }
  const settledWeeks: string[] = [];
  // Forever rolling (#38) with no skipped gap (#29): same scene as
  // the Daily Contest — scan from the start week, skip settled
  // weeks, settle the unsettled ones wherever they sit. The cap
  // counts only weeks actually settled, so old weeks never spend
  // it; the next call continues any remaining backlog, forever.
  const settledRows = await db
    .select({ weekKey: schema.affiliateContestSettlements.weekKey })
    .from(schema.affiliateContestSettlements)
    .where(
      and(
        gte(schema.affiliateContestSettlements.weekKey, startKey),
        lt(schema.affiliateContestSettlements.weekKey, thisWeekKey),
      ),
    );
  const settledSet = new Set(settledRows.map((r) => r.weekKey));
  let week = startKey;
  let processed = 0;
  while (week < thisWeekKey && processed < 53) {
    if (!settledSet.has(week)) {
      processed++;
      const r = await settleAffiliateContestWeek(db, week,
        contestPoolForPeriodEnd(affiliatePoolHistory, utcDayStartMs(week) + 7 * 86400000, affiliateContestTotalFrom(settings)));
      if (r.settled) settledWeeks.push(week);
    }
    week = shiftUtcWeekKey(week, 1);
  }
  return { settledWeeks, caughtUp: week >= thisWeekKey, processed };
}

/** Gated entry point — see the settle throttle (#73) above. */
async function settleDueAffiliateContests(
  db: DB,
): Promise<{ settledWeeks: string[]; caughtUp: boolean; processed: number }> {
  return runSettleGated(
    affiliateSettleGate,
    utcWeekKeyOf(new Date()),
    () => ({ settledWeeks: [], caughtUp: true, processed: 0 }),
    () => settleDueAffiliateContestsRun(db),
  );
}

/** Settle due weeks, but never let a settlement failure break a read. */
async function settleDueAffiliateContestsBestEffort(db: DB): Promise<void> {
  try {
    await settleDueAffiliateContests(db);
  } catch {
    // The next read retries; the page must still load.
  }
}

// ------------------------------------------- contest prize backfill
// CONTEST PRIZE BACKFILL (owner order 2026-11-30, ONE-TIME): past
// Daily / Affiliate Contest prizes must ALSO count in the Top 100.
// Prizes won before the forward fix (commit 978c086) were paid
// balance-only — the settle functions credited the balance but never
// touched totalEarnedCents — so they never appeared in the Top 100
// and never moved levels. This function adds those OLD prizes to
// each winner's lifetime total, once, and is a no-op afterwards.
//
// Source of truth: the prize ledger. Every prize ever paid is
// exactly one transactions row of kind "contest_prize" (inserted
// only by settleDailyContestDay) or "affiliate_contest_prize"
// (inserted only by settleAffiliateContestWeek), in the same batch
// as its balance credit — so a committed prize always has its row,
// and a failed settle has none. The dead leaderboard tables
// (contestAwards etc., removed 2026-11-22) never wrote these kinds
// and are deliberately NOT read. Weekly check-in needs nothing
// here: it already counted toward totalEarnedCents when each day
// was completed (syncWeeklyCheckin), so check-in rows are never
// summed and syncWeeklyCheckin is never called.
//
// Safety, in order:
//   - Balance is NEVER touched — the prizes were already paid in
//     full when they were won; only the missing lifetime total is
//     added.
//   - Cutoff: only prize rows created at or before the run's start
//     are summed. The run happens at server boot, before the
//     server listens and before the startup catch-up settle (10 s
//     timer) can pay a new prize — so a prize paid by the new
//     forward-fix code can never be counted twice.
//   - Crash-safe: each user's total update and its audit row
//     (contestPrizeBackfill) ride in ONE batch, so the two can
//     never drift apart; a re-run after an interrupted first run
//     skips users who already have an audit row.
//   - Marker last: the backfill_runs row is written only after
//     every user is done. A second boot sees it and returns
//     "already-ran" without touching anything.
//   - Levels move too: checkLevelUps runs for every affected user
//     after the totals (it re-reads the user and pays any title
//     reward the backfilled prize unlocked, ledger-guarded against
//     double-pay — exactly like the forward fix). A prize-triggered
//     level reward is an ordinary level_reward row dated today, so
//     it counts in TODAY's Daily Contest standings (level_reward
//     is in DAILY_CONTEST_EARNING_KINDS) — never back into the
//     settled day. It does NOT complete a check-in day
//     (level_reward is not in CHECKIN_EARNING_KINDS).
//   - Daily Contest standings are otherwise untouched: no new
//     transaction row is written by this function, and contest_prize
//     is not in DAILY_CONTEST_EARNING_KINDS, so no prize amount can
//     ever appear in a standing.
// Server-only: exported for the standalone server's boot hook, NOT
// an action in the Actions map — no client call can trigger it.
export async function backfillContestPrizeLifetime(db: DB): Promise<{
  status: "done" | "already-ran";
  users: number;
  totalCents: number;
  cutoffMs: number;
}> {
  const KEY = "contest_prize_lifetime_v1";
  const cutoff = new Date();
  const cutoffMs = cutoff.getTime();
  const existing = await db
    .select()
    .from(schema.backfillRuns)
    .where(eq(schema.backfillRuns.key, KEY))
    .limit(1);
  const marker = existing[0];
  if (marker) {
    return {
      status: "already-ran",
      users: marker.userCount,
      totalCents: marker.totalCents,
      cutoffMs: marker.ranAt.getTime(),
    };
  }
  const sums = await db
    .select({
      userId: schema.transactions.userId,
      prizeCents: sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
    })
    .from(schema.transactions)
    .where(
      and(
        inArray(schema.transactions.kind, [
          "contest_prize",
          "affiliate_contest_prize",
        ]),
        gt(schema.transactions.amountCents, 0),
        lte(schema.transactions.createdAt, cutoff),
      ),
    )
    .groupBy(schema.transactions.userId);
  const detail: { userId: number; prizeCents: number }[] = [];
  let totalCents = 0;
  for (const row of sums) {
    if (row.prizeCents <= 0) continue;
    // Already done in an interrupted earlier run — skip, never add twice.
    const done = await db
      .select()
      .from(schema.contestPrizeBackfill)
      .where(eq(schema.contestPrizeBackfill.userId, row.userId))
      .limit(1);
    const audit = done[0];
    if (audit) {
      detail.push({ userId: row.userId, prizeCents: audit.amountCents });
      totalCents += audit.amountCents;
      continue;
    }
    const users = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, row.userId))
      .limit(1);
    const user = users[0];
    if (!user) continue;
    await db.batch([
      db
        .update(schema.users)
        .set({
          totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${row.prizeCents}`,
        })
        .where(eq(schema.users.id, row.userId)),
      db.insert(schema.contestPrizeBackfill).values({
        userId: row.userId,
        amountCents: row.prizeCents,
        createdAt: cutoff,
      }),
    ]);
    detail.push({ userId: row.userId, prizeCents: row.prizeCents });
    totalCents += row.prizeCents;
  }
  for (const d of detail) {
    await checkLevelUps(db, d.userId);
  }
  await db
    .insert(schema.backfillRuns)
    .values({
      key: KEY,
      ranAt: cutoff,
      totalCents,
      userCount: detail.length,
      detailJson: JSON.stringify(detail),
    })
    .onConflictDoNothing();
  return { status: "done", users: detail.length, totalCents, cutoffMs };
}

// ------------------------------------------- referral withdrawal commission
// REFERRAL COMMISSION ON WITHDRAWALS (owner order 2026-11-28 — the
// ONLY affiliate commission now; the old 8%-of-earnings credit in
// applyRewardCredit is removed). When the admin approves a withdrawal:
//   - the invitee's FIRST approved withdrawal ever → the inviter gets
//     8% of the withdrawal amount (setting affiliate_earning_pct) —
//     CAPPED at $5.00 of withdrawal (owner order 2026-11-30): however
//     large the first withdrawal is ($10 / $20 / $50), the 8% is
//     calculated on $5.00 only, so it pays at most $0.40;
//   - EVERY later approved withdrawal → the inviter gets 5% of the
//     amount, for life (setting affiliate_spending_pct) — uncapped.
// "First" means the invitee has NO other approved withdrawal in the
// DB — so an OLD user who never withdrew yet still earns their
// inviter 8% on their first withdrawal after this patch, and an old
// user who already withdrew gets 5% onward. Rejected withdrawals pay
// nothing. The commission is a transactions row of kind
// "affiliate_earning" with refId = the invitee, so it shows in the
// inviter's History and in Invite Friends per referral, and it counts
// toward the inviter's level and weekly check-in like the old
// commission did. IDEMPOTENT + ATOMIC (#6): the marker row in
// affiliateWithdrawalCommissions (UNIQUE withdrawal_id) is inserted
// in the SAME batch as the credit — a crash rolls both back and the
// next approve/retry pays; a concurrent duplicate loses on the
// UNIQUE index and its whole batch rolls back. A withdrawal pays
// its inviter at most once, ever, and never zero times by accident.
async function creditReferralWithdrawalCommission(
  db: DB,
  w: typeof schema.withdrawals.$inferSelect,
): Promise<void> {
  const userRows = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, w.userId))
    .limit(1);
  const user = userRows[0];
  if (!user || user.referredById == null) return;
  const settings = await getSettings(db);
  const firstPct = settingInt(settings, "affiliate_earning_pct");
  const lifetimePct = settingInt(settings, "affiliate_spending_pct");
  // Fresh audit #40: "first" is deterministic — the earliest
  // APPROVED withdrawal by decided time, then id — never "no other
  // approved row exists right now". When the first two withdrawals
  // are approved concurrently, both flips land before either
  // commission runs; the old any-other check then called BOTH of
  // them "later" and paid 5% + 5% instead of 8% then 5%. Ordering
  // by (decided_at, id) gives exactly one first withdrawal however
  // the approvals/commissions interleave, and a delayed commission
  // for the true first still earns the first rate on retry.
  const approved = await db
    .select({ id: schema.withdrawals.id })
    .from(schema.withdrawals)
    .where(
      and(
        eq(schema.withdrawals.userId, w.userId),
        eq(schema.withdrawals.status, "approved"),
      ),
    )
    .orderBy(
      sql`coalesce(${schema.withdrawals.decidedAt}, ${schema.withdrawals.createdAt}) asc`,
      asc(schema.withdrawals.id),
    )
    .limit(1);
  const isFirst = approved.length === 0 || approved[0]?.id === w.id;
  const pct = isFirst ? firstPct : lifetimePct;
  if (pct <= 0) return;
  // First-withdrawal cap (owner order 2026-11-30): the 8% first
  // commission is calculated on at most $5.00 (500 cents), however
  // large the first withdrawal is — so it pays at most $0.40.
  // Later withdrawals pay 5% of the full amount, uncapped.
  const baseCents = isFirst ? Math.min(w.amountCents, 500) : w.amountCents;
  const commission = Math.round((baseCents * pct) / 100);
  if (commission <= 0) return;
  const referrers = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, user.referredById))
    .limit(1);
  const referrer = referrers[0];
  if (!referrer) return;
  // #48: a blocked/unverified inviter (incl. promoter) is not paid.
  // No marker row is written, so the commission is not consumed —
  // it can still pay if this runs again after unblock/verify.
  if (!canReceiveMoney(referrer)) return;
  // History note: when the first-withdrawal cap applies, show the
  // capped base ($5.00) next to the real withdrawal amount, so the
  // inviter can see why the commission is $0.40 on a $50 withdrawal.
  // Uncapped cases keep the exact old wording.
  const firstName = user.name.split(" ")[0] ?? "your referral";
  const capped = isFirst && w.amountCents > 500;
  const note = capped
    ? `Referral commission — ${pct}% of $5.00 on ${firstName}'s first withdrawal of $${(w.amountCents / 100).toFixed(2)}`
    : `Referral commission — ${pct}% of ${firstName}'s ${isFirst ? "first " : ""}withdrawal of $${(w.amountCents / 100).toFixed(2)}`;
  try {
    // Guarded credit FIRST (#48): the balance only moves while the
    // referrer is unblocked + verified, and the marker/History
    // inserts are chained on changes()=1, so a referrer blocked in
    // the race leaves no marker and no History row. A concurrent
    // duplicate still loses on the marker UNIQUE index and its
    // whole batch (credit included) rolls back.
    const nowMs = Date.now();
    const results = await db.batch([
      db
        .update(schema.users)
        .set({
          balanceCents: sql`${schema.users.balanceCents} + ${commission}`,
          totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${commission}`,
        })
        .where(
          and(
            eq(schema.users.id, referrer.id),
            eq(schema.users.blocked, 0),
            eq(schema.users.emailVerified, 1),
          ),
        )
        .returning({ id: schema.users.id }),
      db.insert(schema.affiliateWithdrawalCommissions).select(
        db
          .select({
            id: sql<number>`NULL`.as("id"),
            withdrawalId: sql<number>`${w.id}`.as("withdrawal_id"),
            referrerId: sql<number>`${referrer.id}`.as("referrer_id"),
            inviteeId: sql<number>`${user.id}`.as("invitee_id"),
            pct: sql<number>`${pct}`.as("pct"),
            commissionCents: sql<number>`${commission}`.as("commission_cents"),
            createdAt: sql<Date>`${nowMs}`.as("created_at"),
          })
          .from(schema.users)
          .where(and(eq(schema.users.id, referrer.id), sql`changes() = 1`)),
      ),
      db.insert(schema.transactions).select(
        db
          .select({
            id: sql<number>`NULL`.as("id"),
            userId: sql<number>`${referrer.id}`.as("user_id"),
            kind: sql<"affiliate_earning">`'affiliate_earning'`.as("kind"),
            amountCents: sql<number>`${commission}`.as("amount_cents"),
            note: sql<string>`${note}`.as("note"),
            refId: sql<number | null>`${user.id}`.as("ref_id"),
            createdAt: sql<Date>`${nowMs}`.as("created_at"),
          })
          .from(schema.users)
          .where(and(eq(schema.users.id, referrer.id), sql`changes() = 1`)),
      ),
    ]);
    if (!(results[0] as { id: number }[] | undefined)?.[0]) return;
  } catch (err) {
    // Already paid (marker UNIQUE) = idempotent no-op. Anything
    // else left no marker behind, so surface it for a retry.
    const existing = await db
      .select({ id: schema.affiliateWithdrawalCommissions.id })
      .from(schema.affiliateWithdrawalCommissions)
      .where(eq(schema.affiliateWithdrawalCommissions.withdrawalId, w.id))
      .limit(1);
    if (existing.length > 0) return;
    throw err;
  }
  await checkLevelUps(db, referrer.id);
  await syncWeeklyCheckin(db, referrer.id);
}

const SURVEY_NETWORK_HINTS = ["survey", "cpx", "bitlabs", "theorem", "cherries", "prime opinion", "prime"];

function isSurveyNetwork(network: string): boolean {
  const n = network.toLowerCase();
  return SURVEY_NETWORK_HINTS.some((h) => n.includes(h));
}

/**
 * Live-wall check — the source of truth is the admin's Content card:
 * a completion only shows in the public / personal feeds when a card
 * for that network exists AND is Active. A wall whose approval never
 * came (no card, or its card switched off) has its old completions
 * hidden everywhere the feed is used — no rows are deleted, and the
 * wall reappears automatically if the admin adds / reactivates its
 * card. Uses the same fuzzy provider/title match as wallFor, so
 * "TheoremReach" matches a card titled/provider "TheoremReach".
 */
function isLiveNetwork(
  network: string,
  walls: {
    provider: string;
    title: string;
    imageUrl: string | null;
    active: number;
  }[],
): boolean {
  return wallFor(
    network,
    walls.filter((w) => w.active === 1),
  ) != null;
}

// ------------------------------------------------------------- zod shapes

const userShape = z.object({
  id: z.number(),
  userCode: z.string(),
  offerToken: z.string(),
  name: z.string(),
  nameChangesLeft: z.number(),
  email: z.string(),
  pictureUrl: z.string().nullable(),
  loginMethod: z.string(),
  // Letter avatar (owner order 2026-12-01): email-signup users with no
  // photo get a coloured circle with the first letter of their email.
  // Google users get null here — their avatar is untouched. Only the
  // letter + colour index leaves the server; the raw email is never
  // sent in a feed payload.
  letterAvatar: z.object({ letter: z.string(), colorIndex: z.number() }).nullable(),
  // Country name + flag are shown on the user's own Profile (owner
  // order 2026-11-30, display only — the user cannot change them).
  // No `ip` and no `countryCode` in the user-facing shape: IP and the
  // country code stay admin-only (adminListUsers extends this shape
  // with them for the owner). The country still drives methods,
  // content and rules server-side from the user row.
  countryName: z.string().nullable(),
  flagEmoji: z.string().nullable(),
  balanceCents: z.number(),
  totalEarnedCents: z.number(),
  level: z.number(),
  title: z.string().nullable(),
  theme: z.string(),
  // App language ("en" unless the user picked their country's main
  // language from Profile) + the dropdown options for this user.
  // Each option is { code, flag }: English → US flag, the second
  // language → the user's stored country flag (same value as the
  // Profile Country row). See server/src/languages.ts.
  language: z.string(),
  languageOptions: z.array(
    z.object({ code: z.string(), flag: z.string() }),
  ),
  // Display currency ("USD" unless the user picked their account
  // country's currency) + the dropdown options for this user. Each
  // option is { code, name, flag }: USD → US flag, the country's
  // currency → that country's flag. See server/src/currencies.ts.
  currency: z.string(),
  currencyOptions: z.array(
    z.object({ code: z.string(), name: z.string(), flag: z.string() }),
  ),
  referralCode: z.string(),
  blocked: z.boolean(),
  // Welcome bonus popup (owner order 2026-12-02, corrected
  // 2026-12-02: $0.50 default + separate Admin section with an ON/OFF
  // toggle): true while this NEW user's one-time bonus is still
  // waiting to be claimed — the dashboard shows the centre popup
  // until they click Continue. False for old users (never had one),
  // after the claim, and while the Admin toggle is OFF (the server
  // hides the flag then, so no popup renders at all).
  // welcomeBonusAmountCents is the Admin-configured amount in force
  // (default $0.50) — the popup text and the credit both use it.
  welcomeBonusPending: z.boolean(),
  welcomeBonusAmountCents: z.number(),
  faceVerified: z.boolean(),
  faceVerificationStatus: z.enum(["none", "required", "pending"]),
  createdAt: z.string(),
});

const contentShape = z.object({
  id: z.number(),
  kind: z.enum(["offerwall", "survey", "game"]),
  // Where this wall's card shows (owner order 2026-11-30): picked
  // per wall in Admin → Content.
  showIn: z.enum(["offerwalls", "partners", "both", "games"]),
  title: z.string(),
  provider: z.string(),
  description: z.string(),
  rewardCents: z.number().nullable(),
  url: z.string(),
  imageUrl: z.string().nullable(),
  badge: z.string().nullable(),
  platform: z.string(),
  milestones: z.array(
    z.object({ event: z.string(), amountCents: z.number() }),
  ),
  countries: z.string(),
  featured: z.boolean(),
  active: z.boolean(),
  sortOrder: z.number(),
  createdAt: z.string(),
});

// Admin-only extension: the partner feed URL is never exposed to
// user-facing payloads (it can carry a partner API key).
const adminContentShape = contentShape.extend({
  feedUrl: z.string().nullable(),
  // Generic feed controls (see schema.ts). The feed secret itself is
  // NEVER sent to the client — only whether one is stored.
  feedAuthKind: z.enum(["none", "bearer"]),
  feedCategory: z.string(),
  feedCategoryMode: z.enum(["include", "exclude"]),
  feedSecretSet: z.boolean(),
});

/** Parses the stored game-milestones JSON; anything malformed = none. */
function parseMilestones(
  json: string | null | undefined,
): { event: string; amountCents: number }[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    const out: { event: string; amountCents: number }[] = [];
    for (const m of value) {
      if (m === null || typeof m !== "object" || Array.isArray(m)) continue;
      const rec = m as Record<string, unknown>;
      const event = typeof rec.event === "string" ? rec.event : "";
      const amountCents =
        typeof rec.amountCents === "number" && Number.isFinite(rec.amountCents)
          ? Math.max(0, Math.round(rec.amountCents))
          : null;
      if (event && amountCents !== null) out.push({ event, amountCents });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * One partner = one card (owner order 2026-11-21: TheoremReach showed
 * TWICE in Offers because two rows existed for it). Partners are keyed
 * by their provider name, falling back to the title when no provider
 * is set.
 */
function partnerKeyOf(provider: string, title: string): string {
  return (
    (provider || "").trim().toLowerCase() ||
    (title || "").trim().toLowerCase()
  );
}

/**
 * Emergency offerwall switch (owner order 2026-12-17): switching a
 * wall OFF in Admin → Offerwalls / Surveys / Games hides its card
 * (active = 0, listContent already filters it) AND stops its money —
 * every credit callback for that partner is held for Admin instead
 * of crediting, so a wall that starts misbehaving cannot keep
 * paying out while it is off. Chargebacks/reversals still process
 * (they only take back money already credited). A partner with no
 * content row at all is NOT treated as off, so a callback-only
 * setup keeps working exactly as before; a partner with several
 * rows is off only when every matching row is off.
 */
async function offerwallSwitchedOff(
  db: DB,
  matchKeys: string[],
): Promise<boolean> {
  const rows = await db
    .select({
      provider: schema.contentItems.provider,
      title: schema.contentItems.title,
      active: schema.contentItems.active,
    })
    .from(schema.contentItems);
  // Fresh audit #51: matching is EXACT, never substring. The old
  // k.includes(m) || m.includes(k) meant a card with an empty
  // provider/title matched EVERY partner (m.includes("") is true)
  // and a one-letter provider ("G") matched GemiAd — switching one
  // wall off could hold an unrelated wall's money, and a short or
  // partial name could defeat the switch for its own wall. A row
  // now matches only when its provider OR title, normalised, is
  // exactly the partner key, or contains the key as whole word(s):
  // "GemiAd", "gemi-ad", "GemiAd Offerwall" and "Theorem Reach"
  // (for theoremreach) match; "", "G", "Gemi" and "NotGemiAd" do not.
  const alnum = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
  const words = (v: string) =>
    v.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const fieldMatches = (field: string, key: string): boolean => {
    const keyAlnum = alnum(key);
    if (!keyAlnum || !field.trim()) return false;
    if (alnum(field) === keyAlnum) return true;
    const keyWords = words(key);
    const fieldWords = words(field);
    if (keyWords.length === 0 || keyWords.length > fieldWords.length)
      return false;
    for (let i = 0; i + keyWords.length <= fieldWords.length; i++)
      if (keyWords.every((w, j) => fieldWords[i + j] === w)) return true;
    return false;
  };
  const keys = matchKeys.map((k) => k.trim()).filter(Boolean);
  const matching = rows.filter((r) =>
    keys.some(
      (m) => fieldMatches(r.provider, m) || fieldMatches(r.title, m),
    ),
  );
  return matching.length > 0 && matching.every((r) => r.active !== 1);
}

/** Where a wall's card shows when no explicit choice is stored: from its kind. */
function defaultShowIn(
  kind: string,
): "offerwalls" | "partners" | "both" | "games" {
  return kind === "offerwall"
    ? "offerwalls"
    : kind === "survey"
      ? "partners"
      : "games";
}

/**
 * Strips credential query params (api_key, secret, …) from a partner
 * URL before it goes into a PUBLIC payload. TheoremReach's wall URL
 * the admin saved carries ?api_key=… — that key must never reach a
 * signed-out visitor (audit #11, 2026-12-16). The stored row keeps
 * the full URL: the server-side survey feed reads the key from the
 * row and Admin sees/edits the real URL (adminContent). A signed-in
 * user never receives the raw stored URL either (fresh audit #53):
 * listContent hands out a short-lived signed /partner-open link and
 * the server redirects to the personalised wall URL only when that
 * link is opened, so no credential sits in any API payload. (Old
 * note: the personalised wall link was built from the raw row in
 * listContent — so surveys and the wall keep working exactly as
 * before; only the unauthenticated copy loses the credential.
 */
function stripCredentialParams(url: string): string {
  if (!url) return url;
  // URL userinfo (https://user:pass@host) is a credential too.
  url = url.replace(/^(https?:\/\/)[^/@\s]+@/i, "$1");
  if (!url.includes("?")) return url;
  const hashAt = url.indexOf("#");
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const main = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const qAt = main.indexOf("?");
  if (qAt < 0) return url;
  const sensitive = new Set([
    "api_key",
    "apikey",
    "secret",
    "secret_key",
    "access_token",
    "auth_token",
    "private_key",
    "password",
    "passwd",
    "auth",
    "token",
    "signature",
    "secure_hash",
    "key",
  ]);
  const kept = main
    .slice(qAt + 1)
    .split("&")
    .filter((part) => {
      if (!part) return false;
      let key = part.split("=")[0] ?? "";
      try {
        key = decodeURIComponent(key);
      } catch {
        /* keep raw key */
      }
      return !sensitive.has(key.trim().toLowerCase().replace(/-/g, "_"));
    });
  return (
    main.slice(0, qAt) + (kept.length ? `?${kept.join("&")}` : "") + hash
  );
}

function publicContent(row: typeof schema.contentItems.$inferSelect) {
  return {
    id: row.id,
    kind: row.kind,
    showIn: row.showIn ?? defaultShowIn(row.kind),
    title: row.title,
    provider: row.provider,
    description: row.description,
    rewardCents: row.rewardCents ?? null,
    url: stripCredentialParams(row.url),
    imageUrl: row.imageUrl ?? null,
    badge: row.badge ?? null,
    platform: row.platform ?? "android",
    milestones: parseMilestones(row.milestonesJson),
    countries: row.countries,
    featured: row.featured === 1,
    active: row.active === 1,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
  };
}

function adminContent(row: typeof schema.contentItems.$inferSelect) {
  return {
    ...publicContent(row),
    // Admin edits the REAL stored URL (with its api_key) — saving
    // the stripped public copy would silently delete the key.
    url: row.url,
    feedUrl: row.feedUrl ?? null,
    feedAuthKind: row.feedAuthKind === "bearer" ? ("bearer" as const) : ("none" as const),
    feedCategory: row.feedCategory ?? "",
    feedCategoryMode:
      row.feedCategoryMode === "exclude" ? ("exclude" as const) : ("include" as const),
    feedSecretSet: row.feedSecret !== "",
  };
}

/**
 * Personalises a partner URL for one signed-in user: `{user_id}` becomes
 * the user's OWN Offer Token (the OT-… ID on their Profile — this is the
 * ID partners send back in their postback/callback, so it is how a
 * completed offer finds its user) and `{transaction_id}` becomes a
 * fresh unique ID for this view/click. Feed URLs may also use `{ip}`
 * (the user's sign-in IP) and `{country}` (their locked country code)
 * so the partner matches its items to that user. URLs without
 * placeholders are returned unchanged.
 */
function personalizeContentUrl(url: string, user: UserRow): string {
  if (!url) return url;
  let out = url;
  if (out.includes("{user_id}")) {
    out = out
      .split("{user_id}")
      .join(encodeURIComponent(user.offerToken ?? user.userCode));
  }
  if (out.includes("{transaction_id}")) {
    out = out.split("{transaction_id}").join(newToken("txn"));
  }
  if (out.includes("{ip}")) {
    out = out.split("{ip}").join(encodeURIComponent(user.ip ?? ""));
  }
  if (out.includes("{country}")) {
    out = out
      .split("{country}")
      .join(encodeURIComponent(user.countryCode ?? ""));
  }
  return out;
}

// ------------------------------------------------------- partner open
//
// Fresh audit #53: a signed-in user's card link used to BE the raw
// stored partner URL, credentials and all (TheoremReach api_key,
// any secret an admin saved in the URL) - harvestable from one API
// response for every wall at once. Now listContent mints a
// short-lived signed link to our own /partner-open route; opening
// it re-checks the user + item server-side and 302-redirects to
// the personalised wall URL (with the partner link-signing hash
// when configured). The credential therefore only ever travels in
// the redirect the user's own browser follows to that partner -
// never in an API payload.
const PARTNER_OPEN_TTL_MS = 2 * 60 * 60 * 1000;

async function partnerOpenSecret(db: DB): Promise<string> {
  // Generated once into settings (insert-or-ignore, then read the
  // winner) so links survive restarts and redeploys.
  await db
    .insert(schema.settings)
    .values({ key: "partner_open_secret", value: newToken("pos") })
    .onConflictDoNothing();
  const rows = await db
    .select()
    .from(schema.settings)
    .where(eq(schema.settings.key, "partner_open_secret"))
    .limit(1);
  return rows[0]?.value ?? "";
}

async function mintPartnerOpenUrl(
  db: DB,
  itemId: number,
  userId: number,
): Promise<string> {
  const secret = await partnerOpenSecret(db);
  const payload = `${itemId}.${userId}.${Date.now() + PARTNER_OPEN_TTL_MS}`;
  const sig = await partnerHmacHexRaw(secret, payload, "SHA-256");
  return `/partner-open?t=${payload}.${sig}`;
}

/**
 * Resolves a /partner-open token to the real personalised partner
 * URL, or null when the token is forged/expired, the user is gone,
 * blocked or unverified, or the item is inactive/hidden for the
 * user's country. Exported for the standalone server's route.
 */
export async function resolvePartnerOpenUrl(
  db: DB,
  token: string,
): Promise<string | null> {
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [itemIdRaw, userIdRaw, expRaw, sig] = parts as [
    string,
    string,
    string,
    string,
  ];
  const itemId = Number(itemIdRaw);
  const userId = Number(userIdRaw);
  const exp = Number(expRaw);
  if (
    !Number.isInteger(itemId) ||
    !Number.isInteger(userId) ||
    !Number.isFinite(exp) ||
    exp < Date.now() ||
    !/^[0-9a-f]{64}$/.test(sig)
  )
    return null;
  const secret = await partnerOpenSecret(db);
  if (!secret) return null;
  const expected = await partnerHmacHexRaw(
    secret,
    `${itemIdRaw}.${userIdRaw}.${expRaw}`,
    "SHA-256",
  );
  let diff = expected.length ^ sig.length;
  for (let i = 0; i < Math.min(expected.length, sig.length); i++)
    diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff !== 0) return null;
  const users = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  const user = users[0];
  if (!user || user.blocked === 1 || user.emailVerified === 0) return null;
  const items = await db
    .select()
    .from(schema.contentItems)
    .where(eq(schema.contentItems.id, itemId))
    .limit(1);
  const item = items[0];
  if (!item || item.active !== 1 || !item.url) return null;
  if (!visibleInCountry(item.countries, user.countryCode)) return null;
  if (!/^https?:\/\//i.test(item.url)) return null;
  let url = personalizeContentUrl(item.url, user);
  const signingRows = await db
    .select()
    .from(schema.partnerCallbacks)
    .where(eq(schema.partnerCallbacks.active, 1));
  const signing = signingRows.find(
    (cb) =>
      cb.linkHashSalt &&
      partnerKeyOf(cb.name, cb.key) ===
        partnerKeyOf(item.provider, item.title),
  );
  if (signing?.linkHashSalt) {
    const hash = await partnerHmacHexRaw(
      signing.linkHashSalt,
      user.offerToken ?? user.userCode,
      "SHA-256",
    );
    const sep = url.includes("?") ? "&" : "?";
    url = `${url}${sep}${signing.linkHashParam || "hash"}=${hash}`;
  }
  return url;
}

// ------------------------------------------------------------ partner feeds
//
// The Surveys and Games tabs show INDIVIDUAL items — never partner
// cards and never a partner's website (owner order 2026-11-21,
// TimeBucks model). For every partner the admin has added, an adapter
// below asks that partner for the items matched to THIS user (the
// partner does the IP/profile matching for the identity we send —
// the user's Offer Token, sign-in IP and locked country, the same
// identity its callbacks credit). Each item keeps its own entry
// link, so tapping a card opens that one survey/game directly, and
// completion money arrives through the same partner-agnostic
// postback/callback crediting as every other partner.
//
// Adapters, in order: a dedicated one where TapOne speaks the
// partner's own API (TheoremReach — signed Surveys API; CPX), and
// ONE generic JSON-feed adapter for every other partner, present or
// future: when the admin saves an "Items feed URL" on the partner's
// row, its individual surveys/games list automatically — no new code
// per partner (owner order 2026-11-21: fix the feed once, for all
// partners). A partner with neither simply contributes no items —
// nothing is invented.

const surveyFeedItemShape = z.object({
  key: z.string(),
  // The partner's own offer id (the `id` in the partner's feed
  // response) — the Games-tab popup uses it to match this game's
  // credited postbacks for the Done ticks. Null when the feed
  // carries no stable offer id (then no ticks can ever match).
  offerId: z.string().nullable(),
  // Per-goal payout steps, when the feed item itself carries them
  // (GemiAd `events`, or any partner's `goals` array): one entry
  // per payable step, with the dollars the user earns for it (the
  // configured user share, applied once). Empty/missing = a
  // single-step offer — the popup shows the total only.
  goals: z
    .array(
      z.object({
        goalId: z.string(),
        event: z.string(),
        amountCents: z.number(),
        optional: z.boolean(),
      }),
    )
    .optional(),
  provider: z.string(),
  providerImageUrl: z.string().nullable(),
  imageUrl: z.string().nullable(),
  title: z.string().nullable(),
  // What the USER earns for this survey: the partner payout with the
  // site's revenue share applied — the same share the reward callback
  // will credit on completion (user_share_pct, the configured user share).
  payoutCents: z.number(),
  minutes: z.number().nullable(),
  url: z.string(),
});
type SurveyFeedItem = z.infer<typeof surveyFeedItemShape>;

function feedRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function feedList(json: unknown): unknown[] | null {
  if (Array.isArray(json)) return json;
  const rec = feedRecord(json);
  if (!rec) return null;
  for (const k of ["offers", "surveys", "data", "results", "items"]) {
    const v = rec[k];
    if (Array.isArray(v)) return v;
  }
  return null;
}

function feedNum(
  rec: Record<string, unknown>,
  names: string[],
): number | null {
  for (const n of names) {
    const v = rec[n];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string") {
      const p = Number.parseFloat(v.replace(/[^0-9.\-]/g, ""));
      if (Number.isFinite(p)) return p;
    }
  }
  return null;
}

function feedStr(
  rec: Record<string, unknown>,
  names: string[],
): string | null {
  for (const n of names) {
    const v = rec[n];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

/**
 * Per-goal payout steps carried by a feed item itself (GemiAd
 * `events`, or any partner's `goals` array). Each step: an id, what
 * the user has to do, and the dollars it pays (gross) — the
 * configured user share is applied ONCE here, the same one-step
 * formula as the card, so a step that rounds to $0.00 is dropped,
 * never shown as a $0.00 row. Steps with no payout (a non-payable
 * intermediate step) are dropped too — the popup never invents a
 * $0.00 step. Returns [] when the item carries no steps. The step
 * payout is read as USD, the same assumption the generic card
 * mapper makes for the item's own payout.
 */
function mapFeedGoals(
  raw: unknown,
  sharePct: number,
): { goalId: string; event: string; amountCents: number; optional: boolean }[] {
  const rec = feedRecord(raw);
  if (!rec) return [];
  const list = rec["events"] ?? rec["goals"];
  if (!Array.isArray(list)) return [];
  const goals: {
    goalId: string;
    event: string;
    amountCents: number;
    optional: boolean;
  }[] = [];
  for (const entry of list) {
    const g = feedRecord(entry);
    if (!g) continue;
    const payoutUsd = feedNum(g, [
      "payout",
      "reward",
      "amount",
      "payout_usd",
      "usd",
    ]);
    if (payoutUsd == null || payoutUsd <= 0) continue;
    const amountCents = Math.round(payoutUsd * sharePct);
    if (amountCents <= 0) continue;
    // A goal with no id can never tick (the popup only ticks a goal
    // whose id matches a credited postback), so drop it instead of
    // showing a row that can never complete (audit fix 2026-12-07, M3).
    const goalId =
      feedStr(g, ["eventId", "event_id", "goalId", "goal_id", "id"]) ?? "";
    if (!goalId.trim()) continue;
    goals.push({
      goalId,
      event:
        feedStr(g, ["action", "description", "name", "title", "event"]) ??
        "Complete this step",
      amountCents,
      optional: g["optional"] === true,
    });
  }
  return goals;
}

/**
 * Maps one raw partner-API survey onto the feed shape. Field names
 * differ per network, so every known alias is tried; a survey without
 * a usable entry link or a positive payout is dropped, never guessed.
 */
function mapFeedSurvey(
  raw: unknown,
  index: number,
  partner: { name: string; imageUrl: string | null },
  sharePct: number,
): SurveyFeedItem | null {
  const rec = feedRecord(raw);
  if (!rec) return null;
  const url = feedStr(rec, [
    // TheoremReach's Surveys API names the per-survey link
    // "entry_link" — it must win over any generic field.
    "entry_link",
    "clickUrl",
    "click_url",
    "start_url",
    "link",
    "url",
    "offer_url",
    "entry_url",
    "survey_url",
    "href",
  ]);
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const centsDirect = feedNum(rec, [
    "payout_cents",
    "reward_cents",
    "amount_cents",
    "cents",
  ]);
  const dollars = feedNum(rec, [
    "payout",
    "reward",
    "amount",
    "cpi",
    "price",
    "payout_usd",
    "usd",
  ]);
  const grossCents =
    centsDirect != null
      ? Math.round(centsDirect)
      : dollars != null
        ? Math.round(dollars * 100)
        : null;
  if (grossCents == null || grossCents <= 0) return null;
  const mins = feedNum(rec, [
    "loi",
    "length",
    "minutes",
    "duration",
    "estimated_loi",
    "time_required",
  ]);
  const offerId =
    feedStr(rec, ["campaign_id", "offer_id", "survey_id", "id"]) ??
    String(index);
  // The partner's own stable id (null when the feed carries none —
  // the list index is NOT stable across calls, so it must never be
  // used to match postbacks for ticks).
  const stableOfferId = feedStr(rec, [
    "campaign_id",
    "offer_id",
    "survey_id",
    "id",
  ]);
  return {
    key: `${partner.name}:${offerId}:${index}`,
    offerId: stableOfferId,
    provider: partner.name,
    providerImageUrl: partner.imageUrl,
    imageUrl: feedStr(rec, [
      "image",
      "image_url",
      "thumbnail_url",
      "thumbnail",
      "icon",
    ]),
    title: feedStr(rec, ["name", "title"]),
    payoutCents: Math.max(1, Math.round((grossCents * sharePct) / 100)),
    minutes: mins != null && mins > 0 && mins <= 600 ? Math.round(mins) : null,
    url,
    goals: mapFeedGoals(rec, sharePct),
  };
}

// Feed amplification brake (fresh audit #31, owner order
// 2026-12-17): GemiAd/PubScale offers were already cached, but
// TheoremReach/CPX/generic feeds were fetched from the partner on
// EVERY Surveys/Games tab open and every sign-in carousel load —
// one user (or one script with many accounts) hammering refresh
// turned into the same number of partner API calls, and a slow
// partner could pile up unbounded concurrent outbound fetches.
// Now identical feed requests share one answer for 45s (failures
// 15s, so a dead partner is not hammered either), identical
// in-flight requests join the same fetch, and at most 8 partner
// fetches run at once with a bounded waiting queue — beyond that
// the feed answers empty instead of piling up. The cache key is a
// hash of URL + headers, so tokens/keys in feed URLs are never
// retained as map keys. 45s is well inside the partners' own
// refresh cadence (GemiAd/PubScale lists are cached 5 minutes).
const FEED_CACHE_TTL_MS = 45 * 1000;
const FEED_CACHE_FAILURE_TTL_MS = 15 * 1000;
const FEED_CACHE_MAX_ENTRIES = 2000;
const feedJsonCache = new Map<
  string,
  { at: number; ttlMs: number; value: unknown | null }
>();
const feedJsonInFlight = new Map<string, Promise<unknown | null>>();
const FEED_FETCH_MAX_CONCURRENT = 8;
const FEED_FETCH_MAX_WAITING = 64;
let feedFetchActive = 0;
const feedFetchWaiters: Array<() => void> = [];

function acquireFeedSlot(): Promise<boolean> {
  if (feedFetchActive < FEED_FETCH_MAX_CONCURRENT) {
    feedFetchActive += 1;
    return Promise.resolve(true);
  }
  if (feedFetchWaiters.length >= FEED_FETCH_MAX_WAITING)
    return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const waiter = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      const at = feedFetchWaiters.indexOf(waiter);
      if (at >= 0) feedFetchWaiters.splice(at, 1);
      resolve(false);
    }, 10_000);
    feedFetchWaiters.push(waiter);
  });
}
function releaseFeedSlot(): void {
  const next = feedFetchWaiters.shift();
  if (next) next();
  else feedFetchActive = Math.max(0, feedFetchActive - 1);
}

async function fetchFeedJson(
  url: string,
  extraHeaders?: Record<string, string>,
  opts?: { allowHttpHosts?: string[]; maxBytes?: number },
): Promise<unknown | null> {
  const cacheKey = createHash("sha256")
    .update(url)
    .update("\0")
    .update(JSON.stringify(extraHeaders ?? {}))
    .update("\0")
    .update(JSON.stringify(opts ?? {}))
    .digest("hex");
  const cached = feedJsonCache.get(cacheKey);
  if (cached && Date.now() - cached.at < cached.ttlMs) {
    feedJsonCache.delete(cacheKey);
    feedJsonCache.set(cacheKey, cached);
    return cached.value;
  }
  const inFlight = feedJsonInFlight.get(cacheKey);
  if (inFlight) return inFlight;
  const run = (async (): Promise<unknown | null> => {
    const value = await fetchFeedJsonUncached(url, extraHeaders, opts);
    feedJsonCache.delete(cacheKey);
    feedJsonCache.set(cacheKey, {
      at: Date.now(),
      ttlMs: value === null ? FEED_CACHE_FAILURE_TTL_MS : FEED_CACHE_TTL_MS,
      value,
    });
    while (feedJsonCache.size > FEED_CACHE_MAX_ENTRIES) {
      const oldest = feedJsonCache.keys().next().value;
      if (oldest === undefined) break;
      feedJsonCache.delete(oldest);
    }
    return value;
  })();
  feedJsonInFlight.set(cacheKey, run);
  try {
    return await run;
  } finally {
    if (feedJsonInFlight.get(cacheKey) === run)
      feedJsonInFlight.delete(cacheKey);
  }
}

async function fetchFeedJsonUncached(
  url: string,
  extraHeaders?: Record<string, string>,
  opts?: { allowHttpHosts?: string[]; maxBytes?: number },
): Promise<unknown | null> {
  // Log failures minimally so a dead feed is diagnosable in the
  // server logs instead of silently returning []. Log ONLY the
  // host, the HTTP status and the API's own error text — never the
  // URL (it can carry user tokens) and never any header/key.
  // Audit #30: safeFetch refuses non-https / private-address feed
  // URLs (Admin-saved URLs are fetched server-side, so an internal
  // address there would be SSRF), caps the body size, follows
  // redirects only to re-validated public hosts, and enforces one
  // 8s deadline over DNS + hops + body.
  let host = "feed";
  try {
    host = new URL(url).host;
  } catch {
    // keep the fallback
  }
  if (!(await acquireFeedSlot())) {
    console.warn(`[feed] ${host} skipped: too many partner fetches queued`);
    return null;
  }
  try {
    const res = await safeFetch(
      url,
      { headers: { accept: "application/json", ...(extraHeaders ?? {}) } },
      {
        timeoutMs: 8000,
        maxBytes: opts?.maxBytes ?? 5 * 1024 * 1024,
        allowHttpHosts: opts?.allowHttpHosts,
      },
    );
    if (!res.ok) {
      console.warn(
        `[feed] ${host} HTTP ${res.status}${res.text ? `: ${res.text.slice(0, 200)}` : ""}`,
      );
      return null;
    }
    return res.json();
  } catch (err) {
    console.warn(
      `[feed] ${host} request failed: ${err instanceof Error ? err.message : "unknown error"}`,
    );
    return null;
  } finally {
    releaseFeedSlot();
  }
}

type ContentRow = typeof schema.contentItems.$inferSelect;

/** Shared context every partner feed adapter receives. */
type PartnerFeedCtx = {
  sharePct: number;
  // TheoremReach app Secret Key (Admin → Settings). Required to sign
  // Surveys API requests and the per-survey entry links.
  theoremReachSecret: string;
  // GemiAd Offers API credentials for the games feed below.
  // gemiadApiKey is the Secret Key already saved in Admin →
  // Settings (gemiad_secret_key, server-only) — tried first as the
  // Offers API apiKey; gemiadPlacementId is the placement id read
  // from the GemiAd wall URL in Admin → Content
  // (gemiwall.com/<placementId>/{user_id}). Both are optional:
  // only the game paths use them.
  // device is the Games tab toggle ("android" | "iphone") and
  // userAgent is the visitor's browser user agent.
  gemiadApiKey?: string;
  gemiadPlacementId?: string;
  // PubScale Offers API credentials for the games feed below.
  // pubscalePubKey is the Offers API Pub-Key saved in Admin →
  // Settings (pubscale_pub_key, server-only) — a DIFFERENT key
  // from the S2S callback secret (pubscale_secret_key). pubscaleAppId
  // is the App ID read from the PubScale wall URL in Admin →
  // Content (wow.pubscale.com?app_id=…). Both are optional: only
  // the PubScale game path uses them.
  pubscalePubKey?: string;
  pubscaleAppId?: string;
  device: "android" | "iphone";
  userAgent: string;
};

/**
 * Category filter for generic feeds (Admin → Content → Category on
 * a survey/game row). Raw items carry their category either as a
 * `category` string or a `categories` array (some partners use the
 * array). Empty category = no filtering. "include" keeps only that
 * category; "exclude" drops it. An item with no category info at
 * all is dropped by "include" and kept by "exclude".
 */
function feedCategoryMatches(
  raw: unknown,
  category: string,
  mode: string,
): boolean {
  const wanted = category.trim().toLowerCase();
  if (!wanted) return true;
  const rec = feedRecord(raw);
  const cats: string[] = [];
  if (rec) {
    const single = rec["category"];
    if (typeof single === "string" && single.trim())
      cats.push(single.trim().toLowerCase());
    const many = rec["categories"];
    if (Array.isArray(many))
      for (const c of many)
        if (typeof c === "string" && c.trim())
          cats.push(c.trim().toLowerCase());
  }
  const hit = cats.includes(wanted);
  return mode === "exclude" ? !hit : hit;
}

// ------------------------------------------------------------ GemiAd games
//
// GemiAd Offers API (GemiAd publisher dashboard → Documentation,
// "API Offers").
//
//   GET https://api.gemiwall.com/api/offers/static
//       ?placementId=<placement id>&apiKey=<Secret Key>
//   (Fresh audit #57: GemiAd documents http, but the same endpoint
//   answers over https — verified 2026-12-17 — so the Secret Key
//   never travels in cleartext.)
//   → { success, offers[] }
//
// Each offer: name, description, category (app / web / survey /
// click / game), icon / banner, trackingType (CPI / CPE / CPA /
// CPC / CPL), a top-level `payout` (total, USD), an `events` array
// of goals (eventId, localized `action` text, per-event `payout`
// in USD — absent for non-payable intermediate steps — and a
// `multiEvent` flag), a `country` array (ISO codes), a `device`
// array (android / ios / desktop), and a click `url` with a
// [USER_ID] placeholder (+ optional sub1 / sub2).
//
// There are NO server-side country / device / category filters —
// TapOne filters per user from each offer's own country[] and
// device[] arrays, so each user sees the games matched to THEIR
// country and device. Rate limit: max 5 requests/minute per
// placement (429 over) — the static list is the SAME for every
// user, so it is fetched ONCE and cached 5 minutes (a failed fetch
// is cached 60 s, so a dead API never turns every Games-tab open
// into a fresh call). NEVER called per user request.
//
// Auth: the apiKey is the GemiAd Secret Key already saved in Admin
// → Settings (gemiad_secret_key) — the same key that signs the
// postback. It is tried first; a 401 means GemiAd issued a
// DIFFERENT key for the Offers API, in which case the feed lists
// nothing and the server log carries the 401 — the owner then
// checks the key in the GemiAd dashboard (a separate Admin field
// would be a follow-up, never an invented key). No key is ever
// invented here.
//
// Crediting stays exactly as before: completions come back through
// the existing GemiAd postback (PR #40) — this adapter only LISTS.

type GemiadOffersCacheEntry = {
  at: number;
  // How long this entry may be served for, in ms: 5 min for a good
  // fetch, 60 s for a failed one.
  ttlMs: number;
  offers: Record<string, unknown>[];
};

let gemiadOffersCache: GemiadOffersCacheEntry | null = null;
let gemiadOffersInFlight: Promise<GemiadOffersCacheEntry | null> | null =
  null;

async function fetchGemiadOffers(
  apiKey: string,
  placementId: string,
): Promise<GemiadOffersCacheEntry | null> {
  const now = Date.now();
  if (
    gemiadOffersCache &&
    now - gemiadOffersCache.at < gemiadOffersCache.ttlMs
  )
    return gemiadOffersCache;
  if (gemiadOffersInFlight) return gemiadOffersInFlight;
  const run = (async (): Promise<GemiadOffersCacheEntry | null> => {
    if (!apiKey || !placementId) return null;
    const json = await fetchFeedJson(
      `https://api.gemiwall.com/api/offers/static?${new URLSearchParams({
        placementId,
        apiKey,
      }).toString()}`,
    );
    const rec = feedRecord(json);
    if (!rec || rec["success"] !== true) {
      gemiadOffersCache = { at: Date.now(), ttlMs: 60_000, offers: [] };
      return gemiadOffersCache;
    }
    const list = Array.isArray(rec["offers"]) ? rec["offers"] : [];
    const offers = list
      .map((o) => feedRecord(o))
      .filter((r): r is Record<string, unknown> => r !== null);
    gemiadOffersCache = { at: Date.now(), ttlMs: 300_000, offers };
    return gemiadOffersCache;
  })();
  gemiadOffersInFlight = run;
  try {
    return await run;
  } finally {
    gemiadOffersInFlight = null;
  }
}


/**
 * Audit #6: GemiAd's hash signs only userId+offerId+txId — NOT the
 * payout or status. Anyone who obtains one valid hash (leaked log,
 * intercepted retry) could resubmit it first with an inflated
 * payout and the duplicate-txid guard would then block the real
 * conversion. Defence that cannot break a legitimate postback:
 * cross-check the claimed payout against GemiAd's OWN Offers API
 * list for that offerId/eventId (same cached fetch the Games tab
 * uses) and never credit above the listed amount (+5% + 1c for a
 * rate change since the 5-minute cache). When the offer is not in
 * the list (expired offer completing late, API down, no placement)
 * the amount cannot be verified, so only a sanity ceiling applies;
 * above it the postback is held for Admin manual credit instead of
 * auto-crediting an unverifiable sum. Fresh audit #52 lowered that
 * ceiling $500 -> $50: the held row is retryable, so a legitimate
 * big conversion credits on GemiAd's retry once the API list is
 * back, or by Admin manual credit — it is delayed, never lost —
 * while a captured hash can no longer auto-credit $350 of user
 * money for an offer nobody can verify.
 *
 * Returns: the listed payout cap, null when unverifiable, or -1
 * when the offer IS listed but the claimed eventId is not one of
 * its events (eventId is unsigned too — swapping in a richer
 * event, or inventing one, must not fall back to the offer total;
 * the handler holds those for Admin).
 */
const GEMIAD_UNVERIFIED_CEILING_USD = 50;

async function gemiadListedPayout(
  db: DB,
  secret: string,
  offerId: string,
  eventId: string | undefined,
): Promise<number | null> {
  try {
    const wallRows = await db
      .select()
      .from(schema.contentItems)
      .where(
        and(
          eq(schema.contentItems.kind, "offerwall"),
          eq(schema.contentItems.active, 1),
        ),
      );
    const wall = wallRows.find((r) =>
      partnerKeyOf(r.provider, r.title).includes("gemiad"),
    );
    const placementId =
      wall?.url.match(/gemiwall\.com\/([A-Za-z0-9]+)/)?.[1] ?? "";
    if (!placementId) return null;
    const entry = await fetchGemiadOffers(secret, placementId);
    if (!entry || entry.offers.length === 0) return null;
    const offer = entry.offers.find(
      (o) => feedStr(o, ["id", "offer_id", "offerId"]) === offerId,
    );
    if (!offer) return null;
    const events = Array.isArray(offer["events"]) ? offer["events"] : [];
    const eventPayouts: number[] = [];
    for (const e of events) {
      const rec = feedRecord(e);
      if (!rec) continue;
      const ep = feedNum(rec, ["payout"]);
      if (ep != null && ep > 0) eventPayouts.push(ep);
      if (
        eventId &&
        feedStr(rec, ["eventId", "event_id", "goalId", "goal_id", "id"]) ===
          eventId
      ) {
        return ep != null && ep > 0 ? ep : -1;
      }
    }
    // Claimed event is not one of this offer's events: unsigned
    // eventId tampering (or a stale goal) — hold, never fall back
    // to the offer total (#52).
    if (eventId && events.length > 0) return -1;
    // No eventId on an offer that pays per event: cap at the
    // richest single event, not the all-events total — omitting
    // the unsigned eventId must not unlock the whole offer value
    // for one goal (#52).
    if (eventPayouts.length > 0) return Math.max(...eventPayouts);
    const total = feedNum(offer, ["payout"]);
    return total != null && total > 0 ? total : null;
  } catch {
    return null;
  }
}

/**
 * Maps one raw GemiAd offer onto the feed shape. The Games tab
 * takes category=game offers only; the offer's own country[] and
 * device[] decide whether THIS user sees it. The click URL's
 * [USER_ID] placeholder becomes the user's Offer Token, so the
 * completion credits back to them through the GemiAd postback.
 * The total payout is gross USD — the configured user share is
 * applied ONCE here, the exact formula applyRewardCredit credits
 * (round of payout dollars × share), so the card never promises
 * more than the postback will credit. Goals ride along from the
 * offer's own `events` array (see mapFeedGoals).
 */
function mapGemiadOffer(
  raw: Record<string, unknown>,
  index: number,
  partner: { name: string; imageUrl: string | null },
  user: UserRow,
  device: "android" | "iphone",
  sharePct: number,
): SurveyFeedItem | null {
  // Games tab only.
  const category =
    typeof raw["category"] === "string"
      ? raw["category"].trim().toLowerCase()
      : "";
  if (category !== "game") return null;
  // Per-user country filter from the offer's own country[].
  // Missing/empty = the offer carries no country restriction.
  const countries = Array.isArray(raw["country"])
    ? raw["country"].map((c) => String(c).toUpperCase())
    : null;
  if (
    countries &&
    user.countryCode &&
    !countries.includes(user.countryCode.toUpperCase())
  )
    return null;
  // Per-user device filter from the offer's own device[].
  // Missing/empty = the offer carries no device restriction.
  const devices = Array.isArray(raw["device"])
    ? raw["device"].map((d) => String(d).toLowerCase())
    : null;
  const wantDevice = device === "iphone" ? "ios" : "android";
  if (devices && !devices.includes(wantDevice)) return null;
  let url = feedStr(raw, ["url", "clickUrl", "click_url", "link"]);
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const userId = encodeURIComponent(user.offerToken ?? user.userCode);
  url = url.split("[USER_ID]").join(userId);
  url = url.split("{user_id}").join(userId);
  const payoutUsd = feedNum(raw, ["payout"]);
  if (payoutUsd == null || payoutUsd <= 0) return null;
  const userCents = Math.round(payoutUsd * sharePct);
  // Owner rule 2026-11-25: no game under $1.00 lists.
  if (userCents < 100) return null;
  const offerId = feedStr(raw, ["id", "offer_id", "offerId"]);
  return {
    key: `GemiAd:${offerId ?? String(index)}:${index}`,
    offerId: offerId ?? null,
    provider: partner.name,
    providerImageUrl: partner.imageUrl,
    imageUrl: feedStr(raw, [
      "icon",
      "banner",
      "image",
      "image_url",
      "thumbnail_url",
      "thumbnail",
    ]),
    title: feedStr(raw, ["name", "title"]),
    payoutCents: userCents,
    minutes: null,
    url,
    goals: mapFeedGoals(raw, sharePct),
  };
}

async function gemiadGames(
  item: ContentRow,
  user: UserRow,
  ctx: PartnerFeedCtx,
): Promise<SurveyFeedItem[]> {
  if (!ctx.gemiadApiKey || !ctx.gemiadPlacementId) return [];
  const entry = await fetchGemiadOffers(
    ctx.gemiadApiKey,
    ctx.gemiadPlacementId,
  );
  if (!entry) return [];
  const partner = {
    name: item.provider || item.title,
    imageUrl: item.imageUrl ?? null,
  };
  return entry.offers
    .map((raw, i) =>
      mapGemiadOffer(raw, i, partner, user, ctx.device, ctx.sharePct),
    )
    .filter((s): s is SurveyFeedItem => s !== null);
}

/**
 * PubScale Offers API (pubscale.gitbook.io/offerwall-sdk →
 * Basic integration → API), the games feed for the PubScale wall.
 *
 *   POST https://api-ow.pubscale.com/v1/offer/api
 *   Headers: App-Id, Pub-Key, Content-Type: application/json
 *   Body: { page, size, filt: [{ dim, match: { type, value } }] }
 *   Response: { offers: [...], total } — offers cached server-side
 *   and refreshed every 5 min by PubScale, so our cache matches.
 *
 * One offer:
 *   id, off_type (CPI/CPR/CPL/CPC/CPE/CPA/APK_INSTALL/APK_REGISTER),
 *   name, lp_url, pyt: { cur: "USD", amt } (total payout),
 *   crtvs: { ic_url } (icon), desc: { raw },
 *   ctg: ["SINGLE_STEP" | "MULTI_REWARD" | "DEPOSIT" | "GAMING" |
 *         "FINANCE" | "SURVEY" | "NEW"],
 *   gls: [{ id, gl_val, ttl, instr, pyt: { cur, amt }, ord }] (goals),
 *   trk_url (click URL with {your_user_id}, {gaid_for_android},
 *            {idfa_for_ios} placeholders),
 *   geo_tgt: { include: [ISO Alpha-2…], exclude: […] },
 *   os: "android" | "ios".
 *
 * OWNER RULE 2026-12-07 — Playtime shows GAMES ONLY. The Offers API
 * returns every kind of offer (tasks, surveys, installs, finance…),
 * so the filter here is strict and two-gated: an offer passes ONLY
 * when (1) its category says it is a game — ctg includes GAMING or
 * MULTI_REWARD (PubScale's multi-goal gaming campaigns) — AND (2)
 * its format is a game format — off_type CPI, CPE, APK_INSTALL or
 * APK_REGISTER — AND (3) it is not tagged FINANCE, SURVEY or DEPOSIT
 * (a deposit offer is never a game, and never lists — halal rule).
 * An install offer passes ONLY when it is tagged a game: a finance
 * or shopping app install has no GAMING tag and is dropped. When a
 * category is missing or unrecognised the offer is dropped, never
 * guessed in — a too-strict filter shows too few games (visible at
 * once in Admin → Games Inventory); a too-loose one shows tasks and
 * surveys the owner explicitly refused.
 */
const PUBSCALE_OFFERS_URL = "https://api-ow.pubscale.com/v1/offer/api";
const PUBSCALE_OFFERS_PAGE_SIZE = 1000;
const PUBSCALE_OFFERS_MAX_PAGES = 5;

// Game formats only (see the header above): CPI = install the game,
// CPE = play the game to its goals, APK_INSTALL / APK_REGISTER =
// the same two as direct APK flows. CPC (click), CPL (lead), CPR
// (register) and CPA (action) are task formats, never games.
const PUBSCALE_GAME_OFF_TYPES = new Set([
  "CPI",
  "CPE",
  "APK_INSTALL",
  "APK_REGISTER",
]);
// Game categories only. MULTI_REWARD = PubScale's multi-goal
// gaming (CPE) campaigns; GAMING = a game of any format.
const PUBSCALE_GAME_CATEGORIES = new Set(["GAMING", "MULTI_REWARD"]);
// Never a game, even when combined with a game tag above.
const PUBSCALE_NON_GAME_CATEGORIES = new Set([
  "FINANCE",
  "SURVEY",
  "DEPOSIT",
]);

type PubscaleOffersEntry = {
  at: number;
  ttlMs: number;
  offers: Record<string, unknown>[];
  total: number;
};

let pubscaleOffersCache: PubscaleOffersEntry | null = null;
let pubscaleOffersInFlight: Promise<PubscaleOffersEntry | null> | null =
  null;

async function fetchPubscaleOffers(
  pubKey: string,
  appId: string,
): Promise<PubscaleOffersEntry | null> {
  const now = Date.now();
  if (
    pubscaleOffersCache &&
    now - pubscaleOffersCache.at < pubscaleOffersCache.ttlMs
  ) {
    return pubscaleOffersCache;
  }
  if (pubscaleOffersInFlight) return pubscaleOffersInFlight;
  const run = (async (): Promise<PubscaleOffersEntry | null> => {
    const offers: Record<string, unknown>[] = [];
    let total = 0;
    try {
      for (let page = 1; page <= PUBSCALE_OFFERS_MAX_PAGES; page++) {
        const res = await safeFetch(
          PUBSCALE_OFFERS_URL,
          {
            method: "POST",
            headers: {
              "App-Id": appId,
              "Pub-Key": pubKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              page,
              size: PUBSCALE_OFFERS_PAGE_SIZE,
            }),
          },
          // One page is up to 1000 offers; 10 MiB is generous
          // headroom while still bounding memory (audit #30).
          { timeoutMs: 15_000, maxBytes: 10 * 1024 * 1024 },
        );
        // Same logging discipline as fetchFeedJson: host + status
        // only, never the URL, headers or key.
        console.log(`[feed] api-ow.pubscale.com HTTP ${res.status}`);
        if (!res.ok) {
          pubscaleOffersCache = {
            at: Date.now(),
            ttlMs: 60_000,
            offers: [],
            total: 0,
          };
          return pubscaleOffersCache;
        }
        const rec = feedRecord(res.json());
        const list =
          rec && Array.isArray(rec["offers"]) ? rec["offers"] : [];
        const pageTotal = rec ? feedNum(rec, ["total"]) : null;
        if (pageTotal != null) total = pageTotal;
        for (const o of list) {
          const r = feedRecord(o);
          if (r) offers.push(r);
        }
        if (
          offers.length >= total ||
          list.length < PUBSCALE_OFFERS_PAGE_SIZE
        )
          break;
      }
      pubscaleOffersCache = {
        at: Date.now(),
        ttlMs: 300_000,
        offers,
        total,
      };
      return pubscaleOffersCache;
    } catch {
      pubscaleOffersCache = {
        at: Date.now(),
        ttlMs: 60_000,
        offers: [],
        total: 0,
      };
      return pubscaleOffersCache;
    }
  })();
  pubscaleOffersInFlight = run;
  try {
    return await run;
  } finally {
    pubscaleOffersInFlight = null;
  }
}

/**
 * Per-goal payout steps from a PubScale offer's `gls` array. Each
 * goal: an id, a title (ttl), and its own payout (pyt.amt, USD) —
 * the configured user share is applied ONCE here, the same one-step
 * formula as the card, so a step that rounds to $0.00 is dropped.
 * A goal with no id can never tick, so it is dropped (same rule as
 * mapFeedGoals, audit fix 2026-12-07 M3). Steps sort ascending by
 * amount — the popup's Rewards tab shows the cheapest step first.
 */
function mapPubscaleGoals(
  raw: Record<string, unknown>,
  sharePct: number,
): {
  goalId: string;
  event: string;
  amountCents: number;
  optional: boolean;
}[] {
  const list = raw["gls"];
  if (!Array.isArray(list)) return [];
  const goals: {
    goalId: string;
    event: string;
    amountCents: number;
    optional: boolean;
  }[] = [];
  for (const entry of list) {
    const g = feedRecord(entry);
    if (!g) continue;
    const idVal = g["id"] ?? g["goal_id"] ?? g["goalId"];
    const goalId =
      typeof idVal === "string"
        ? idVal
        : typeof idVal === "number"
          ? String(idVal)
          : "";
    if (!goalId.trim()) continue;
    const pyt = feedRecord(g["pyt"]);
    const payoutUsd = pyt ? feedNum(pyt, ["amt", "amount"]) : null;
    if (payoutUsd == null || payoutUsd <= 0) continue;
    const amountCents = Math.round(payoutUsd * sharePct);
    if (amountCents <= 0) continue;
    goals.push({
      goalId: goalId.trim(),
      event:
        feedStr(g, ["ttl", "title", "name", "instr"]) ?? "Complete this step",
      amountCents,
      optional: false,
    });
  }
  goals.sort((a, b) => a.amountCents - b.amountCents);
  return goals;
}

/**
 * Maps one raw PubScale offer onto the feed shape. Games only —
 * see the strict filter in the header above. The offer's own
 * geo_tgt include/exclude lists decide whether THIS user (by
 * locked country) sees it, and os decides Android vs iOS. The
 * click URL is trk_url: {your_user_id} becomes the user's Offer
 * Token (so the completion credits back to them through the
 * PubScale S2S callback), {gaid_for_android} / {idfa_for_ios} are
 * stripped, and c1=<offer id> is appended — PubScale echoes c1–c5
 * in the callback, so the popup can tick the game's goals from the
 * real credit (see getCompletedGameGoals). The total payout is
 * gross USD — the configured user share is applied ONCE here, the
 * exact formula applyRewardCredit credits, so the card never
 * promises more than the postback will credit. Goals ride along
 * from the offer's own `gls` array (see mapPubscaleGoals).
 */
function mapPubscaleOffer(
  raw: Record<string, unknown>,
  index: number,
  partner: { name: string; imageUrl: string | null },
  user: UserRow,
  device: "android" | "iphone",
  sharePct: number,
): SurveyFeedItem | null {
  // Games only — strict two-gate filter (owner rule 2026-12-07):
  // a game category AND a game format, never a non-game tag.
  const offType =
    typeof raw["off_type"] === "string"
      ? raw["off_type"].trim().toUpperCase()
      : "";
  if (!PUBSCALE_GAME_OFF_TYPES.has(offType)) return null;
  const categories = Array.isArray(raw["ctg"])
    ? raw["ctg"].map((c) => String(c).trim().toUpperCase())
    : [];
  const isGame = categories.some((c) => PUBSCALE_GAME_CATEGORIES.has(c));
  const isNonGame = categories.some((c) =>
    PUBSCALE_NON_GAME_CATEGORIES.has(c),
  );
  if (!isGame || isNonGame) return null;
  // Per-user country filter from the offer's own geo_tgt.
  // include non-empty = only those countries; exclude wins.
  // Missing/empty = the offer carries no country restriction.
  const geo = feedRecord(raw["geo_tgt"]);
  const include =
    geo && Array.isArray(geo["include"])
      ? geo["include"].map((c) => String(c).toUpperCase())
      : [];
  const exclude =
    geo && Array.isArray(geo["exclude"])
      ? geo["exclude"].map((c) => String(c).toUpperCase())
      : [];
  const cc = (user.countryCode ?? "").toUpperCase();
  if (cc && include.length > 0 && !include.includes(cc)) return null;
  if (cc && exclude.includes(cc)) return null;
  // Per-user device filter from the offer's own os.
  // Missing = the offer carries no device restriction.
  const os =
    typeof raw["os"] === "string" ? raw["os"].trim().toLowerCase() : "";
  const wantOs = device === "iphone" ? "ios" : "android";
  if (os && os !== wantOs) return null;
  // The click URL must be trk_url — only the tracking URL carries
  // the click to PubScale, so only it can credit. lp_url is the
  // plain store page and cannot credit.
  const trkUrl = feedStr(raw, ["trk_url", "tracking_url", "trkUrl"]);
  if (!trkUrl || !/^https?:\/\//i.test(trkUrl)) return null;
  let url: string;
  try {
    const u = new URL(trkUrl);
    u.searchParams.set("user_id", user.offerToken ?? user.userCode);
    u.searchParams.delete("gaid");
    u.searchParams.delete("idfa");
    const idVal = raw["id"];
    const offerId =
      typeof idVal === "string"
        ? idVal
        : typeof idVal === "number"
          ? String(idVal)
          : "";
    if (offerId) u.searchParams.set("c1", offerId);
    url = u.toString();
  } catch {
    return null;
  }
  const pyt = feedRecord(raw["pyt"]);
  const payoutUsd = pyt ? feedNum(pyt, ["amt", "amount"]) : null;
  if (payoutUsd == null || payoutUsd <= 0) return null;
  const userCents = Math.round(payoutUsd * sharePct);
  // Owner rule 2026-11-25: no game under $1.00 lists.
  if (userCents < 100) return null;
  const idVal = raw["id"];
  const offerId =
    typeof idVal === "string"
      ? idVal
      : typeof idVal === "number"
        ? String(idVal)
        : null;
  const crtvs = feedRecord(raw["crtvs"]);
  return {
    key: `PubScale:${offerId ?? String(index)}:${index}`,
    offerId: offerId ?? null,
    provider: partner.name,
    providerImageUrl: partner.imageUrl,
    imageUrl: crtvs ? feedStr(crtvs, ["ic_url", "icon", "image_url"]) : null,
    title: feedStr(raw, ["name", "title"]),
    payoutCents: userCents,
    minutes: null,
    url,
    goals: mapPubscaleGoals(raw, sharePct),
  };
}

async function pubscaleGames(
  item: ContentRow,
  user: UserRow,
  ctx: PartnerFeedCtx,
): Promise<SurveyFeedItem[]> {
  if (!ctx.pubscalePubKey || !ctx.pubscaleAppId) return [];
  const entry = await fetchPubscaleOffers(ctx.pubscalePubKey, ctx.pubscaleAppId);
  if (!entry) return [];
  const partner = {
    name: item.provider || item.title,
    imageUrl: item.imageUrl ?? null,
  };
  return entry.offers
    .map((raw, i) =>
      mapPubscaleOffer(raw, i, partner, user, ctx.device, ctx.sharePct),
    )
    .filter((s): s is SurveyFeedItem => s !== null);
}

/**
 * TheoremReach Surveys API (theoremreach.com/docs/surveys_api).
 *
 * ROOT CAUSE of the empty Surveys list (fixed 2026-11-21): the old
 * adapter called https://theoremreach.com/api/offers/v1/offers —
 * a path that answers 404 — unsigned, with no IP/country, and the
 * shared mapper did not know the response's `entry_link` field, so
 * even a good answer would have been dropped item by item. The wall
 * worked because it is a different, browser-side product.
 *
 * The real API:
 *   GET https://api.theoremreach.com/api/publishers/v1/surveys
 *       ?api_key=…&user_id=…&ip=…&country_code=…&hash=…
 * Every request must be SIGNED — hash = base64url(HMAC-SHA1(secret,
 * the exact URL)), appended last; theoremReachSignature below is
 * that scheme (the same one the reward callback uses). Matching is
 * driven by the ip / country_code WE send, so we send the user's own
 * sign-in IP and locked country — the identity the respondent wall
 * sees when the user opens it. If that attempt returns nothing, we
 * retry with user_id alone, so TheoremReach matches from the stored
 * respondent profile it built for this user from their wall visits
 * (the very profile the wall shows its surveys for). Each returned
 * survey's entry_link arrives UNSIGNED and must be signed the same
 * way before a user may open it — unsigned links fail at
 * TheoremReach with a hash-signature error.
 *
 * External prerequisites on TheoremReach's side (not fixable in
 * code): the app's Publisher API must be enabled by TheoremReach
 * (part of the Go Live review) and the Secret Key must be saved in
 * Admin → Settings — without the secret no signed request exists.
 * The API key is read from the entry URL the admin saved for the
 * partner (it carries ?api_key=…).
 */
async function theoremReachSurveys(
  item: ContentRow,
  user: UserRow,
  ctx: PartnerFeedCtx,
): Promise<SurveyFeedItem[]> {
  const secret = ctx.theoremReachSecret;
  if (!secret) return [];
  let apiKey = "";
  try {
    apiKey = new URL(item.url).searchParams.get("api_key") ?? "";
  } catch {
    apiKey = "";
  }
  if (!apiKey) return [];
  const partner = {
    name: item.provider || item.title,
    imageUrl: item.imageUrl ?? null,
  };
  const uid = user.offerToken ?? user.userCode;
  const attempts: string[][] = [
    [
      `api_key=${encodeURIComponent(apiKey)}`,
      `user_id=${encodeURIComponent(uid)}`,
      ...(user.ip ? [`ip=${encodeURIComponent(user.ip)}`] : []),
      ...(user.countryCode
        ? [`country_code=${encodeURIComponent(user.countryCode)}`]
        : []),
    ],
    [
      `api_key=${encodeURIComponent(apiKey)}`,
      `user_id=${encodeURIComponent(uid)}`,
    ],
  ];
  for (const params of attempts) {
    const base =
      `https://api.theoremreach.com/api/publishers/v1/surveys?${params.join("&")}`;
    const hash = await theoremReachSignature(secret, base);
    const json = await fetchFeedJson(`${base}&hash=${hash}`);
    const list = json == null ? null : feedList(json);
    if (!list) continue;
    const mapped = list
      .map((raw, i) => mapFeedSurvey(raw, i, partner, ctx.sharePct))
      .filter((s): s is SurveyFeedItem => s !== null);
    if (mapped.length === 0) continue;
    // Sign every entry link before it reaches the client.
    return Promise.all(
      mapped.map(async (s) => {
        const sep = s.url.includes("?") ? "&" : "?";
        const sig = await theoremReachSignature(secret, s.url);
        return { ...s, url: `${s.url}${sep}hash=${sig}` };
      }),
    );
  }
  return [];
}

/**
 * CPX Research survey API: app_id is read from the wall URL the admin
 * saved (it carries ?app_id=…); output_method=api returns the surveys
 * CPX has matched to this ext_user_id as JSON instead of the wall.
 */
async function cpxSurveys(
  item: ContentRow,
  user: UserRow,
  ctx: PartnerFeedCtx,
): Promise<SurveyFeedItem[]> {
  let appId = "";
  try {
    appId = new URL(item.url).searchParams.get("app_id") ?? "";
  } catch {
    appId = "";
  }
  if (!appId) return [];
  const partner = {
    name: item.provider || item.title,
    imageUrl: item.imageUrl ?? null,
  };
  const json = await fetchFeedJson(
    `https://offers.cpx-research.com/index.php?app_id=${encodeURIComponent(appId)}&ext_user_id=${encodeURIComponent(user.offerToken ?? user.userCode)}&output_method=api`,
  );
  const list = json == null ? null : feedList(json);
  if (!list) return [];
  return list
    .map((raw, i) => mapFeedSurvey(raw, i, partner, ctx.sharePct))
    .filter((s): s is SurveyFeedItem => s !== null);
}

/**
 * Generic partner feed — the one-size adapter for every partner
 * without a dedicated one, present or future (Prime Survey, game
 * walls, any wall added later). When the admin saves an Items feed
 * URL on the partner's row (Admin → Content), the server fetches
 * that JSON feed FOR THIS USER — personalizeContentUrl substitutes
 * {user_id} (Offer Token), {ip} and {country} — so the partner
 * returns the items matched to this user's IP/country, and the
 * shared mapper turns them into cards that open each item's own
 * link. Crediting needs nothing partner-specific: completions come
 * back through the postback / partner-callback endpoints keyed by
 * the same Offer Token.
 */
async function genericFeedItems(
  item: ContentRow,
  user: UserRow,
  sharePct: number,
): Promise<SurveyFeedItem[]> {
  const feedUrl = item.feedUrl?.trim();
  if (!feedUrl) return [];
  const partner = {
    name: item.provider || item.title,
    imageUrl: item.imageUrl ?? null,
  };
  // Bearer auth for feeds that need it (Admin → Content → Feed
  // auth on this row): the secret is server-only and never reaches
  // a browser — it travels only in this server-to-partner request.
  const headers =
    item.feedAuthKind === "bearer" && item.feedSecret
      ? { Authorization: `Bearer ${item.feedSecret}` }
      : undefined;
  const json = await fetchFeedJson(
    personalizeContentUrl(feedUrl, user),
    headers,
  );
  const list = json == null ? null : feedList(json);
  if (!list) return [];
  return list
    .filter((raw) =>
      feedCategoryMatches(
        raw,
        item.feedCategory ?? "",
        item.feedCategoryMode ?? "include",
      ),
    )
    .map((raw, i) => mapFeedSurvey(raw, i, partner, sharePct))
    .filter((s): s is SurveyFeedItem => s !== null);
}

/** Routes one survey partner to its feed adapter, by provider name. */
function surveyFeedForPartner(
  item: ContentRow,
  user: UserRow,
  ctx: PartnerFeedCtx,
): Promise<SurveyFeedItem[]> {
  const key = partnerKeyOf(item.provider, item.title);
  if (key.includes("theoremreach") || key.includes("theorem reach"))
    return theoremReachSurveys(item, user, ctx);
  if (key.includes("cpx")) return cpxSurveys(item, user, ctx);
  // No dedicated adapter: the generic feed still lists this
  // partner's individual surveys when the admin saved a Feed URL
  // for it; otherwise it contributes nothing here (its wall card
  // shows where its Admin "Show in" choice puts it).
  return genericFeedItems(item, user, ctx.sharePct);
}

/** Routes one game partner to its feed adapter. */

// Partners with their own feed adapter (their own API, not a generic
// Items feed URL): their games list even when the Admin row has no
// Items feed URL saved — the adapter reads the wall's own API. The
// same check gates the feed-row filters in listGameFeed and
// manyWaysFeedForCountry, so a dedicated-adapter row is never
// silently skipped for having no feed URL.
function hasDedicatedGameAdapter(partnerKey: string): boolean {
  return (
    partnerKey.includes("gemiad") ||
    partnerKey.includes("gemiwall") ||
    partnerKey.includes("pubscale")
  );
}

function gameFeedForPartner(
  item: ContentRow,
  user: UserRow,
  ctx: PartnerFeedCtx,
): Promise<SurveyFeedItem[]> {
  const key = partnerKeyOf(item.provider, item.title);
  // GemiAd has its own Offers API (see gemiadGames): its games
  // come from GET /api/offers/static, filtered per user from each
  // offer's country[]/device[] — never from the generic feed,
  // which cannot do that filtering or read the events[] goals.
  // PubScale has its own Offers API too (see pubscaleGames): its
  // games come from POST /v1/offer/api, filtered per offer from
  // geo_tgt/os and the strict games-only filter — never from the
  // generic feed, which cannot do that filtering or read gls goals.
  if (key.includes("gemiad") || key.includes("gemiwall"))
    return gemiadGames(item, user, ctx);
  if (key.includes("pubscale")) return pubscaleGames(item, user, ctx);
  // Every other game partner: the generic feed is the route — a game
  // wall with an Items feed URL lists its individual games in the
  // Games tab exactly like survey partners list surveys. The row's
  // Category filter (e.g. "game") is applied inside genericFeedItems.
  // OWNER RULE 2026-11-25: no game under $1.00 lists — the $1.00
  // minimum, applied here as a filter
  // (not inside mapFeedSurvey, which is SHARED with the Surveys tab
  // and must keep listing sub-$1 surveys). At present no other game
  // partner has a feed row, so this is future-proofing only.
  // (gameFeedForPartner is not async, so the filter rides on .then.)
  return genericFeedItems(item, user, ctx.sharePct).then((items) =>
    items.filter((s) => s.payoutCents >= 100),
  );
}

/**
 * TheoremReach signature: base64url( HMAC-SHA1(secret_key, url_string) )
 * over the RAW binary digest — the scheme in TheoremReach's docs
 * (theoremreach.com/docs/web + /docs/surveys_api). The url_string is the
 * full callback URL exactly as TheoremReach called it, minus the
 * trailing `&hash=…` they append.
 */
async function theoremReachSignature(
  secret: string,
  urlString: string,
): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const raw = new Uint8Array(
    await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(urlString)),
  );
  let bin = "";
  for (const b of raw) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/**
 * Hex HMAC (SHA-1 or SHA-256) for owner-configured partner callbacks
 * (Admin → Partner Callbacks). Two signature formats are supported:
 *   params — the signed string is every callback parameter EXCEPT the
 *            signature parameter itself, sorted by parameter name and
 *            joined as `name=value&name=value` with BOTH name and value
 *            percent-encoded (encodeURIComponent) — fresh audit #50:
 *            raw values let a value containing `&`/`=` shift the pair
 *            boundaries, so one captured signature could be re-cut
 *            into different parameters. Encoding makes the canonical
 *            string unambiguous. This is the scheme the admin panel
 *            documents for the owner, so a partner (or the owner,
 *            testing by hand) can reproduce it from the config alone.
 *   colon  — the signed string is "{user}:{txn}:{payout}" — the user ID,
 *            transaction ID and payout values joined with colons, in
 *            that order (the scheme used by colon-joined partner
 *            callbacks).
 */
async function partnerHmacHexRaw(
  secret: string,
  canonical: string,
  hash: "SHA-1" | "SHA-256",
): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash },
    false,
    ["sign"],
  );
  const raw = new Uint8Array(
    await globalThis.crypto.subtle.sign("HMAC", key, enc.encode(canonical)),
  );
  return [...raw].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function partnerHmacHex(
  secret: string,
  params: Record<string, string>,
  signatureParam: string,
  hash: "SHA-1" | "SHA-256",
): Promise<string> {
  const canonical = Object.keys(params)
    .filter((k) => k !== signatureParam)
    .sort()
    .map(
      (k) =>
        `${encodeURIComponent(k)}=${encodeURIComponent(params[k] ?? "")}`,
    )
    .join("&");
  return partnerHmacHexRaw(secret, canonical, hash);
}

/**
 * Replaces every {placeholder} in an admin-typed signature template
 * with the value exactly as received. Placeholders are the four
 * roles every callback carries — {user} {tx} {amount} {status} —
 * plus any parameter name the admin configured for this partner.
 * Returns null when the template has an unclosed brace or a
 * placeholder that is neither a role nor a configured parameter
 * name. A null here is a config error (the admin is told at save
 * time), never a silent mismatch. Templates are only string
 * substitution — no code runs from them.
 */
function resolveSigTemplate(
  template: string,
  values: { user: string; tx: string; amount: string; status: string },
  params: Record<string, string>,
): string | null {
  let out = "";
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf("{", i);
    if (open === -1) {
      out += template.slice(i);
      break;
    }
    out += template.slice(i, open);
    const close = template.indexOf("}", open + 1);
    if (close === -1) return null;
    const name = template.slice(open + 1, close).trim();
    if (name === "user") out += values.user;
    else if (name === "tx") out += values.tx;
    else if (name === "amount") out += values.amount;
    else if (name === "status") out += values.status;
    else if (name !== "" && name in params) out += params[name] ?? "";
    else return null;
    i = close + 1;
  }
  return out;
}

/**
 * Save-time check for an admin-typed template: returns an error
 * message for the admin, or null when the template is usable.
 * `paramNames` are the parameter names configured for this partner
 * (user / transaction / payout / status — never the secret
 * parameter, which must never be part of the signed string).
 */
function sigTemplateError(
  template: string,
  paramNames: string[],
  required?: { user: string; tx: string; amount: string; status?: string },
): string | null {
  if (!template.trim())
    return "Type the signature template — e.g. {tx}:{user}:{amount}:{status}.";
  if (template.length > 200)
    return "The signature template must be 200 characters or fewer.";
  const probe = resolveSigTemplate(
    template,
    { user: "", tx: "", amount: "", status: "" },
    Object.fromEntries(paramNames.filter(Boolean).map((n) => [n, ""])),
  );
  if (probe === null)
    return "The signature template has an unknown {placeholder} or an unclosed brace. Allowed: {user} {tx} {amount} {status} and the parameter names you configured for this partner.";
  // Strong auth (audit #7): the signed string MUST cover who is paid,
  // which transaction, and how much — a template that leaves any of
  // them out lets a captured signature be replayed with that value
  // changed. When a status parameter is configured it must be signed
  // too, or a reversal could be flipped into a credit.
  if (required) {
    const used = new Set(
      [...template.matchAll(/\{([^{}]+)\}/g)].map((m) => (m[1] ?? "").trim()),
    );
    const covers = (role: string, param: string) =>
      used.has(role) || (param !== "" && used.has(param));
    const missing: string[] = [];
    if (!covers("user", required.user)) missing.push("{user}");
    if (!covers("tx", required.tx)) missing.push("{tx}");
    if (!covers("amount", required.amount)) missing.push("{amount}");
    if (required.status && !covers("status", required.status))
      missing.push("{status}");
    if (missing.length > 0)
      return `The signature template must include ${missing.join(", ")} — the signature has to cover the user, transaction, amount${required.status ? " and status" : ""}.`;
  }
  return null;
}

/**
 * Callback params as stored in the postback log (audit #7): the
 * secret/signature value itself is never written to the database (and
 * so never into a backup) — only that it was present. Any other
 * credential-looking parameter is hidden the same way.
 */
function redactedPartnerParams(
  params: Record<string, string>,
  secretParam: string,
  secretValue = "",
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) {
    out[k] =
      k === secretParam ||
      // Fresh audit #50: auth/key/bearer-style names were stored in
      // plain text in the postback log (and every backup). Hide any
      // credential-looking name, and the secret value itself under
      // ANY name a partner might echo it back in.
      (secretValue !== "" && v === secretValue) ||
      /secret|signature|sign|hash|token|password|passwd|credential|private|session|cookie|bearer|auth|api[_-]?key|(^|[_-])key($|[_-])/i.test(
        k,
      )
        ? "[hidden]"
        : v;
  }
  return out;
}

/** Constant-time string compare for secrets and signatures. */
function secretsEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

type PartnerCallbackRow = typeof schema.partnerCallbacks.$inferSelect;

const partnerCallbackShape = z.object({
  id: z.number(),
  key: z.string(),
  name: z.string(),
  userParam: z.string(),
  txnParam: z.string(),
  payoutParam: z.string(),
  payoutInCents: z.boolean(),
  sigFormat: z.enum(["params", "colon", "custom"]),
  sigTemplate: z.string().nullable(),
  statusParam: z.string(),
  statusCreditValue: z.string(),
  payoutDivisor: z.number(),
  authMethod: z.enum(["none", "secret", "hmac_sha1", "hmac_sha256"]),
  secretParam: z.string(),
  // The secret value itself is NEVER sent back to the client — only
  // whether one is stored (same rule as the postback secrets).
  secretSet: z.boolean(),
  // The wall-link salt itself is NEVER sent back either — only
  // whether one is stored.
  linkHashSaltSet: z.boolean(),
  linkHashParam: z.string(),
  active: z.boolean(),
  createdAt: z.string(),
});

function publicPartnerCallback(
  row: PartnerCallbackRow,
): z.infer<typeof partnerCallbackShape> {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    userParam: row.userParam,
    txnParam: row.txnParam,
    payoutParam: row.payoutParam,
    payoutInCents: row.payoutInCents === 1,
    sigFormat: row.sigFormat,
    sigTemplate: row.sigTemplate ?? null,
    statusParam: row.statusParam,
    statusCreditValue: row.statusCreditValue,
    payoutDivisor: row.payoutDivisor,
    authMethod: row.authMethod,
    secretParam: row.secretParam,
    secretSet: row.secret !== "",
    linkHashSaltSet: row.linkHashSalt !== "",
    linkHashParam: row.linkHashParam,
    active: row.active === 1,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 *  * The one reward-credit path, shared by the generic offerwall postback, */ function offerInfoFromRaw(rawJson: string): { title: string | null; imageUrl: string | null } { try { const v = JSON.parse(rawJson) as Record<string, unknown>; const str = (x: unknown): string | null => typeof x === "string" && x.trim() ? x.trim() : null; return { title: str(v.offer_name) ?? str(v.offer_title) ?? str(v.offername) ?? str(v.title) ?? str(v.name), imageUrl: str(v.offer_image) ?? str(v.offer_image_url) ?? str(v.image_url) ?? str(v.image) ?? str(v.icon) }; } catch { return { title: null, imageUrl: null }; } } function wallFor(network: string, walls: { provider: string; title: string; imageUrl: string | null }[]): { provider: string; title: string; imageUrl: string | null } | null { const n = network.trim().toLowerCase(); if (!n) return null; return (walls.filter((w) => { const p = (w.provider || "").trim().toLowerCase().replace(/[^a-z0-9]/g, ""); const t = (w.title || "").trim().toLowerCase().replace(/[^a-z0-9]/g, ""); const m = n.replace(/[^a-z0-9]/g, ""); return m.length > 0 && ((p.length > 0 && (p === m || p.includes(m) || m.includes(p))) || (t.length > 0 && (t === m || t.includes(m) || m.includes(t)))); }).sort((a, b) => ((b.imageUrl || "").trim() !== "" ? 1 : 0) - ((a.imageUrl || "").trim() !== "" ? 1 : 0))[0] ?? null); } /** * The one reward-credit path, shared by the generic offerwall postback,
 * the TheoremReach callback and every owner-configured partner
 * callback: inserts the postback log row (its
 * unique txn_id is what makes a second call a duplicate — callers check
 * for an existing row BEFORE calling this), credits the user their
 * share (user_share_pct, the configured user share) of the payout, writes the ledger
 * row, pays the referrer's earning commission, then settles level-ups
 * and the weekly check-in for both. Returns the credited cents.
 */
async function applyRewardCredit(
  db: DB,
  settings: Record<string, string>,
  user: UserRow,
  opts: {
    network: string;
    txnId: string;
    payout: number;
    note: string;
    rawJson: string;
  },
): Promise<number> {
  const sharePct = settingInt(settings, "user_share_pct") || 70;
  const creditedCents = Math.round(opts.payout * 100 * (sharePct / 100));
  if (creditedCents <= 0) return 0;
  const offerInfo = offerInfoFromRaw(opts.rawJson);
  const kind = isSurveyNetwork(opts.network) ? "survey" : "offer";
  // #48: blocked/unverified accounts receive no callback money.
  // The postback is recorded HELD (Admin → Postbacks, Credit
  // manually after unblock/verify) — never credited, never lost.
  // Eligibility is re-read fresh here, and the credit update below
  // is guarded on it too, so a block landing mid-callback cannot
  // slip money through.
  const holdForIneligible = async (): Promise<number> => {
    let rawJson = opts.rawJson;
    try {
      const v = JSON.parse(rawJson) as Record<string, unknown>;
      if (v && typeof v === "object" && !Array.isArray(v)) {
        v.held_blocked_or_unverified_user = true;
        rawJson = JSON.stringify(v);
      }
    } catch { /* keep the raw record as sent */ }
    try {
      await db.insert(schema.postbacks).values({
        txnId: opts.txnId,
        network: opts.network,
        userId: user.id,
        payout: opts.payout,
        creditedCents: 0,
        status: "held",
        rawJson,
        offerTitle: offerInfo.title,
        offerImageUrl: offerInfo.imageUrl,
        kind,
      });
    } catch { /* already recorded */ }
    return 0;
  };
  const freshRows = await db
    .select({
      blocked: schema.users.blocked,
      emailVerified: schema.users.emailVerified,
    })
    .from(schema.users)
    .where(eq(schema.users.id, user.id))
    .limit(1);
  const fresh = freshRows[0];
  if (!fresh || !canReceiveMoney(fresh)) return holdForIneligible();
  // Guarded credit FIRST, postback + History chained on
  // changes()=1: if the account was blocked between the read above
  // and this batch, nothing credits and no "credited" record is
  // left behind — the held row below records it instead. A
  // concurrent duplicate txn still loses on the postback UNIQUE
  // index and its whole batch (credit included) rolls back.
  const nowMs = Date.now();
  const results = await db.batch([
    db
      .update(schema.users)
      .set({
        balanceCents: sql`${schema.users.balanceCents} + ${creditedCents}`,
        totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${creditedCents}`,
      })
      .where(
        and(
          eq(schema.users.id, user.id),
          eq(schema.users.blocked, 0),
          eq(schema.users.emailVerified, 1),
        ),
      )
      .returning({ id: schema.users.id }),
    db.insert(schema.postbacks).select(
      db
        .select({
          id: sql<number>`NULL`.as("id"),
          txnId: sql<string>`${opts.txnId}`.as("txn_id"),
          network: sql<string>`${opts.network}`.as("network"),
          userId: sql<number>`${user.id}`.as("user_id"),
          payout: sql<number>`${opts.payout}`.as("payout"),
          creditedCents: sql<number>`${creditedCents}`.as("credited_cents"),
          status: sql<"credited">`'credited'`.as("status"),
          rawJson: sql<string>`${opts.rawJson}`.as("raw_json"),
          offerTitle: sql<string | null>`${offerInfo.title}`.as("offer_title"),
          offerImageUrl: sql<string | null>`${offerInfo.imageUrl}`.as("offer_image_url"),
          kind: sql<string>`${kind}`.as("kind"),
          createdAt: sql<Date>`${nowMs}`.as("created_at"),
        })
        .from(schema.users)
        .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
    ),
    db.insert(schema.transactions).select(
      db
        .select({
          id: sql<number>`NULL`.as("id"),
          userId: sql<number>`${user.id}`.as("user_id"),
          kind: sql<"offer_credit">`'offer_credit'`.as("kind"),
          amountCents: sql<number>`${creditedCents}`.as("amount_cents"),
          note: sql<string>`${opts.note}`.as("note"),
          refId: sql<number | null>`NULL`.as("ref_id"),
          createdAt: sql<Date>`${nowMs}`.as("created_at"),
        })
        .from(schema.users)
        .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
    ),
  ]);
  if (!(results[0] as { id: number }[] | undefined)?.[0])
    return holdForIneligible();
  // NO affiliate commission here any more (owner order 2026-11-28):
  // the inviter no longer earns a % of the invitee's earnings. The
  // commission is now withdrawal-based — 8% of the invitee's FIRST
  // approved withdrawal, 5% of every later one, for life — and is
  // paid by creditReferralWithdrawalCommission when the admin
  // approves a withdrawal (adminDecideWithdrawal). Removing it here
  // is what stops the inviter being paid twice.
  // Level-ups are real: pay any level rewards this credit unlocked
  // for the earner.
  await checkLevelUps(db, user.id);
  // Weekly check-in: this credit may have crossed the earner's $1
  // daily goal — if so, that day's check-in bonus lands right now.
  await syncWeeklyCheckin(db, user.id);
  return creditedCents;
}

// ------------------------------------------------- postback txn lifecycle
//
// Fresh audit #49: a postback row in a NON-credited state must not
// permanently consume its transaction ID. Before, an "unknown_user"
// row (user not found yet) or a "held" row (wall switched OFF, or a
// payout held for Admin) made every later retry a "duplicate" — even
// after the user existed or the wall was switched back ON, the money
// could never land except by Admin manual credit. And a PubScale /
// GemiAd chargeback that arrived BEFORE its credit left no record,
// so the late credit landed in full afterwards.
//
// The lifecycle now:
//   unknown_user / held  -> a later verified retry may CLAIM the row
//                           (guarded delete) and credit normally; the
//                           credited row replaces it under the same
//                           txn_id, so idempotency is unchanged.
//   credited / reversed  -> terminal: every retry is a duplicate.
//   chargeback first     -> a "reversed" placeholder row (0 credited)
//                           is recorded, so a late credit for that
//                           txn is a duplicate and never lands.
// Admin manual credit races the claim safely: manual credit flips
// unknown/held -> credited guarded on the old status, the claim
// deletes guarded on the same status — exactly one of them wins, and
// the loser's insert/flip finds the row gone or credited.

type PostbackRow = typeof schema.postbacks.$inferSelect;

async function existingPostback(
  db: DB,
  txnKey: string,
): Promise<PostbackRow | undefined> {
  const rows = await db
    .select()
    .from(schema.postbacks)
    .where(eq(schema.postbacks.txnId, txnKey))
    .limit(1);
  return rows[0];
}

/**
 * Claims a retryable (unknown_user / held) postback row for a fresh
 * credit attempt: deletes it guarded on its current status, so a
 * concurrent Admin manual credit or another retry wins instead and
 * this call must treat the txn as a duplicate. Returns true when
 * this call won the claim and may insert the credited row.
 */
async function claimRetryablePostback(
  db: DB,
  row: PostbackRow,
): Promise<boolean> {
  if (row.status !== "unknown_user" && row.status !== "held") return false;
  const deleted = await db
    .delete(schema.postbacks)
    .where(
      and(
        eq(schema.postbacks.id, row.id),
        eq(schema.postbacks.status, row.status),
      ),
    )
    .returning({ id: schema.postbacks.id });
  return deleted.length === 1;
}

/**
 * Records (or refreshes) a non-credited postback attempt —
 * unknown_user, held, or a chargeback-first reversed placeholder —
 * without ever overwriting a terminal credited/reversed row.
 * Returns the row that now stands for this txn.
 */
async function recordPostbackAttempt(
  db: DB,
  opts: {
    txnKey: string;
    network: string;
    userId: number | null;
    payout: number;
    status: "unknown_user" | "held" | "reversed";
    rawJson: string;
    kind?: string;
  },
): Promise<PostbackRow | undefined> {
  const existing = await existingPostback(db, opts.txnKey);
  if (existing) {
    if (existing.status === "credited" || existing.status === "reversed")
      return existing;
    // Refresh the retryable row with the newest verified attempt
    // (a held row may become the reversed placeholder when its
    // chargeback arrives; an unknown row may become held).
    const updated = await db
      .update(schema.postbacks)
      .set({
        status: opts.status,
        userId: opts.userId ?? existing.userId,
        payout: opts.payout,
        rawJson: opts.rawJson,
        ...(opts.kind ? { kind: opts.kind } : {}),
      })
      .where(
        and(
          eq(schema.postbacks.id, existing.id),
          eq(schema.postbacks.status, existing.status),
        ),
      )
      .returning();
    return updated[0] ?? (await existingPostback(db, opts.txnKey));
  }
  try {
    const inserted = await db
      .insert(schema.postbacks)
      .values({
        txnId: opts.txnKey,
        network: opts.network,
        userId: opts.userId,
        payout: opts.payout,
        creditedCents: 0,
        status: opts.status,
        rawJson: opts.rawJson,
        ...(opts.kind ? { kind: opts.kind } : {}),
      })
      .returning();
    return inserted[0];
  } catch {
    // A concurrent attempt/credit won the insert — its row stands.
    return existingPostback(db, opts.txnKey);
  }
}

/**
 * The one chargeback deduction, shared by PubScale, GemiAd,
 * TheoremReach and the generic partner callback.
 *
 * Fresh audit #55: the flip credited -> reversed, the balance
 * deduction and the negative History row are ONE db.batch
 * (BEGIN IMMEDIATE transaction, chained on changes()=1). Before,
 * the flip committed first and the deduction followed in a second
 * write — a crash between them left the row "reversed" with the
 * money still in the user's balance, and every retry answered
 * duplicate. Worse, the error path flipped the row back to
 * "credited" even when the deduction batch had already committed
 * (e.g. checkLevelUps threw afterwards), so a retry deducted a
 * second time. Now either everything lands or nothing does, and
 * nothing after the batch can reopen the row.
 *
 * The deducted amount is computed inside SQL from the live
 * balance — min(credited, balance) — so the History row always
 * matches what actually left the balance, never a stale read.
 * A chargeback recorded before this helper existed (row still
 * credited, deduction already in History under the same note)
 * closes the row without deducting twice and reports duplicate.
 * Returns null when another call already reversed it.
 */
async function reversePostbackCredit(
  db: DB,
  row: PostbackRow,
  user: UserRow,
  note: string,
): Promise<{ deductedCents: number; duplicate: boolean } | null> {
  const prior = await db
    .select()
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.userId, user.id),
        eq(schema.transactions.kind, "admin_adjust"),
        eq(schema.transactions.note, note),
      ),
    )
    .limit(1);
  if (prior[0]) {
    // Legacy row: money already taken in an earlier era — just
    // close the postback, guarded so a concurrent reversal that
    // already flipped it reports duplicate instead.
    const flipped = await db
      .update(schema.postbacks)
      .set({ status: "reversed" })
      .where(
        and(
          eq(schema.postbacks.id, row.id),
          eq(schema.postbacks.status, "credited"),
        ),
      )
      .returning({ id: schema.postbacks.id });
    if (flipped.length === 0) return null;
    return { deductedCents: -prior[0].amountCents, duplicate: true };
  }
  const nowMs = Date.now();
  const results = await db.batch([
    db
      .update(schema.postbacks)
      .set({ status: "reversed" })
      .where(
        and(
          eq(schema.postbacks.id, row.id),
          eq(schema.postbacks.status, "credited"),
          // Never flip without a user row to deduct from — the
          // chained writes below key off that row existing.
          sql`EXISTS (SELECT 1 FROM users WHERE id = ${user.id})`,
        ),
      )
      .returning({ id: schema.postbacks.id }),
    // History first, chained on the flip: amount is the live
    // min(credited, balance), read before the deduction below.
    db.insert(schema.transactions).select(
      db
        .select({
          id: sql<number>`NULL`.as("id"),
          userId: sql<number>`${user.id}`.as("user_id"),
          kind: sql<"admin_adjust">`'admin_adjust'`.as("kind"),
          amountCents: sql<number>`-min(${row.creditedCents}, (SELECT balance_cents FROM users WHERE id = ${user.id}))`.as("amount_cents"),
          note: sql<string>`${note}`.as("note"),
          refId: sql<number | null>`${row.id}`.as("ref_id"),
          createdAt: sql<Date>`${nowMs}`.as("created_at"),
        })
        .from(schema.users)
        .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
    ),
    // Deduction chained on the History insert. Column references
    // on the right-hand side read pre-update values, so lifetime
    // falls by the same capped amount that left the balance.
    db
      .update(schema.users)
      .set({
        balanceCents: sql`max(0, ${schema.users.balanceCents} - ${row.creditedCents})`,
        totalEarnedCents: sql`max(0, ${schema.users.totalEarnedCents} - min(${row.creditedCents}, ${schema.users.balanceCents}))`,
      })
      .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
  ]);
  if (!(results[0] as { id: number }[] | undefined)?.[0]) return null;
  const [recorded] = await db
    .select({ amountCents: schema.transactions.amountCents })
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.userId, user.id),
        eq(schema.transactions.kind, "admin_adjust"),
        eq(schema.transactions.note, note),
        eq(schema.transactions.refId, row.id),
      ),
    )
    .limit(1);
  // Level sync is best-effort AFTER the money batch has committed:
  // its failure must never reopen the row or fail the chargeback
  // (the partner would retry and hear "duplicate" while the
  // deduction stands — correct, but a needless error).
  try {
    await checkLevelUps(db, user.id);
  } catch (err) {
    console.error("[chargeback] level sync failed after deduction", err);
  }
  return {
    deductedCents: recorded ? -recorded.amountCents : 0,
    duplicate: false,
  };
}

function visibleInCountry(countries: string, countryCode: string | null): boolean {
  const list = countries
    .split(",")
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  if (list.length === 0 || list.includes("ALL")) return true;
  if (!countryCode) return false;
  return list.includes(countryCode.toUpperCase());
}

const withdrawalShape = z.object({
  id: z.number(),
  userId: z.number(),
  amountCents: z.number(),
  method: z.string(),
  methodLabel: z.string(),
  details: z.record(z.string(), z.string()),
  status: z.enum(["pending", "approved", "rejected", "awaiting_verification"]),
  adminNote: z.string(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});

function publicWithdrawal(
  row: typeof schema.withdrawals.$inferSelect,
  customLabels?: Map<string, string>,
) {
  let details: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(row.detailsJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      details = Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).map(([k, v]) => [
          k,
          String(v),
        ]),
      );
    }
  } catch {
    details = {};
  }
  return {
    id: row.id,
    userId: row.userId,
    amountCents: row.amountCents,
    method: row.method,
    methodLabel:
      METHODS[row.method]?.label ?? customLabels?.get(row.method) ?? row.method,
    details,
    status: row.status,
    adminNote: row.adminNote,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
  };
}

const signInResponse = z.object({
  // "vpn_blocked" was removed 2026-11-27 (owner order): VPN sign-ups
  // and logins now work, so no sign-in ever returns it.
  status: z.enum(["ok", "blocked", "country_banned", "signups_closed"]),
  token: z.string().nullable(),
  user: userShape.nullable(),
  // No banned-country name/code/flag fields: no country is ever sent
  // to the user's client, even on the country-banned sign-in screen.
});
type SignInResult = z.infer<typeof signInResponse>;

function flagFromCountryCode(code: string | null | undefined): string | null {
  if (!code || code.length !== 2) return null;
  const upper = code.toUpperCase();
  const a = upper.codePointAt(0);
  const b = upper.codePointAt(1);
  if (a == null || b == null) return null;
  return String.fromCodePoint(127397 + a, 127397 + b);
}

async function findBannedCountry(
  db: DB,
  countryCode: string | null,
): Promise<typeof schema.bannedCountries.$inferSelect | null> {
  if (!countryCode) return null;
  const rows = await db
    .select()
    .from(schema.bannedCountries)
    .where(eq(schema.bannedCountries.countryCode, countryCode.toUpperCase()))
    .limit(1);
  return rows[0] ?? null;
}

// ------------------------------------------------------- live chat helpers
//
// One shared public chat (inside Help). Roles: "user", "manager" (a user
// the owner made a chat manager — Manager tick, can also block/unblock)
// and "owner" (the owner replying from the Admin panel — Official TapOne
// tick, stored with user_id -1). A blocked user can still READ the chat,
// just not send.

const chatMessageShape = z.object({
  id: z.number(),
  userId: z.number(),
  role: z.enum(["user", "manager", "owner"]),
  name: z.string(),
  pictureUrl: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
});

// The active send-block for a user, if any. An expired timed block is
// cleared lazily and no longer counts.
async function activeChatBlock(
  db: DB,
  userId: number,
): Promise<typeof schema.chatBlocks.$inferSelect | null> {
  const rows = await db
    .select()
    .from(schema.chatBlocks)
    .where(eq(schema.chatBlocks.userId, userId))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    await db
      .delete(schema.chatBlocks)
      .where(eq(schema.chatBlocks.userId, userId));
    return null;
  }
  return row;
}

const CHAT_BLOCK_DAYS = [1, 7, 30] as const;

// Blocks a user from sending in Live Chat. days must be 1 / 7 / 30 for a
// timed block; null/undefined = permanent. One active block per user —
// blocking again replaces the previous block (new expiry, new blocker).
async function blockChatUser(
  db: DB,
  userId: number,
  blockedBy: number,
  days?: number | null,
): Promise<void> {
  if (days != null && !(CHAT_BLOCK_DAYS as readonly number[]).includes(days))
    throw new Error("Block length must be 1, 7 or 30 days, or permanent.");
  const target = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, userId))
    .limit(1);
  if (!target[0]) throw new Error("That user no longer exists.");
  const expiresAt =
    days != null ? new Date(Date.now() + days * 24 * 60 * 60 * 1000) : null;
  await db
    .insert(schema.chatBlocks)
    .values({ userId, blockedBy, expiresAt, createdAt: new Date() })
    .onConflictDoUpdate({
      target: schema.chatBlocks.userId,
      set: { blockedBy, expiresAt, createdAt: new Date() },
    });
}

// Newest chat messages (oldest first for display) with each sender's
// current name + profile picture, plus the currently-blocked users.
async function loadChatMessages(db: DB, limit = 100) {
  const rows = await db
    .select()
    .from(schema.chatMessages)
    .orderBy(desc(schema.chatMessages.id))
    .limit(limit);
  rows.reverse();
  // #28: only the senders on screen, needed columns — never the
  // whole users table on every chat load.
  const senderIds = [...new Set(rows.map((m) => m.userId).filter((id) => id > 0))];
  const users = senderIds.length
    ? await db
        .select({ id: schema.users.id, name: schema.users.name, pictureUrl: schema.users.pictureUrl })
        .from(schema.users)
        .where(inArray(schema.users.id, senderIds))
    : [];
  const byId = new Map(users.map((u) => [u.id, u]));
  const blocks = await db.select().from(schema.chatBlocks);
  const now = Date.now();
  const blocked = blocks
    .filter((b) => !b.expiresAt || b.expiresAt.getTime() > now)
    .map((b) => ({
      userId: b.userId,
      expiresAt: b.expiresAt ? b.expiresAt.toISOString() : null,
    }));
  return {
    messages: rows.map((m) => {
      const u = m.userId > 0 ? byId.get(m.userId) : undefined;
      return {
        id: m.id,
        userId: m.userId,
        role: m.role,
        name: m.role === "owner" ? "TapOne" : (u?.name ?? "User"),
        pictureUrl: m.role === "owner" ? null : (u?.pictureUrl ?? null),
        body: m.body,
        createdAt: m.createdAt.toISOString(),
      };
    }),
    blocked,
  };
}

// Mask a payout name for the public pre-login Live cashout list:
// keep everything except the last 3 characters, then "***"
// ("elijah123" -> "elijah***"). Names of 3 or fewer characters keep
// only their first character ("Ali" -> "A***", "" -> "***") so the
// avatar initial-letter fallback still has a letter to show.
function maskPayoutName(name: string): string {
  if (!name) return "***";
  if (name.length <= 3) return `${name.slice(0, 1)}***`;
  return `${name.slice(0, -3)}***`;
}

// ------------------------------------------------------------------ Sign-in page games carousel (owner order 2026-12-02)
//
// The landing page's big squirrel picture is replaced by a carousel of
// exactly 7 real games. The owner picks the 7 in Admin from a
// picker that lists Games from EVERY country (Android + iOS),
// not just his own country — and those 7 show to EVERY visitor on the
// sign-in page, whatever country they are in.
//
// That is why picks are SNAPSHOTS, not live feed lookups: when the owner
// picks a game, its title, picture and price are stored as they stood in
// the feed at pick time (the price comes from the game's own feed data —
// the owner never types a price). The public page serves the snapshot, so
// a picked game shows identically to everyone. If a picked game later
// leaves the live feed, its snapshot keeps showing until the owner swaps
// it out in Admin — the picker flags such picks as stale.
//
// The catalogue itself is built by sweeping the Playtime feeds country by
// country. Some partners target per country — a no-country call only
// returns the server's own country — so there is no one-call way to
// list every country's games. The sweep
// runs one slice per Admin picker load plus a 15-minute background
// interval, and persists in settings, so it converges on all countries
// on its own. A NEW game partner row added in Admin joins the sweep
// automatically, because the sweep reuses the same partner selection as
// the signed-in Games tab (listGameFeed) — no code change, no deploy.

// One featured game: title, picture and price as they stood in the feed.
// The price is the game's own feed price (the user's share, exactly as
// the Playtime card shows it) — never typed by hand, never invented.
const manyWaysGameShape = z.object({
  key: z.string(),
  offerId: z.string().nullable(),
  provider: z.string(),
  title: z.string(),
  imageUrl: z.string().nullable(),
  payoutCents: z.number(),
  // Which country's feed the stored price came from (shown in the
  // picker so the owner sees what price he is featuring).
  priceCountry: z.string().nullable(),
});
type ManyWaysGame = z.infer<typeof manyWaysGameShape>;

// A catalogue entry: the game plus every country it was seen in, with
// the price IN EACH of those countries (the same game pays differently
// per country — the first-seen price is only the reference; the Admin
// inventory reads the per-country prices from this map).
const manyWaysCatalogGameShape = manyWaysGameShape.extend({
  countries: z.array(z.string()),
  prices: z.record(z.string(), z.number()),
});
type ManyWaysCatalogGame = z.infer<typeof manyWaysCatalogGameShape>;

function parseManyWaysGames(raw: string | undefined, max = 7): ManyWaysGame[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .map((v) => manyWaysGameShape.safeParse(v))
      .filter((r) => r.success)
      .map((r) => (r as { data: ManyWaysGame }).data)
      .filter((g) => g.title.trim() !== "" && g.payoutCents > 0)
      .slice(0, max);
  } catch {
    return [];
  }
}

function parseManyWaysCatalog(raw: string | undefined): ManyWaysCatalogGame[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .map((v) => manyWaysCatalogGameShape.safeParse(v))
      .filter((r) => r.success)
      .map((r) => (r as { data: ManyWaysCatalogGame }).data)
      .filter((g) => g.title.trim() !== "" && g.payoutCents > 0);
  } catch {
    return [];
  }
}

function manyWaysGamesFrom(settings: Record<string, string>): ManyWaysGame[] {
  return parseManyWaysGames(settings["many_ways_games_json"]);
}

// Top sign-in games (owner order 2026-12-13): the 3 big games at the
// top of the sign-in page are chosen SEPARATELY in Admin from the 7
// carousel games — his own marzi, not forced to be the first 3 of
// the carousel. 1st pick = centre card. Stored in its own setting;
// when none are picked yet, the top falls back to the first 3
// carousel games so nothing breaks.
function topSignInGamesFrom(settings: Record<string, string>): ManyWaysGame[] {
  return parseManyWaysGames(settings["top_signin_games_json"], 3);
}

// One game, several identities: the same game can sit in the Top-3
// picks and the carousel picks under different keys (permanent
// snapshot vs feed snapshot) — title and picture still match, so
// all three count as "the same game" (owner fix #20, 2026-12-16:
// top-3 aur carousel mein same game do baar na dikhe).
function manyWaysIdentityKeys(g: ManyWaysGame): string[] {
  const keys = [`key:${g.key}`, `title:${g.title.trim().toLowerCase()}`];
  if (g.imageUrl) keys.push(`img:${g.imageUrl}`);
  return keys;
}

// Dedupe a game list against itself and an exclusion set (the
// Top-3 games), keeping order and stopping at `limit`. Used so the
// carousel never repeats a game already shown in the top-3 hero.
function dedupeManyWaysGames(
  pool: ManyWaysGame[],
  exclude: ManyWaysGame[],
  limit: number,
): ManyWaysGame[] {
  const seen = new Set<string>();
  for (const g of exclude)
    for (const k of manyWaysIdentityKeys(g)) seen.add(k);
  const out: ManyWaysGame[] = [];
  for (const g of pool) {
    const keys = manyWaysIdentityKeys(g);
    if (keys.some((k) => seen.has(k))) continue;
    for (const k of keys) seen.add(k);
    out.push(g);
    if (out.length >= limit) break;
  }
  return out;
}

function manyWaysCatalogFrom(settings: Record<string, string>): ManyWaysCatalogGame[] {
  return parseManyWaysCatalog(settings["many_ways_catalog_json"]);
}

// Sign-in page selection (owner fix #22, 2026-12-17): the hero is
// ALWAYS exactly 3 games and the carousel ALWAYS exactly 7, with
// no game in both. Before this, duplicate top-3 picks (the same
// game under two keys) or fewer than 3 picks left the hero with
// 2 cards and the centre-big layout broke. Now the hero backfills
// in order — owner's top picks first (1st pick stays the centre
// card), then the carousel picks/feed, then the permanent
// catalogue — deduped by key/title/image throughout, and the
// carousel fills to 7 from its own picks/feed first, then the
// same catalogue, excluding whatever the hero took. The permanent
// catalogue alone holds 13 unique games, so 3 + 7 distinct games
// exist even with no picks and an empty feed. Card size, glide
// and look are untouched — this only decides which games show.
function selectSignInGames(
  topPool: ManyWaysGame[],
  carouselPool: ManyWaysGame[],
  backfillPool: ManyWaysGame[],
): { games: ManyWaysGame[]; topGames: ManyWaysGame[] } {
  const topGames = dedupeManyWaysGames(
    [...topPool, ...carouselPool, ...backfillPool],
    [],
    3,
  );
  const games = dedupeManyWaysGames(
    [...carouselPool, ...backfillPool],
    topGames,
    7,
  );
  return { games, topGames };
}

// Permanent saved games (owner order 2026-12-14): these stay in BOTH
// Admin pickers forever, even if their offerwall is removed. Removing
// a game from Top-3/Top-7 picks never deletes it here. Prices are the
// exact amounts on the owner's PubScale wall / current live picks.
const PERMANENT_GAMES: ManyWaysCatalogGame[] = [
  ["Free My Cat",3660,"https://play-lh.googleusercontent.com/bZiroAvqInw8o73II9vEIjNsbbaACaDp0Q9f0Tl54ejkxExT0yqdcZhjkyTeqW4FJlDyc485ZiczQxk2Urh1Gw=w512-h512"],
  ["Clumsy Arrow",1970,"https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/ff/72/22/ff72221b-ddb6-2ce8-c47e-4f31f358970c/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg"],
  ["Match Duel: Fruit",7640,"https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/5c/9f/b4/5c9fb4cf-1695-4cac-c47a-d265bcb82797/AppIcon-0-0-1x_U007ephone-0-1-85-220.png/512x512bb.jpg"],
  ["Grab A Toy",17400,"https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/44/8b/c0/448bc008-1e98-3928-07e9-3db35bf81870/AppIcon-0-0-1x_U007emarketing-0-7-0-85-220.png/512x512bb.jpg"],
  ["Monopoly Go!",15000,"https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/68/49/c4/6849c467-92ce-7ef6-1adf-69bf7498c8e9/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg"],
  ["Tiktok install",200,"https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/7e/8b/cb/7e8bcba5-8ac4-49f1-9935-652ef16899e1/TikTok_AppIcon26-0-0-1x_U007epad-0-1-0-85-220.png/512x512bb.jpg"],
  ["Warpath: Ace",8500,"https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/0b/6d/01/0b6d019e-66d4-8c1e-924a-bb2ce397a586/AppIcon-0-0-1x_U007emarketing-0-11-0-85-220.png/512x512bb.jpg"],
  ["Cat Smash: Home Wreaker",3420,"https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/5c/df/e6/5cdfe62f-404d-40a7-b9f5-b30fa4552165/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg"],
  ["Boom Forts",8017,"https://play-lh.googleusercontent.com/7Aa2DO1CHxFzAQ0ZU3-NQXyPAK_hTRl3Uei2SEjJkzWsrxsz_b1LfKsOH3rntUS3Yi3H9YfRape5BQ3IRMCwpw=w512-h512"],
  ["Hole Pool: All People",1012,"https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/c8/4d/eb/c84deb11-7d32-ea61-e0d5-b477d47c8fe1/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg"],
  ["Rise of Kingdoms",29419,"https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/d6/d6/00/d6d600a7-86a5-65bb-7816-a83af02b324a/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg"],
  ["MONOPOLY GO!",11902,"https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/68/49/c4/6849c467-92ce-7ef6-1adf-69bf7498c8e9/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg"],
  ["BEAST GO",12228,"https://is1-ssl.mzstatic.com/image/thumb/Purple221/v4/a0/d0/e1/a0d0e1e9-0bcc-e1ef-762a-b9c8a8d1f680/AppIcon-0-0-1x_U007emarketing-0-8-0-85-220.png/512x512bb.jpg"],
  ["Egg Defense",3764,"https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/51/e6/80/51e680e8-f4c2-a9bd-3f3e-3e6a8ea812ed/AppIcon-1x_U007emarketing-0-8-0-85-220-0.png/512x512bb.jpg"],
].map(([title,payoutCents,imageUrl])=>({key:`permanent:${title}`,offerId:null,provider:"PubScale",title:title as string,imageUrl:imageUrl as string,payoutCents:payoutCents as number,priceCountry:null,countries:[],prices:{}}));

// Merge permanent games + the owner's current picks (exact snapshots)
// into the persisted catalogue. Idempotent; never touches picks, so
// the sign-in page is unchanged until the owner chooses differently.
async function ensurePermanentGames(db: DB): Promise<ManyWaysCatalogGame[]> {
  const settings = await getSettings(db);
  const catalog = manyWaysCatalogFrom(settings);
  const byKey = new Map(catalog.map(g=>[g.key,g]));
  let changed=false;
  for (const g of PERMANENT_GAMES) if(!byKey.has(g.key)){byKey.set(g.key,g);changed=true;}
  const savedKeys=new Set<string>(JSON.parse(settings["saved_game_keys_json"]??"[]"));
  for (const pick of [...manyWaysGamesFrom(settings),...topSignInGamesFrom(settings)]){
    if(!savedKeys.has(pick.key)){savedKeys.add(pick.key);changed=true;}
    if(!byKey.has(pick.key)){byKey.set(pick.key,{...pick,countries:[],prices:{}});changed=true;}
  }
  if(changed) await saveSetting(db,"saved_game_keys_json",JSON.stringify([...savedKeys]));
  const merged=[...PERMANENT_GAMES.map(g=>byKey.get(g.key)!),...[...byKey.values()].filter(g=>!g.key.startsWith("permanent:"))];
  if(changed) await saveSetting(db,"many_ways_catalog_json",JSON.stringify(merged));
  return merged;
}

function manyWaysCatalogCursorFrom(settings: Record<string, string>): number {
  const n = Number.parseInt(settings["many_ways_catalog_cursor"] ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

// Stable identity for one game across countries and devices: the
// partner's own offer id when the feed carries one,
// else provider + title + picture. The feed's own `key` cannot be used —
// it carries the per-call list index, so the same game in two countries
// would look like two different games.
function manyWaysGameKey(item: SurveyFeedItem): string {
  if (item.offerId) return `${item.provider}:${item.offerId}`;
  return `${item.provider}:${item.title ?? ""}:${item.imageUrl ?? ""}`;
}

function manyWaysFromFeedItem(item: SurveyFeedItem, priceCountry: string | null): ManyWaysGame | null {
  const title = (item.title ?? "").trim();
  if (!title || !item.imageUrl || item.payoutCents <= 0) return null;
  return {
    key: manyWaysGameKey(item),
    offerId: item.offerId,
    provider: item.provider,
    title,
    imageUrl: item.imageUrl,
    payoutCents: item.payoutCents,
    priceCountry,
  };
}

// A stand-in user for feed calls that have no signed-in user: the feed
// adapters need a country, and some partners only return clickUrls when
// a userId is passed. The id is a stable per-country number so
// a per-user cache never mixes two countries' feeds.
function guestUserForCountry(countryCode: string | null): UserRow {
  let h = 0;
  for (const ch of countryCode ?? "") h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return {
    id: 900000 + (h % 90000),
    userCode: "tapone-picker",
    offerToken: null,
    countryCode,
    ip: null,
  } as unknown as UserRow;
}

// The live Playtime feed for ONE country + device — the same partner
// selection as the signed-in Games tab (listGameFeed), only with the
// guest user instead of a signed-in one. A game partner row added in
// Admin later joins this automatically.
async function manyWaysFeedForCountry(
  db: DB,
  settings: Record<string, string>,
  countryCode: string | null,
  device: "android" | "iphone",
): Promise<SurveyFeedItem[]> {
  const sharePct = settingInt(settings, "user_share_pct") || 70;
  // GemiAd's placement id is the path segment of its wall URL in
  // Admin → Content (gemiwall.com/<placementId>/{user_id}). It is
  // public, never a secret.
  const wallRows = await db
    .select()
    .from(schema.contentItems)
    .where(
      and(
        eq(schema.contentItems.kind, "offerwall"),
        eq(schema.contentItems.active, 1),
      ),
    );
  const gemiadWall = wallRows.find((r) =>
    partnerKeyOf(r.provider, r.title).includes("gemiad"),
  );
  const gemiadPlacementId =
    gemiadWall?.url.match(/gemiwall\.com\/([A-Za-z0-9]+)/)?.[1] ?? "";
  // PubScale's App ID is the app_id query param of its wall URL in
  // Admin → Content (wow.pubscale.com?app_id=…). It is public,
  // never a secret.
  const pubscaleWall = wallRows.find((r) =>
    partnerKeyOf(r.provider, r.title).includes("pubscale"),
  );
  const pubscaleAppId =
    pubscaleWall?.url.match(/[?&]app_id=([0-9]+)/)?.[1] ?? "";
  const feedCtx: PartnerFeedCtx = {
    sharePct,
    theoremReachSecret: settings["theoremreach_secret"] ?? "",
    gemiadApiKey: settings["gemiad_secret_key"] ?? "",
    gemiadPlacementId,
    pubscalePubKey: settings["pubscale_pub_key"] ?? "",
    pubscaleAppId,
    device,
    userAgent: "",
  };
  const rows = await db
    .select()
    .from(schema.contentItems)
    .where(
      and(
        eq(schema.contentItems.kind, "game"),
        eq(schema.contentItems.active, 1),
      ),
    )
    .orderBy(schema.contentItems.sortOrder, desc(schema.contentItems.id));
  const guest = guestUserForCountry(countryCode);
  const seenPartners = new Set<string>();
  const partners = rows.filter((r) => {
    // A dedicated adapter (GemiAd) needs no Items feed URL — the
    // wall's own API is the feed. Every other game partner lists
    // only with a feed URL saved.
    const k = partnerKeyOf(r.provider, r.title);
    if (!r.feedUrl && !hasDedicatedGameAdapter(k)) return false;
    if (countryCode && !visibleInCountry(r.countries, countryCode)) return false;
    if (seenPartners.has(k)) return false;
    seenPartners.add(k);
    return true;
  });
  const perPartner = await Promise.all(
    partners.map((partnerRow) => gameFeedForPartner(partnerRow, guest, feedCtx)),
  );
  return dedupeFeedGamesByName(perPartner.flat());
}

// The visitor's own-country feed, both devices merged — the DEFAULT
// carousel before the owner picks 7 (any 7 games).
async function manyWaysFeedForVisitor(
  db: DB,
  settings: Record<string, string>,
  countryCode: string | null,
): Promise<ManyWaysGame[]> {
  const [android, iphone] = await Promise.all([
    manyWaysFeedForCountry(db, settings, countryCode, "android").catch(() => [] as SurveyFeedItem[]),
    manyWaysFeedForCountry(db, settings, countryCode, "iphone").catch(() => [] as SurveyFeedItem[]),
  ]);
  const seen = new Set<string>();
  const out: ManyWaysGame[] = [];
  for (const item of [...android, ...iphone]) {
    const game = manyWaysFromFeedItem(item, countryCode);
    if (!game || seen.has(game.key)) continue;
    seen.add(game.key);
    out.push(game);
  }
  return out;
}

// Merge feed items for one country into the persisted catalogue:
// first-seen price wins (with its country recorded); later sightings
// only add their country to the entry's list.
//
// BATCHED version: merge several (items, country) batches with ONE
// read + ONE save of the whole catalogue JSON. The old per-call merge
// re-parsed and re-saved the catalogue (hundreds of KB) for every
// feed call in a sweep slice — 48 times per slice — which kept the
// single-threaded Bun server busy and stalled Admin + the site
// (owner-reported 2026-12-04: Inventory/Inbox/Live Chat slow to open,
// website late right after). Same merge rules, just one round-trip.
async function manyWaysMergeCatalogBatch(
  db: DB,
  batches: { items: SurveyFeedItem[]; countryCode: string }[],
): Promise<ManyWaysCatalogGame[]> {
  const settings = await getSettings(db);
  const catalog = manyWaysCatalogFrom(settings);
  const byKey = new Map(catalog.map((g) => [g.key, g]));
  for (const { items, countryCode } of batches) {
    for (const item of items) {
      const game = manyWaysFromFeedItem(item, countryCode);
      if (!game) continue;
      const existing = byKey.get(game.key);
      if (existing) {
        if (!existing.countries.includes(countryCode))
          existing.countries = [...existing.countries, countryCode].sort();
        // The price IN this country (first-seen reference price never moves).
        existing.prices = { ...existing.prices, [countryCode]: game.payoutCents };
      } else {
        byKey.set(game.key, {
          ...game,
          countries: [countryCode],
          prices: { [countryCode]: game.payoutCents },
        });
      }
    }
  }
  const merged = [...byKey.values()];
  await saveSetting(db, "many_ways_catalog_json", JSON.stringify(merged));
  await saveSetting(db, "many_ways_catalog_at", new Date().toISOString());
  return merged;
}

async function manyWaysMergeCatalog(
  db: DB,
  items: SurveyFeedItem[],
  countryCode: string,
): Promise<ManyWaysCatalogGame[]> {
  return manyWaysMergeCatalogBatch(db, [{ items, countryCode }]);
}

const MANY_WAYS_SWEEP_SLICE = 24;
const MANY_WAYS_SWEEP_INTERVAL_MS = 15 * 60 * 1000;
let manyWaysSweepRunning = false;
let manyWaysSweepTimer: ReturnType<typeof setInterval> | null = null;

// One sweep slice: the next 24 countries (both devices), merged into
// the catalogue. Runs in the background — a slice is at most 48 feed
// calls, fetched 12 at a time so the 120/min partner limit is never
// hit, and a dead feed only skips its country (fetchFeedJson returns
// null; the slice still persists what it got).
async function manyWaysRefreshSlice(db: DB): Promise<void> {
  if (manyWaysSweepRunning) return;
  manyWaysSweepRunning = true;
  try {
    const settings = await getSettings(db);
    const countries = Object.keys(COUNTRY_MAIN_CURRENCY).sort();
    if (countries.length === 0) return;
    let cursor = manyWaysCatalogCursorFrom(settings) % countries.length;
    const slice: string[] = [];
    for (let i = 0; i < MANY_WAYS_SWEEP_SLICE; i++) {
      const cc = countries[(cursor + i) % countries.length];
      if (cc) slice.push(cc);
    }
    cursor = (cursor + MANY_WAYS_SWEEP_SLICE) % countries.length;
    await saveSetting(db, "many_ways_catalog_cursor", String(cursor));
    for (let i = 0; i < slice.length; i += 12) {
      const batch = slice.slice(i, i + 12);
      const jobs: { country: string; items: Promise<SurveyFeedItem[]> }[] = [];
      for (const country of batch) {
        for (const device of ["android", "iphone"] as const) {
          jobs.push({
            country,
            items: manyWaysFeedForCountry(db, settings, country, device).catch(
              () => [] as SurveyFeedItem[],
            ),
          });
        }
      }
      const results = await Promise.all(jobs.map((j) => j.items));
      // One merge per chunk, not one per feed call (see
      // manyWaysMergeCatalogBatch): 48 re-parses + re-saves of the
      // whole catalogue per slice used to stall the server.
      const batches: { items: SurveyFeedItem[]; countryCode: string }[] = [];
      for (let k = 0; k < jobs.length; k++) {
        const job = jobs[k];
        const items = results[k];
        if (job && items) batches.push({ items, countryCode: job.country });
      }
      if (batches.length > 0) await manyWaysMergeCatalogBatch(db, batches);
    }
    // Follow the live setup: a partner removed in Admin drops out of
    // the catalogue (and the inventory) on its own.
    await manyWaysPruneCatalog(db, "game", "many_ways_catalog_json");
  } catch {
    // The sweep is best-effort background work — never break the Admin call.
  } finally {
    manyWaysSweepRunning = false;
  }
}

function manyWaysStartSweepTimer(db: DB): void {
  if (manyWaysSweepTimer) return;
  try {
    manyWaysSweepTimer = setInterval(() => {
      void manyWaysRefreshSlice(db);
      void manyWaysRefreshSurveyCatalog(db);
      void manyWaysRefreshTheoremReachInventory(db);
    }, MANY_WAYS_SWEEP_INTERVAL_MS);
    (manyWaysSweepTimer as unknown as { unref?: () => void }).unref?.();
  } catch {
    manyWaysSweepTimer = null;
  }
}

// First ever picker open: seed the catalogue synchronously with the two
// countries that matter most — the owner's own (PK) and the largest
// catalogue (US) — so the picker is usable at once while the sweep
// covers the rest in the background.
async function manyWaysSeedCatalog(
  db: DB,
  settings: Record<string, string>,
): Promise<ManyWaysCatalogGame[]> {
  for (const country of ["PK", "US"]) {
    for (const device of ["android", "iphone"] as const) {
      const items = await manyWaysFeedForCountry(db, settings, country, device).catch(
        () => [] as SurveyFeedItem[],
      );
      await manyWaysMergeCatalog(db, items, country);
    }
  }
  return manyWaysCatalogFrom(await getSettings(db));
}

// Drop catalogue entries whose partner no longer has a live feed row in
// Admin (owner order 2026-12-02, item 7 clarification): removing an
// offerwall removes its games/surveys from the inventory on their own;
// adding one brings them back on the next sweep. Picks are snapshots
// and are NEVER pruned here — the owner swaps those himself.
async function manyWaysPruneCatalog(
  db: DB,
  kind: "game" | "survey",
  catalogKey: string,
): Promise<void> {
  const rows = await db
    .select()
    .from(schema.contentItems)
    .where(
      and(
        eq(schema.contentItems.kind, kind),
        eq(schema.contentItems.active, 1),
      ),
    );
  // A row with a dedicated adapter (e.g. GemiAd's Offers API) has no
  // feed URL but IS a live feed — count it, or the sweep prunes its
  // games from the catalogue on every pass (audit fix 2026-12-07, M1).
  const liveProviders = new Set(
    rows
      .filter(
        (r) =>
          r.feedUrl ||
          hasDedicatedGameAdapter(partnerKeyOf(r.provider, r.title)),
      )
      .map((r) => r.provider || r.title),
  );
  const settings = await getSettings(db);
  const catalog = parseManyWaysCatalog(settings[catalogKey]);
  const savedKeys = new Set<string>(JSON.parse(settings["saved_game_keys_json"] ?? "[]"));
  const kept = catalog.filter((g) => g.key.startsWith("permanent:") || savedKeys.has(g.key) || liveProviders.has(g.provider));
  if (kept.length !== catalog.length)
    await saveSetting(db, catalogKey, JSON.stringify(kept));
}

// --- Survey catalogue (Admin inventory, owner order 2026-12-02 item 7)
//
// Same shape as the games catalogue. Only sources with an enumerable
// per-country feed land here:
//   - a generic survey row WITH a feed URL: its feed is fetched once
//     and stamped onto every country the row covers (the feed itself
//     is country-agnostic);
//   - CPX: its dedicated adapter needs only the app_id from the row's
//     URL, so it enumerates too.
//   - TheoremReach: NOT enumerable as individual survey rows — but it
//     IS enumerable as per-country AGGREGATES (see
//     manyWaysRefreshTheoremReachInventory): GET /countries seeds the
//     country list and GET /all_surveys per country gives the project
//     count + total payout per country, stored as aggregates only.
//     `aggregate: true` marks that path; the per-user Surveys tab list
//     still comes from the dedicated adapter, untouched.
// NOT enumerable, and recorded as such in the inventory instead of
// faked:
//   - any survey row with no feed URL saved.
function surveySourceKind(row: typeof schema.contentItems.$inferSelect): {
  enumerable: boolean;
  reason: string | null;
  // True when the source feeds the inventory through per-country
  // aggregates instead of individual survey rows (TheoremReach).
  aggregate: boolean;
} {
  const key = partnerKeyOf(row.provider, row.title);
  if (key.includes("theoremreach") || key.includes("theorem reach"))
    return {
      enumerable: false,
      reason:
        "No per-country feed available — TheoremReach surveys open through the TheoremReach wall link; TapOne has no per-country survey list for them.",
      aggregate: true,
    };
  if (!row.feedUrl)
    return {
      enumerable: false,
      reason:
        "No per-country feed available — no feed URL is saved for this partner in Admin → Content.",
      aggregate: false,
    };
  return { enumerable: true, reason: null, aggregate: false };
}

async function manyWaysRefreshSurveyCatalog(db: DB): Promise<void> {
  try {
    const settings = await getSettings(db);
    const sharePct = settingInt(settings, "user_share_pct") || 70;
    const rows = await db
      .select()
      .from(schema.contentItems)
      .where(
        and(
          eq(schema.contentItems.kind, "survey"),
          eq(schema.contentItems.active, 1),
        ),
      )
      .orderBy(schema.contentItems.sortOrder, desc(schema.contentItems.id));
    const feedCtx: PartnerFeedCtx = {
      sharePct,
      theoremReachSecret: settings["theoremreach_secret"] ?? "",
      device: "android",
      userAgent: "",
    };
    const guest = guestUserForCountry(null);
    const catalog = manyWaysCatalogFrom(settings);
    const byKey = new Map(catalog.map((g) => [g.key, g]));
    const allCountries = Object.keys(COUNTRY_MAIN_CURRENCY).sort();
    for (const row of rows) {
      if (!surveySourceKind(row).enumerable) continue;
      const items = await surveyFeedForPartner(row, guest, feedCtx).catch(
        () => [] as SurveyFeedItem[],
      );
      const covered =
        row.countries === "ALL"
          ? allCountries
          : row.countries
              .split(",")
              .map((c) => c.trim().toUpperCase())
              .filter((c) => c !== "");
      for (const item of items) {
        const game = manyWaysFromFeedItem(item, null);
        if (!game) continue;
        const existing = byKey.get(game.key);
        if (existing) {
          for (const cc of covered) {
            if (!existing.countries.includes(cc))
              existing.countries = [...existing.countries, cc].sort();
            existing.prices = { ...existing.prices, [cc]: game.payoutCents };
          }
        } else {
          const prices: Record<string, number> = {};
          for (const cc of covered) prices[cc] = game.payoutCents;
          byKey.set(game.key, {
            ...game,
            priceCountry: null,
            countries: [...covered].sort(),
            prices,
          });
        }
      }
    }
    await saveSetting(
      db,
      "surveys_catalog_json",
      JSON.stringify([...byKey.values()]),
    );
    await saveSetting(db, "surveys_catalog_at", new Date().toISOString());
    await manyWaysPruneCatalog(db, "survey", "surveys_catalog_json");
  } catch {
    // Best-effort background work — never break the Admin call.
  }
}

// --- TheoremReach per-country survey inventory (Admin inventory,
// owner order 2026-12-03)
//
// TheoremReach's Publisher API (theoremreach.com/docs/surveys_api)
// has two endpoints the per-user Surveys tab never uses:
//   GET /api/publishers/v1/countries?api_key=… — [{id, name, code}]
//     (id = numeric country_id, code = alpha-2; 55 countries live,
//     Pakistan id 157, US id 1 — verified 2026-12-03);
//   GET /api/publishers/v1/all_surveys?api_key=…&country_id=X
//     &all_surveys=true — the whole per-country PROJECT list
//     (capped at 100 without the flag; US alone is 37,332 projects).
// Both calls are signed exactly like the per-user Surveys API, with
// theoremReachSignature (HMAC-SHA1 over the raw binary digest).
//
// What is stored: ONLY the aggregate per country — alpha-2 code,
// country name, TheoremReach country id, survey count and the
// USER-SHARE total in cents (user_share_pct read fresh, default 70,
// same per-survey rounding as mapFeedSurvey). Individual survey rows
// are NEVER stored: the US alone would be 37,332 rows per refresh.
// Every seeded country lists in Admin even with 0 surveys, so the
// owner sees all 55 country names from the first seed.
//
// The numbers are the per-country PROJECT catalogue, not the
// per-user matched list: one user only matches a fraction of a
// country's projects. The Admin UI shows counts + totals per
// country; it must never present the catalogue total as what one
// user can earn. The per-user matched list stays in the Surveys tab
// (theoremReachSurveys), untouched by this sweep.
//
// Sweep: background slices, same pattern as the games sweep. One
// slice covers 10 countries, fetched 5 at a time; progress (cursor
// into the seeded country list) persists in settings, so the sweep
// resumes where it stopped and never blocks a request. The timer
// (15 min) and every Admin inventory open each advance one slice;
// a full pass is 6 slices. At the start of each pass the country
// list is re-fetched so new TheoremReach countries join on their
// own. A country's fetch failing keeps its old aggregate — never a
// fake zero. Removing the TheoremReach row in Admin stops the sweep
// and hides its inventory on its own.
const THEOREMREACH_INVENTORY_SLICE = 10;
const THEOREMREACH_INVENTORY_CONCURRENCY = 5;
const THEOREMREACH_INVENTORY_FETCH_TIMEOUT_MS = 60_000;
let theoremReachInventoryRunning = false;

const theoremReachInventoryCountryShape = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  code: z.string(),
});
type TheoremReachInventoryCountry = z.infer<
  typeof theoremReachInventoryCountryShape
>;

const theoremReachInventoryAggregateShape = z.object({
  countryId: z.number().int().positive(),
  countryCode: z.string(),
  countryName: z.string(),
  count: z.number().int().nonnegative(),
  totalCents: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
type TheoremReachInventoryAggregate = z.infer<
  typeof theoremReachInventoryAggregateShape
>;

function parseTheoremReachInventoryCountries(
  raw: string | undefined,
): TheoremReachInventoryCountry[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .map((v) => theoremReachInventoryCountryShape.safeParse(v))
      .filter((r) => r.success)
      .map((r) => (r as { data: TheoremReachInventoryCountry }).data)
      .filter((c) => /^[A-Z]{2}$/.test(c.code) && c.name.trim() !== "");
  } catch {
    return [];
  }
}

function parseTheoremReachInventory(
  raw: string | undefined,
): TheoremReachInventoryAggregate[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value
      .map((v) => theoremReachInventoryAggregateShape.safeParse(v))
      .filter((r) => r.success)
      .map((r) => (r as { data: TheoremReachInventoryAggregate }).data)
      .filter((a) => /^[A-Z]{2}$/.test(a.countryCode));
  } catch {
    return [];
  }
}

function theoremReachInventoryCursorFrom(
  settings: Record<string, string>,
): number {
  const n = Number.parseInt(
    settings["theoremreach_inventory_cursor"] ?? "",
    10,
  );
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

// Same logging discipline as fetchFeedJson — host + status + the
// API's own error text only. Never the URL (it carries the API key
// and the signature) and never any header/key. The 8s timeout of
// fetchFeedJson would abort a big all_surveys call (the US alone
// took ~15s live), so this fetch has its own 60s timeout.
async function theoremReachFetchJson(
  url: string,
): Promise<unknown | null> {
  let host = "feed";
  try {
    host = new URL(url).host;
  } catch {
    // keep the fallback
  }
  try {
    const res = await safeFetch(
      url,
      { headers: { accept: "application/json" } },
      {
        timeoutMs: THEOREMREACH_INVENTORY_FETCH_TIMEOUT_MS,
        // all_surveys for a big country is legitimately several
        // MB; 25 MiB bounds memory without cutting real answers.
        maxBytes: 25 * 1024 * 1024,
      },
    );
    if (!res.ok) {
      console.warn(
        `[feed] ${host} HTTP ${res.status}${res.text ? `: ${res.text.slice(0, 200)}` : ""}`,
      );
      return null;
    }
    return res.json();
  } catch (err) {
    console.warn(
      `[feed] ${host} request failed: ${err instanceof Error ? err.message : "unknown error"}`,
    );
    return null;
  }
}

async function theoremReachFetchCountries(
  secret: string,
  apiKey: string,
): Promise<TheoremReachInventoryCountry[] | null> {
  const base =
    `https://api.theoremreach.com/api/publishers/v1/countries` +
    `?api_key=${encodeURIComponent(apiKey)}`;
  const hash = await theoremReachSignature(secret, base);
  const json = await theoremReachFetchJson(`${base}&hash=${hash}`);
  if (json == null) return null;
  const list = Array.isArray(json)
    ? json
    : (() => {
        const rec = feedRecord(json);
        if (!rec) return null;
        for (const k of ["countries", "data", "results"]) {
          const v = rec[k];
          if (Array.isArray(v)) return v;
        }
        return null;
      })();
  if (!list) return null;
  const parsed = list
    .map((v) => theoremReachInventoryCountryShape.safeParse(v))
    .filter((r) => r.success)
    .map((r) => (r as { data: TheoremReachInventoryCountry }).data)
    .filter((c) => /^[A-Z]{2}$/.test(c.code) && c.name.trim() !== "");
  return parsed.length > 0 ? parsed : null;
}

// One country's aggregate: count + user-share total, with the same
// per-survey rounding as mapFeedSurvey (gross cents from cpi, then
// the user's share, minimum 1 cent). Only surveys with a positive
// payout count — a zero-payout project is not an available survey.
// Returns null when the call fails, so the caller keeps the old
// aggregate for that country.
async function theoremReachFetchCountryAggregate(
  secret: string,
  apiKey: string,
  countryId: number,
  sharePct: number,
): Promise<{ count: number; totalCents: number } | null> {
  const base =
    `https://api.theoremreach.com/api/publishers/v1/all_surveys` +
    `?api_key=${encodeURIComponent(apiKey)}&country_id=${countryId}&all_surveys=true`;
  const hash = await theoremReachSignature(secret, base);
  const json = await theoremReachFetchJson(`${base}&hash=${hash}`);
  if (json == null) return null;
  const list = feedList(json);
  if (!list) return null;
  let count = 0;
  let totalCents = 0;
  for (const raw of list) {
    const rec = feedRecord(raw);
    if (!rec) continue;
    const dollars = feedNum(rec, ["cpi", "payout", "reward", "amount", "price"]);
    if (dollars == null) continue;
    const grossCents = Math.round(dollars * 100);
    if (grossCents <= 0) continue;
    count += 1;
    totalCents += Math.max(1, Math.round((grossCents * sharePct) / 100));
  }
  return { count, totalCents };
}

async function manyWaysRefreshTheoremReachInventory(db: DB): Promise<void> {
  if (theoremReachInventoryRunning) return;
  theoremReachInventoryRunning = true;
  try {
    const settings = await getSettings(db);
    const secret = settings["theoremreach_secret"] ?? "";
    if (!secret) return;
    const rows = await db
      .select()
      .from(schema.contentItems)
      .where(
        and(
          eq(schema.contentItems.kind, "survey"),
          eq(schema.contentItems.active, 1),
        ),
      );
    const row = rows.find((r) => {
      const key = partnerKeyOf(r.provider, r.title);
      return key.includes("theoremreach") || key.includes("theorem reach");
    });
    if (!row) return;
    let apiKey = "";
    try {
      apiKey = new URL(row.url).searchParams.get("api_key") ?? "";
    } catch {
      apiKey = "";
    }
    if (!apiKey) return;
    const sharePct = settingInt(settings, "user_share_pct") || 70;
    let countries = parseTheoremReachInventoryCountries(
      settings["theoremreach_inventory_countries_json"],
    );
    let inventory = parseTheoremReachInventory(
      settings["theoremreach_inventory_json"],
    );
    let cursor = theoremReachInventoryCursorFrom(settings);
    if (countries.length > 0) cursor %= countries.length;
    // Start of a pass (or first ever run): refresh the country list
    // so new TheoremReach countries join on their own. On failure the
    // old list stays — unless nothing was ever seeded, in which case
    // there is nothing to sweep yet and the next tick retries.
    if (countries.length === 0 || cursor === 0) {
      const fresh = await theoremReachFetchCountries(secret, apiKey);
      if (fresh && fresh.length > 0) {
        countries = fresh;
        await saveSetting(
          db,
          "theoremreach_inventory_countries_json",
          JSON.stringify(countries),
        );
        const kept = new Map(inventory.map((a) => [a.countryCode, a]));
        const now = new Date().toISOString();
        inventory = countries.map(
          (c) =>
            kept.get(c.code) ?? {
              countryId: c.id,
              countryCode: c.code,
              countryName: c.name,
              count: 0,
              totalCents: 0,
              updatedAt: now,
            },
        );
        await saveSetting(
          db,
          "theoremreach_inventory_json",
          JSON.stringify(inventory),
        );
      } else if (countries.length === 0) {
        return;
      }
    }
    if (countries.length === 0) return;
    cursor %= countries.length;
    const slice: TheoremReachInventoryCountry[] = [];
    for (let i = 0; i < THEOREMREACH_INVENTORY_SLICE; i++) {
      const c = countries[(cursor + i) % countries.length];
      if (c) slice.push(c);
    }
    const nextCursor =
      (cursor + THEOREMREACH_INVENTORY_SLICE) % countries.length;
    for (
      let i = 0;
      i < slice.length;
      i += THEOREMREACH_INVENTORY_CONCURRENCY
    ) {
      const batch = slice.slice(i, i + THEOREMREACH_INVENTORY_CONCURRENCY);
      const results = await Promise.all(
        batch.map((c) =>
          theoremReachFetchCountryAggregate(
            secret,
            apiKey,
            c.id,
            sharePct,
          ).catch(() => null),
        ),
      );
      const now = new Date().toISOString();
      for (let k = 0; k < batch.length; k++) {
        const res = results[k];
        const c = batch[k];
        if (!res || !c) continue;
        const next = {
          countryId: c.id,
          countryCode: c.code,
          countryName: c.name,
          count: res.count,
          totalCents: res.totalCents,
          updatedAt: now,
        };
        const idx = inventory.findIndex((a) => a.countryCode === c.code);
        if (idx >= 0) inventory[idx] = next;
        else inventory.push(next);
      }
    }
    await saveSetting(
      db,
      "theoremreach_inventory_json",
      JSON.stringify(inventory),
    );
    await saveSetting(
      db,
      "theoremreach_inventory_cursor",
      String(nextCursor),
    );
    if (nextCursor === 0)
      await saveSetting(
        db,
        "theoremreach_inventory_at",
        new Date().toISOString(),
      );
  } catch {
    // Best-effort background work — never break the Admin call.
  } finally {
    theoremReachInventoryRunning = false;
  }
}

/**
 * Name-based dedupe for the Games tab (owner order 2026-12-07):
 * the same game from two walls has different tracking URLs, so the
 * old URL-only dedupe let it show twice. Two feed games with the
 * same normalized title are one game — keep the higher-payout copy
 * (proposed to the owner; confirmation still pending — see the
 * patch notes). The first-seen order is kept otherwise.
 */
function normalizeGameTitle(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function dedupeFeedGamesByName(items: SurveyFeedItem[]): SurveyFeedItem[] {
  const byName = new Map<string, SurveyFeedItem>();
  const order: string[] = [];
  for (const item of items) {
    const name = normalizeGameTitle(item.title ?? item.provider);
    const existing = byName.get(name);
    if (!existing) {
      byName.set(name, item);
      order.push(name);
      continue;
    }
    if (item.payoutCents > existing.payoutCents) byName.set(name, item);
  }
  return order
    .map((n) => byName.get(n))
    .filter((s): s is SurveyFeedItem => s !== undefined);
}

// ------------------------------------------------------------------ actions

// ------------------------------------------------------- Click Ads
//
// Click Ads (owner order 2026-12-12, replaces the old video-ad
// section): the user taps "Click Ad", an Adsterra pop-under opens
// the advertiser in a new tab, and the user must stay away for
// 10 seconds. Returning after 10+ seconds credits 50% of the
// gross value ($0.001 at the default $0.002 gross); returning
// sooner credits nothing. The ad never opens on its own — only
// on the button tap (the client injects the pop-under script
// only on that tap and removes it when the click finishes).
//
// LIMIT (owner order 2026-12-14): at most 10 COMPLETED clicks
// per user per rolling 24-hour window — counted by account, so
// each user gets their own 10 ads a day. Only credited clicks
// count. The IP is still recorded on each click for audit.
//
// Money is SUB-CENT: at the default $0.002 gross the user share
// is $0.001 per click, which cannot live in integer balance
// cents. Clicks therefore accumulate in MILLICENTS on
// click_ad_clicks, and whole cents move into the balance only
// once 1,000 millicents have accumulated
// (users.click_ads_paid_cents is the high-water mark). The
// section shows the true accumulated amount (3 decimals); the
// balance moves in whole cents. No History rows are SHOWN
// (sub-cent rows would confuse users into thinking each click
// pays $0.01); a whole-cent payout writes one internal
// click_ads ledger row, excluded from History, so the cent
// counts toward weekly check-in and Daily Contest (#35).
//
// Idempotency: startClickAd mints a pending session row;
// completeClickAd flips it pending -> credited in one guarded
// UPDATE — a refresh, a double tap or a replayed request can
// never credit the same click twice. A completion claimed less
// than 10s after the session was minted flips it to "rejected"
// instead (terminal, no credit): coming back early ends that
// click, and the user clicks again for a fresh one.
const CLICK_ADS_USER_SHARE_PCT = 50;
const CLICK_ADS_MIN_SECONDS = 10;
// Audit #30 (owner order 2026-12-17): staying on the ad is
// mandatory. The client measures how long the TapOne tab was
// hidden/blurred (the ad tab in front) and reports it as
// stayedAwayMs; credit requires a full 10 seconds away, not
// merely 10 seconds elapsed while TapOne stayed visible.
// Pending sessions also expire: completing one older than
// this is refused, so a minted session cannot be banked and
// cashed later.
const CLICK_ADS_SESSION_TTL_MS = 5 * 60_000;
// Daily cap (owner order 2026-12-14): at most this many
// completed Click Ads clicks per user per rolling 24 hours.
const CLICK_ADS_PER_USER_PER_DAY = 10;
const CLICK_ADS_WINDOW_MS = 24 * 3_600_000;
// Audit #41: the per-account cap alone let one connection farm
// Click Ads through many accounts. A per-IP ceiling bounds that
// without punishing shared connections: mobile carriers in
// Pakistan put many real users behind one IP (CGNAT), so the
// ceiling is deliberately generous — 100 credited clicks per
// rolling 24h per IP, i.e. ten accounts' full daily allowance
// from one connection. A single account still stops at its own
// 10 (owner rule). No device ID exists to cap on; the recorded
// mint IP is the connection identity available.
const CLICK_ADS_PER_IP_PER_DAY = 100;

function clickAdsGrossMillicentsFrom(settings: Record<string, string>): number {
  const n = settingInt(settings, "click_ads_gross_millicents");
  // A missing, zero or negative value falls back to the $0.002
  // default — 0 in the DB means "rewards off" only when the owner
  // saves 0 explicitly through Admin, which stores "0" and this
  // helper must NOT override. settingInt returns 0 for both
  // missing and "0", so tell them apart by reading the raw value.
  const raw = (settings["click_ads_gross_millicents"] ?? "").trim();
  if (raw === "") return 200;
  return Number.isFinite(n) && n >= 0 ? n : 200;
}

// The connection IP recorded on each click, threaded through ctx by
// the standalone server (server.ts reads the forwarded headers /
// socket address). Falls back to a per-account bucket when the
// runtime provides no IP, so the cap degrades to per-user rather
// than one global bucket for everybody.
function clickAdsIpFromCtx(ctx: Ctx, userId: number): string {
  const ip = (ctx as { clientIp?: unknown }).clientIp;
  if (typeof ip === "string" && ip.trim() !== "")
    return ip.trim().slice(0, 64);
  return `user:${userId}`;
}

async function clickAdsTotals(
  db: DB,
  userId: number,
): Promise<{ clicksCompleted: number; earnedMillicents: number }> {
  const rows = await db
    .select({
      count: sql<number>`count(*)`,
      total: sql<number>`coalesce(sum(${schema.clickAdClicks.userMillicents}), 0)`,
    })
    .from(schema.clickAdClicks)
    .where(
      and(
        eq(schema.clickAdClicks.userId, userId),
        eq(schema.clickAdClicks.status, "credited"),
      ),
    );
  const row = rows[0];
  return {
    clicksCompleted: Number(row?.count ?? 0),
    earnedMillicents: Number(row?.total ?? 0),
  };
}

// Daily user cap (owner order 2026-12-14): at most
// CLICK_ADS_PER_USER_PER_DAY completed clicks per user per
// rolling 24-hour window. Only CREDITED clicks count — a
// pending or rejected session does not use a slot. Returns how
// many the user still has today and, when none are left, the
// moment the next slot frees up (oldest credited click in the
// window + 24 hours).
async function getClickAdsDailyUsage(
  db: DB,
  userId: number,
): Promise<{ remaining: number; resetAtMs: number | null }> {
  const windowStart = new Date(Date.now() - CLICK_ADS_WINDOW_MS);
  const rows = await db
    .select({ creditedAt: schema.clickAdClicks.creditedAt })
    .from(schema.clickAdClicks)
    .where(
      and(
        eq(schema.clickAdClicks.userId, userId),
        eq(schema.clickAdClicks.status, "credited"),
        gte(schema.clickAdClicks.creditedAt, windowStart),
      ),
    )
    .orderBy(asc(schema.clickAdClicks.creditedAt));
  const count = rows.length;
  const remaining = Math.max(0, CLICK_ADS_PER_USER_PER_DAY - count);
  const resetAtMs =
    remaining === 0 && rows[0]?.creditedAt
      ? rows[0].creditedAt.getTime() + CLICK_ADS_WINDOW_MS
      : null;
  return { remaining, resetAtMs };
}

// Whole-cent payout (audit #41): claim + ledger + balance move
// in ONE db.batch, chained on changes() from the compare-and-swap
// marker claim. Before, the marker (click_ads_paid_cents) was
// claimed in its own write and the money paid in a later batch —
// a crash between the two left the marker advanced with no cent
// paid, and the cent was lost for good. Now a crash rolls the
// whole batch back, the cent stays due, and the next completion
// (or simply opening the section, via getClickAdsStatus/Stats)
// pays it. Concurrent completions: exactly one claim wins each
// cent; losers' batches change nothing and they re-read.
async function settleClickAdsCents(db: DB, userId: number): Promise<number> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const fresh = await db
      .select({ paid: schema.users.clickAdsPaidCents })
      .from(schema.users)
      .where(eq(schema.users.id, userId));
    const paidBefore = fresh[0]?.paid ?? 0;
    const after = await clickAdsTotals(db, userId);
    const newPaidTotal = Math.floor(after.earnedMillicents / 1000);
    const dueCents = newPaidTotal - paidBefore;
    if (dueCents <= 0) return 0;
    const txnId = `clickads-${userId}-${newPaidTotal}`;
    await db.batch([
      db.run(sql`
        UPDATE users SET click_ads_paid_cents = ${newPaidTotal}
        WHERE id = ${userId} AND click_ads_paid_cents = ${paidBefore}`),
      db.run(sql`
        INSERT INTO postbacks (txn_id, network, user_id, payout, credited_cents, status, raw_json, offer_title, kind, created_at)
        SELECT ${txnId}, 'click_ads', ${userId}, ${dueCents / 100}, ${dueCents}, 'credited',
               ${JSON.stringify({ clicks: after.clicksCompleted, earnedMillicents: after.earnedMillicents })},
               'Click Ads', 'offer', ${Date.now()}
        WHERE changes() = 1`),
      db.run(sql`
        INSERT INTO transactions (user_id, kind, amount_cents, note, ref_id, created_at)
        SELECT ${userId}, 'click_ads', ${dueCents}, 'Click Ads', ${newPaidTotal}, ${Date.now()}
        WHERE changes() = 1`),
      db.run(sql`
        UPDATE users
        SET balance_cents = balance_cents + ${dueCents},
            total_earned_cents = total_earned_cents + ${dueCents}
        WHERE id = ${userId} AND changes() = 1`),
    ] as never);
    // The txn row existing is exactly "this claim won" (txn_id
    // is unique and carries the paid total it settled).
    const won = await db
      .select({ txnId: schema.postbacks.txnId })
      .from(schema.postbacks)
      .where(eq(schema.postbacks.txnId, txnId))
      .limit(1);
    if (won.length === 1) {
      await checkLevelUps(db, userId);
      await syncWeeklyCheckin(db, userId);
      return dueCents;
    }
    // A concurrent completion claimed this cent; loop re-reads
    // and pays only any remainder a later click added.
  }
  return 0;
}

// ------------------------------------------------------- route words
//
// Owner-changeable route words (owner order 2026-12-12): the Admin
// panel opens at /#/<admin word> (default "ahmee" — anyone can guess
// "admin", so the old guessable admin route no longer opens anything) and
// the promoter panel at /#/<panel word> (default "panel"). The owner
// can change both words himself in Admin → Settings → Route words;
// the old word stops working the moment the new one is saved. The
// words live in settings and are NEVER sent to the public client
// (fix 2026-12-16): checkRouteWord only confirms a word the visitor
// already typed, and only an authenticated admin can read/change
// the current words.
const ROUTE_WORD_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
// Hash routes the site already owns — a route word may never take one
// of these, or it would shadow a real page.
const RESERVED_ROUTE_WORDS = new Set(["app", "terms", "privacy"]);

function validRouteWord(raw: string): string | null {
  const word = raw.trim().toLowerCase();
  if (!ROUTE_WORD_RE.test(word)) return null;
  if (RESERVED_ROUTE_WORDS.has(word)) return null;
  return word;
}

function routeWordsFrom(settings: Record<string, string>): {
  adminRouteWord: string;
  panelRouteWord: string;
} {
  const adminRouteWord =
    validRouteWord(settings["admin_route_word"] ?? "") ?? "ahmee";
  let panelRouteWord =
    validRouteWord(settings["panel_route_word"] ?? "") ?? "panel";
  // The two words must never collide; if a hand-edited setting made
  // them equal, the panel falls back to its default word.
  if (panelRouteWord === adminRouteWord)
    panelRouteWord = adminRouteWord === "panel" ? "promoter" : "panel";
  return { adminRouteWord, panelRouteWord };
}

// Fix #32: persist the effective words into settings the first
// time they are needed (fresh install, or a hand-edited invalid /
// colliding value). The seed words above exist only so a brand-new
// site has a working Admin link the owner can open once and then
// change in Admin → Settings → Route words — randomising them
// here would lock the owner out of his own panel. Best-effort: a
// failed write still returns the effective words for this check.
async function ensureRouteWords(
  db: DB,
  settings: Record<string, string>,
): Promise<{ adminRouteWord: string; panelRouteWord: string }> {
  const words = routeWordsFrom(settings);
  try {
    if (settings["admin_route_word"] !== words.adminRouteWord)
      await saveSetting(db, "admin_route_word", words.adminRouteWord);
    if (settings["panel_route_word"] !== words.panelRouteWord)
      await saveSetting(db, "panel_route_word", words.panelRouteWord);
  } catch { /* effective words still serve this request */ }
  return words;
}

// ----------------------------------------------------- health link
//
// Real health check (fix #58, owner order 2026-12-16): before this,
// /health fell through to the SPA shell, so it answered 200 HTML
// even when the database was broken — nobody could tell the site
// was down. Now the standalone server answers /<health word> with a
// real check (database readable + website files present): 200 JSON
// when healthy, 503 when not. The end word is generated once
// (health-<random>, fresh audit #25 — never a guessable default)
// and is the owner's to change in Admin → Settings → Health
// link; the old word stops answering the moment a new one is
// saved. The word
// is only ever read by an authenticated admin — it is not sent to
// the public client.
const RESERVED_HEALTH_WORDS = new Set([
  "app",
  "terms",
  "privacy",
  "actions",
  "assets",
  "blobs",
  "click-ads-frame",
  "admin-backup",
  "admin-restore",
  "admin-csv",
  "admin-audit-log",
  "partner-callback",
  "partner-open",
  "theoremreach-callback",
  "pubscale-callback",
  "pubscale-chargeback",
  "index",
  "sitemap",
  "robots",
  "favicon",
]);

function validHealthWord(raw: string): string | null {
  const word = raw.trim().toLowerCase();
  if (!ROUTE_WORD_RE.test(word)) return null;
  if (RESERVED_HEALTH_WORDS.has(word)) return null;
  return word;
}

function healthWordFrom(settings: Record<string, string>): string {
  return validHealthWord(settings["health_link_word"] ?? "") ?? "health";
}

// Fresh audit #25: the health word is generated once into
// settings (health-<12 hex>) instead of defaulting to the
// guessable "health" — anyone could otherwise open the health
// page and watch the database/website status. INSERT … ON
// CONFLICT DO NOTHING + re-read keeps one word even if the
// standalone server generated its own candidate at the same
// moment. A word the owner deliberately saved (even "health")
// is kept as-is; the Admin card warns while it stays guessable.
// An invalid hand-edited value falls back to "health" exactly
// like the server, so Admin and server never disagree.
async function ensureHealthWord(
  db: DB,
  settings: Record<string, string>,
): Promise<string> {
  if (settings["health_link_word"] !== undefined)
    return healthWordFrom(settings);
  const generated = `health-${randomBytes(6).toString("hex")}`;
  try {
    await db
      .insert(schema.settings)
      .values({ key: "health_link_word", value: generated })
      .onConflictDoNothing();
    const rows = await db
      .select()
      .from(schema.settings)
      .where(eq(schema.settings.key, "health_link_word"))
      .limit(1);
    return validHealthWord(rows[0]?.value ?? "") ?? generated;
  } catch {
    return "health";
  }
}

// ---------------------------------------------------- promoter panels
//
// Promoter Panels (owner order 2026-12-12): statistics panels the
// owner creates in Admin for users who bring many invites. See
// schema.ts (promoterPanels). Commission rules are UNCHANGED — this
// feature only READS the existing affiliate_earning records (8% of
// an invitee's first approved withdrawal, 5% of every later one).
// Day/month buckets are UTC, same as the contests.
const PROMOTER_PANEL_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
// Verified against when the panel ID does not exist, so a wrong ID
// takes the same time as a wrong password (no ID guessing by timing).
const PROMOTER_DUMMY_HASH = `scrypt$v1$${"00".repeat(16)}$${"00".repeat(64)}`;

type PromoterPanelRow = typeof schema.promoterPanels.$inferSelect;

const promoterInviteeBaseShape = z.object({
  name: z.string(),
  countryName: z.string().nullable(),
  flagEmoji: z.string().nullable(),
  joinedAt: z.string(),
  totalEarnedCents: z.number(),
  withdrawalCount: z.number(),
  withdrawalCents: z.number(),
  valid: z.boolean(),
});

const promoterLevel2Shape = promoterInviteeBaseShape.extend({
  // Owner clarification 2026-12-12: each level-2 row explicitly
  // names WHO invited them (the direct invitee), not only implied
  // by grouping. Name only — never email or Offer Token.
  invitedByName: z.string(),
});

const promoterDashboardShape = z.object({
  promoterName: z.string(),
  loginId: z.string(),
  stats: z.object({
    totalCommissionCents: z.number(),
    monthCommissionCents: z.number(),
    todayCommissionCents: z.number(),
    totalInvites: z.number(),
    validInvites: z.number(),
    joinedToday: z.number(),
    joinedThisMonth: z.number(),
    inviteesTotalEarnedCents: z.number(),
    inviteesWithdrawalCount: z.number(),
    inviteesWithdrawalCents: z.number(),
  }),
  invitees: z.array(
    promoterInviteeBaseShape.extend({
      commissionCents: z.number(),
      // How many people THIS invitee invited (owner clarification
      // 2026-12-12) — shown on the row itself, before expanding.
      invitesCount: z.number(),
      // The direct invitee's OWN invitees: shown for information
      // only — never counted in stats, never any commission.
      invites: z.array(promoterLevel2Shape),
    }),
  ),
});

type PromoterDashboard = z.infer<typeof promoterDashboardShape>;

/** Approved-withdrawal totals per user: count, amount, valid flag. */
async function approvedWithdrawalTotals(
  db: DB,
  userIds: number[],
): Promise<Map<number, { count: number; cents: number }>> {
  const out = new Map<number, { count: number; cents: number }>();
  if (userIds.length === 0) return out;
  const rows = await db
    .select({
      userId: schema.withdrawals.userId,
      count: sql<number>`count(*)`,
      cents: sql<number>`coalesce(sum(${schema.withdrawals.amountCents}), 0)`,
    })
    .from(schema.withdrawals)
    .where(
      and(
        eq(schema.withdrawals.status, "approved"),
        inArray(schema.withdrawals.userId, userIds),
      ),
    )
    .groupBy(schema.withdrawals.userId);
  for (const r of rows)
    out.set(r.userId, { count: Number(r.count), cents: Number(r.cents) });
  return out;
}

function promoterInviteeView(
  u: Pick<UserRow, "id" | "name" | "countryName" | "flagEmoji" | "createdAt" | "totalEarnedCents">,
  withdrawals: Map<number, { count: number; cents: number }>,
) {
  const w = withdrawals.get(u.id) ?? { count: 0, cents: 0 };
  return {
    name: u.name,
    countryName: u.countryName ?? null,
    flagEmoji: u.flagEmoji ?? null,
    joinedAt: u.createdAt.toISOString(),
    totalEarnedCents: u.totalEarnedCents,
    withdrawalCount: w.count,
    withdrawalCents: w.cents,
    // Valid = first approved withdrawal taken (same scene as
    // Invite Friends / Affiliate Contest).
    valid: w.count > 0,
  };
}

/**
 * One promoter's full panel data. Reads ONLY that promoter's invite
 * tree: names, countries, earnings, withdrawals — never emails,
 * never Offer Tokens, never balances. Level-2 invitees (the direct
 * invitees' own invitees) are included for display but excluded
 * from every statistic.
 */
async function promoterPanelDashboard(
  db: DB,
  panel: PromoterPanelRow,
  owner: UserRow,
): Promise<PromoterDashboard> {
  // #28: needed columns only — a promoter with lakhs of invitees
  // must not drag every user column (hashes, tokens) into memory.
  const direct = await db
    .select({
        id: schema.users.id,
        name: schema.users.name,
        countryName: schema.users.countryName,
        flagEmoji: schema.users.flagEmoji,
        createdAt: schema.users.createdAt,
        totalEarnedCents: schema.users.totalEarnedCents,
        referredById: schema.users.referredById,
      })
    .from(schema.users)
    .where(eq(schema.users.referredById, owner.id))
    .orderBy(desc(schema.users.id));
  const directIds = direct.map((u) => u.id);
  const level2 =
    directIds.length > 0
      ? await db
          .select({
        id: schema.users.id,
        name: schema.users.name,
        countryName: schema.users.countryName,
        flagEmoji: schema.users.flagEmoji,
        createdAt: schema.users.createdAt,
        totalEarnedCents: schema.users.totalEarnedCents,
        referredById: schema.users.referredById,
      })
          .from(schema.users)
          .where(inArray(schema.users.referredById, directIds))
          .orderBy(desc(schema.users.id))
      : [];
  const withdrawals = await approvedWithdrawalTotals(db, [
    ...directIds,
    ...level2.map((u) => u.id),
  ]);

  // Commission: real affiliate_earning transactions + manual
  // "affiliate_cents" adjustments (the same total Invite Friends
  // shows). Today/month are UTC buckets.
  const now = new Date();
  const todayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const monthStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  );
  const commissionSince = async (since: Date): Promise<number> => {
    const tx = await db
      .select({
        total: sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
      })
      .from(schema.transactions)
      .where(
        and(
          eq(schema.transactions.userId, owner.id),
          eq(schema.transactions.kind, "affiliate_earning"),
          gte(schema.transactions.createdAt, since),
        ),
      );
    const adj = await db
      .select({
        total: sql<number>`coalesce(sum(${schema.adminAdjustments.deltaCents}), 0)`,
      })
      .from(schema.adminAdjustments)
      .where(
        and(
          eq(schema.adminAdjustments.userId, owner.id),
          eq(schema.adminAdjustments.kind, "affiliate_cents"),
          gte(schema.adminAdjustments.createdAt, since),
        ),
      );
    return Number(tx[0]?.total ?? 0) + Number(adj[0]?.total ?? 0);
  };
  const perInvitee = new Map<number, number>();
  const commissionRows = await db
    .select({
      refId: schema.transactions.refId,
      total: sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
    })
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.userId, owner.id),
        eq(schema.transactions.kind, "affiliate_earning"),
      ),
    )
    .groupBy(schema.transactions.refId);
  for (const r of commissionRows)
    if (r.refId != null) perInvitee.set(r.refId, Number(r.total));

  const level2ByParent = new Map<number, typeof level2>();
  for (const u of level2) {
    if (u.referredById == null) continue;
    const list = level2ByParent.get(u.referredById) ?? [];
    list.push(u);
    level2ByParent.set(u.referredById, list);
  }

  const invitees = direct.map((u) => {
    const theirInvites = level2ByParent.get(u.id) ?? [];
    return {
      ...promoterInviteeView(u, withdrawals),
      commissionCents: perInvitee.get(u.id) ?? 0,
      invitesCount: theirInvites.length,
      invites: theirInvites.map((v) => ({
        ...promoterInviteeView(v, withdrawals),
        invitedByName: u.name,
      })),
    };
  });

  return {
    promoterName: owner.name,
    loginId: panel.loginId,
    stats: {
      totalCommissionCents: await affiliateEarnedTotalCents(db, owner.id),
      monthCommissionCents: await commissionSince(monthStart),
      todayCommissionCents: await commissionSince(todayStart),
      totalInvites: direct.length,
      validInvites: invitees.filter((i) => i.valid).length,
      joinedToday: direct.filter((u) => u.createdAt >= todayStart).length,
      joinedThisMonth: direct.filter((u) => u.createdAt >= monthStart)
        .length,
      inviteesTotalEarnedCents: direct.reduce(
        (sum, u) => sum + u.totalEarnedCents,
        0,
      ),
      inviteesWithdrawalCount: invitees.reduce(
        (sum, i) => sum + i.withdrawalCount,
        0,
      ),
      inviteesWithdrawalCents: invitees.reduce(
        (sum, i) => sum + i.withdrawalCents,
        0,
      ),
    },
    invitees,
  };
}

/** Resolves a panel session token to its panel + owner user. */
async function requirePromoterPanel(
  db: DB,
  panelToken: string,
): Promise<{ panel: PromoterPanelRow; owner: UserRow }> {
  const sessions = await db
    .select()
    .from(schema.promoterPanelSessions)
    .where(eq(schema.promoterPanelSessions.token, panelToken))
    .limit(1);
  const session = sessions[0];
  if (
    !session ||
    Date.now() - session.createdAt.getTime() > PROMOTER_PANEL_SESSION_MS
  )
    throw new Error("Please sign in to your panel again.");
  const panels = await db
    .select()
    .from(schema.promoterPanels)
    .where(eq(schema.promoterPanels.id, session.panelId))
    .limit(1);
  const panel = panels[0];
  if (!panel) throw new Error("Please sign in to your panel again.");
  // Suspended panel (owner fix #42): even a session that somehow
  // survived the suspend (race) stops working at once.
  if (panel.suspended === 1)
    throw new Error("This promoter panel is suspended.");
  const owners = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.id, panel.userId))
    .limit(1);
  const owner = owners[0];
  if (!owner) throw new Error("Please sign in to your panel again.");
  return { panel, owner };
}

export const Actions = {
  getPublicHome: defineAction({
    description:
      "Public landing data: Google client id, featured games, priced items for all three sections (offerwalls, surveys, games), section counts, recent approved payouts (names masked, profile pictures, country flags; no method, no time).",
    request: z.object({}),
    response: z.object({
      googleClientId: z.string(),
      featuredGames: z.array(contentShape),
      offerwalls: z.array(contentShape),
      surveys: z.array(contentShape),
      games: z.array(contentShape),
      counts: z.object({
        offerwalls: z.number(),
        surveys: z.number(),
        games: z.number(),
      }),
      minWithdrawCents: z.number(),
      // "Sign ups in the past 24 hours" on the sign-in card (owner
      // order 2026-12-02): the REAL count of verified signups in the
      // last 24 hours — null when the Admin toggle is OFF, so the
      // client shows nothing at all.
      signupCount24h: z.number().nullable(),
      // New signups emergency switch (owner fix #41): false only
      // while the owner has signups OFF in Admin → Settings, so the
      // sign-in card can say new signups are paused. Existing users
      // can still sign in either way.
      signupsEnabled: z.boolean(),
      socialLinks: z.array(
        z.object({
          platform: z.string(),
          label: z.string(),
          url: z.string(),
          imageUrl: z.string(),
          // 1 = the owner shows this link in the Redeem Code section;
          // 0 = hidden there (the public footer still lists every link
          // that has a URL, as before).
          active: z.number(),
        }),
      ),
      // Site Controls (Admin → Site Controls): which dashboard
      // sections show, what they are called, and the owner's custom
      // menu links. Public by design — it only says which sections
      // are visible, and users see that anyway.
      siteControls: siteControlsShape,
      // Live cashout (pre-login): masked name + amount + the user's
      // current profile picture, plus the user's country flag badge on
      // the avatar. No method, no time — the client shows nothing else.
      recentPayouts: z.array(
        z.object({
          name: z.string(),
          amountCents: z.number(),
          pictureUrl: z.string().nullable(),
          flagEmoji: z.string().nullable(),
          // Letter avatar for email-signup users with no photo (owner
          // order 2026-12-01): letter + colour index only, never the
          // raw email. Google users get null here.
          letterAvatar: z.object({ letter: z.string(), colorIndex: z.number() }).nullable(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const items = await db
        .select()
        .from(schema.contentItems)
        .where(eq(schema.contentItems.active, 1));
      const payouts = await db
        .select({
          amountCents: schema.withdrawals.amountCents,
          name: schema.users.name,
          pictureUrl: schema.users.pictureUrl,
          flagEmoji: schema.users.flagEmoji,
          countryCode: schema.users.countryCode,
          // Server-side only, for the letter avatar (never returned raw).
          loginMethod: schema.users.loginMethod,
          email: schema.users.email,
        })
        .from(schema.withdrawals)
        .innerJoin(schema.users, eq(schema.withdrawals.userId, schema.users.id))
        .where(eq(schema.withdrawals.status, "approved"))
        .orderBy(desc(schema.withdrawals.id))
        .limit(4);
      // "Sign ups in the past 24 hours" (owner order 2026-12-02):
      // counted live from the DB on every page load — only VERIFIED
      // signups (emailVerified = 1) created in the last 24 hours.
      // Google accounts are verified by default; an email signup that
      // never entered its code is NOT a user and never counts. When
      // the Admin toggle is OFF the count is null and the client
      // shows nothing at all.
      const signupCount24h = showSignupCount24hFrom(settings)
        ? (
          await db
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(
              and(
                eq(schema.users.emailVerified, 1),
                gte(schema.users.createdAt, new Date(Date.now() - 24 * 60 * 60 * 1000)),
              ),
            )
        ).length
        : null;
      // Public counts + featured games (#69): content rows are
      // PARTNER rows, not inventory — counting rows by kind said
      // "2 offerwalls / 1 survey / 1 game" while three walls are
      // live and the saved games catalogue holds real games, and
      // featured was empty whenever no row carried the flag. Counts
      // now say what is really there, never invented: offerwalls =
      // distinct active partners, surveys = the largest real
      // per-country TheoremReach survey count on record (falling
      // back to distinct survey partners before any inventory
      // sweep), games = unique saved games (permanent catalogue +
      // feed catalogue + the owner's picks, deduped).
      const partnerKeys = new Set(items.map((i) => partnerKeyOf(i.provider, i.title)).filter(Boolean));
      const surveyPartnerKeys = new Set(
        items.filter((i) => i.kind === "survey").map((i) => partnerKeyOf(i.provider, i.title)).filter(Boolean),
      );
      const inventory = parseTheoremReachInventory(settings["theoremreach_inventory_json"]);
      const inventorySurveys = inventory.reduce((m, a) => Math.max(m, a.count), 0);
      const savedGames = dedupeManyWaysGames(
        [
          ...topSignInGamesFrom(settings),
          ...manyWaysGamesFrom(settings),
          ...PERMANENT_GAMES,
          ...manyWaysCatalogFrom(settings),
        ],
        [],
        500,
      );
      const savedGameContent = savedGames.map((g, idx) => ({
        id: -(idx + 1),
        kind: "game" as const,
        showIn: "games" as const,
        title: g.title,
        provider: g.provider,
        description: "",
        rewardCents: g.payoutCents,
        url: "",
        imageUrl: g.imageUrl,
        badge: null,
        platform: "android",
        milestones: [],
        countries: "",
        featured: true,
        active: true,
        sortOrder: idx,
        createdAt: new Date(0).toISOString(),
      }));
      const featuredRows = items
        .filter((i) => i.kind === "game" && i.featured === 1)
        .sort((a, b) => a.sortOrder - b.sortOrder || b.id - a.id)
        .map(publicContent);
      const gameRows = items
        .filter((i) => i.kind === "game")
        .sort((a, b) => a.sortOrder - b.sortOrder || b.id - a.id)
        .map(publicContent);
      const gameRowTitles = new Set(gameRows.map((g) => g.title.trim().toLowerCase()));
      return {
        googleClientId: settings["google_client_id"] ?? "",
        featuredGames: (featuredRows.length > 0 ? featuredRows : savedGameContent).slice(0, 7),
        offerwalls: items
          .filter((i) => i.kind === "offerwall")
          .sort((a, b) => a.sortOrder - b.sortOrder || b.id - a.id)
          .slice(0, 6)
          .map(publicContent),
        surveys: items
          .filter((i) => i.kind === "survey")
          .sort((a, b) => a.sortOrder - b.sortOrder || b.id - a.id)
          .slice(0, 6)
          .map(publicContent),
        games: [
          ...gameRows,
          ...savedGameContent.filter((g) => !gameRowTitles.has(g.title.trim().toLowerCase())),
        ].slice(0, 6),
        counts: {
          offerwalls: partnerKeys.size,
          surveys: Math.max(inventorySurveys, surveyPartnerKeys.size),
          games: Math.max(savedGames.length, gameRows.length),
        },
        minWithdrawCents: settingInt(settings, "min_withdraw_cents"),
        signupCount24h,
        signupsEnabled: signupsEnabledFrom(settings),
        socialLinks: socialLinksFrom(settings),
        siteControls: parseSiteControls(settings),
        recentPayouts: payouts.map((p) => ({
          name: maskPayoutName(p.name.split(" ")[0] ?? p.name),
          amountCents: p.amountCents,
          pictureUrl: p.pictureUrl ?? null,
          flagEmoji: p.flagEmoji ?? flagFromCountryCode(p.countryCode),
          letterAvatar: letterAvatarFor({ email: p.email, loginMethod: p.loginMethod, pictureUrl: p.pictureUrl }),
        })),
      };
    },
  }),

  // Sign-in page games carousel (owner order
  // 2026-12-02): exactly 7 real games. When the owner has
  // picked 7 in Admin, those snapshots show to EVERY visitor,
  // whatever country they are in. Before he picks, any 7 games
  // games for the visitor's own country show (same live feed as the
  // signed-in Games tab, both devices merged). Prices are the game's
  // own feed price — never typed, never invented. Amounts are USD.
  getManyWaysGames: defineAction({
    description:
      "The 7 games for the sign-in page games carousel: the owner's Admin picks (the same 7 for every visitor) or, before he picks, any 7 live Games for the visitor's country. Each carries its real picture and its real feed price in USD.",
    request: z.object({
      countryCode: z.string().trim().max(2).optional(),
      ip: z.string().trim().max(64).optional(),
    }),
    response: z.object({
      games: z.array(manyWaysGameShape),
      topGames: z.array(manyWaysGameShape),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const picks = manyWaysGamesFrom(settings);
      const topPicks = topSignInGamesFrom(settings);
      // Hero exactly 3, carousel exactly 7, never the same game in
      // both (fixes #20 + #22): with no top picks the hero falls
      // back to the first carousel games; duplicate or short picks
      // backfill from the carousel pool, then the permanent
      // catalogue. Owner 2026-12-17: Top 7 means exactly 7 — no
      // extra games, card size/glide/look unchanged.
      const backfill = [...PERMANENT_GAMES, ...manyWaysCatalogFrom(settings)];
      if (picks.length > 0) {
        const chosen = picks.slice(0, 7);
        return selectSignInGames(
          topPicks.length > 0 ? topPicks : chosen,
          chosen,
          backfill,
        );
      }
      // Client-sent countryCode/ip are ignored (fix #3): the feed
      // country comes from the server-observed request IP only.
      const cc = (await lookupGeoForRequest(ctx, { vpnCheck: false }))
        .countryCode;
      const feed = await manyWaysFeedForVisitor(db, settings, cc);
      // Same selection on the feed fallback — and even an empty
      // feed (partner down, no games for the country) still shows
      // exactly 3 + 7 from the owner's top picks and the permanent
      // catalogue instead of an empty hero/carousel.
      return selectSignInGames(
        topPicks.length > 0 ? topPicks : feed,
        feed,
        backfill,
      );
    },
  }),

    getLiveCompletions: defineAction({ description: "Public latest-completed feed (Live Cashout): the newest credited offer/survey/game completions from every user, newest first. Only the newest 4 ever show, rolling — each new completion pushes the oldest off the list. No login needed. Only first names, profile pictures and country flags are returned — never email, IP, country names or account IDs. Email-signup users with no photo may also carry a letterAvatar { letter, colorIndex } — computed server-side from the email; the raw email is never returned.", request: z.object({}), response: z.object({ items: z.array(z.object({ id: z.number(), userName: z.string(), userPictureUrl: z.string().nullable(), flagEmoji: z.string().nullable(), letterAvatar: z.object({ letter: z.string(), colorIndex: z.number() }).nullable(), network: z.string(), title: z.string(), imageUrl: z.string().nullable(), kind: z.enum(["offer", "survey"]), creditedCents: z.number(), createdAt: z.string() })) }), async handler(ctx) { const db = ctx.db<typeof schema>(); const rows = await db.select().from(schema.postbacks).where(and(eq(schema.postbacks.status, "credited"), gt(schema.postbacks.creditedCents, 0))).orderBy(desc(schema.postbacks.id)).limit(100); const userIds = [...new Set(rows.map((r) => r.userId).filter((id): id is number => id != null))]; const users = userIds.length ? await db.select().from(schema.users).where(inArray(schema.users.id, userIds)) : []; const byId = new Map(users.map((u) => [u.id, u])); const walls = await db.select().from(schema.contentItems); return { items: rows.filter((r) => isLiveNetwork(r.network, walls)).map((r) => { const u = r.userId != null ? byId.get(r.userId) : undefined; const stored = offerInfoFromRaw(r.rawJson); const wall = wallFor(r.network, walls); return { id: r.id, userName: (u?.name ?? "TapOne user").split(" ")[0] ?? "TapOne user", userPictureUrl: u?.pictureUrl ?? null, flagEmoji: u?.flagEmoji ?? flagFromCountryCode(u?.countryCode) ?? null, letterAvatar: letterAvatarFor(u ?? { email: "", loginMethod: "google", pictureUrl: null }), network: r.network, title: r.offerTitle ?? stored.title ?? wall?.title ?? wall?.provider ?? r.network, imageUrl: r.offerImageUrl ?? stored.imageUrl ?? wall?.imageUrl ?? null, kind: isSurveyNetwork(r.network) ? ("survey" as const) : ("offer" as const), creditedCents: r.creditedCents, createdAt: r.createdAt.toISOString() }; }).slice(0, 4) }; }, }),  getTopEarners: defineAction({ description: "Public Top 100 earners: the 100 users with the highest lifetime earnings, ranked by total earned, each with picture, first name, country flag, total earning and total cashout (approved withdrawals only). Contest prizes count toward lifetime earnings, like any other earning, so a prize can move a user up this board. No login needed; no email, IP, country names or account IDs are ever returned. Email-signup users with no photo may also carry a letterAvatar { letter, colorIndex } — computed server-side from the email; the raw email is never returned.", request: z.object({}), response: z.object({ items: z.array(z.object({ rank: z.number(), name: z.string(), pictureUrl: z.string().nullable(), flagEmoji: z.string().nullable(), letterAvatar: z.object({ letter: z.string(), colorIndex: z.number() }).nullable(), totalEarnedCents: z.number(), totalCashoutCents: z.number() })) }), async handler(ctx) { const db = ctx.db<typeof schema>(); const top = await db.select().from(schema.users).where(gt(schema.users.totalEarnedCents, 0)).orderBy(desc(schema.users.totalEarnedCents)).limit(100); const ids = top.map((u) => u.id); const paid = ids.length ? await db.select().from(schema.withdrawals).where(and(inArray(schema.withdrawals.userId, ids), eq(schema.withdrawals.status, "approved"))) : []; const cashout = new Map<number, number>(); for (const w of paid) cashout.set(w.userId, (cashout.get(w.userId) ?? 0) + w.amountCents); return { items: top.map((u, i) => ({ rank: i + 1, name: u.name.split(" ")[0] ?? u.name, pictureUrl: u.pictureUrl ?? null, flagEmoji: u.flagEmoji ?? flagFromCountryCode(u.countryCode), letterAvatar: letterAvatarFor(u), totalEarnedCents: u.totalEarnedCents, totalCashoutCents: cashout.get(u.id) ?? 0 })) }; }, }),  detectNetwork: defineAction({
    description:
      "Detects the caller's IP, country, flag, VPN suspicion and whether new signups from that country are banned (no account needed).",
    request: z.object({ ip: z.string().max(64).optional() }),
    response: z.object({
      ip: z.string().nullable(),
      countryCode: z.string().nullable(),
      countryName: z.string().nullable(),
      flagEmoji: z.string().nullable(),
      vpnSuspected: z.boolean(),
      countryBanned: z.boolean(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const geo = await lookupGeoForRequest(ctx);
      const banned = await findBannedCountry(db, geo.countryCode);
      return {
        ip: geo.ip,
        countryCode: geo.countryCode,
        countryName: geo.countryName,
        flagEmoji: geo.flagEmoji,
        vpnSuspected: geo.vpnSuspected,
        countryBanned: banned != null,
      };
    },
  }),

  signInWithGoogle: defineAction({
    description:
      "Signs a user in or up with Google (verified ID token from the real Google button), locks country from the login IP, blocks blocked accounts and new signups from banned countries, captures referral codes, and notifies the admin on every new registration. VPN connections are allowed (owner order 2026-11-27): a VPN sign-up creates the account.",
    request: z.object({
      idToken: z.string().min(1).max(4096),
      ip: z.string().max(64).optional(),
      referralCode: z.string().trim().max(32).optional(),
    }),
    response: signInResponse,
    async handler(ctx, args): Promise<SignInResult> {
      const googleIp = clientIpFromCtx(ctx);
      if (googleIp)
        checkRateLimit("google-signin-ip", googleIp, 120, HOUR_MS, RATE_LIMIT_MESSAGE);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);

      let email: string | undefined;
      let name: string | undefined;
      let pictureUrl: string | undefined;

      if (args.idToken) {
        const res = await safeFetch(
          "https://oauth2.googleapis.com/tokeninfo",
          {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ id_token: args.idToken }),
          },
          { timeoutMs: 6000, maxBytes: 64 * 1024 },
        );
        if (!res.ok)
          throw new Error("Google sign-in could not be verified. Try again.");
        const info = res.json() as {
          email?: string;
          name?: string;
          picture?: string;
          aud?: string;
          iss?: string;
          email_verified?: string | boolean;
        };
        // Fail closed (new audit #4): the token must be issued by
        // Google FOR THIS site (aud exactly the Admin-set client ID)
        // and Google must say the email is verified. Before, a
        // missing aud, a blank client ID, or email_verified=false
        // all slipped through. A blank client ID now means Google
        // sign-in is off — the button is not shown either.
        const expectedAud = (settings["google_client_id"] ?? "").trim();
        if (!expectedAud || info.aud !== expectedAud)
          throw new Error("Google sign-in could not be verified. Try again.");
        if (
          info.iss !== "accounts.google.com" &&
          info.iss !== "https://accounts.google.com"
        )
          throw new Error("Google sign-in could not be verified. Try again.");
        if (info.email_verified !== true && info.email_verified !== "true")
          throw new Error(
            "Your Google email is not verified. Verify it with Google, then try again.",
          );
        if (!info.email)
          throw new Error("Google did not return an email address.");
        email = info.email.toLowerCase();
        name = info.name ?? name;
        pictureUrl = info.picture ?? pictureUrl;
      }
      if (!email) throw new Error("Google sign-in could not be verified. Try again.");
      if (!name) name = email.split("@")[0] ?? "tapone user";
      // Usernames are unique (owner order 2026-11-27): if the Google
      // account name is already taken, a number is appended (2, 3, …)
      // until it is free — a Google sign-up is never blocked by a
      // collision and never creates a duplicate username.
      name = await uniqueUsername(db, name);

      const geo = await lookupGeoForRequest(ctx);
      // VPN is NOT blocked (owner order 2026-11-27): a VPN sign-up
      // must create the account, and a VPN login signs in normally.
      // The offerwalls reject such users' offers themselves.

      const existing = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);
      let user = existing[0];

      if (user && user.blocked === 1) {
        return { status: "blocked", token: null, user: null };
      }

      if (!user) {
        // Emergency signup switch (owner fix #41): OFF means no new
        // Google account is created. An existing Google user never
        // reaches this branch and signs in as before.
        if (!signupsEnabledFrom(settings))
          return { status: "signups_closed", token: null, user: null };
        const banned = await findBannedCountry(db, geo.countryCode);
        if (banned) {
          // The ban is enforced here server-side; WHICH country is
          // banned is not sent back — the client shows a generic
          // "not available" message with no country named.
          return { status: "country_banned", token: null, user: null };
        }
        let referredById: number | null = null;
        if (args.referralCode) {
          const referrers = await db
            .select()
            .from(schema.users)
            .where(
              eq(
                schema.users.referralCode,
                args.referralCode.trim().toUpperCase(),
              ),
            )
            .limit(1);
          if (referrers[0]) referredById = referrers[0].id;
        }
        let userCode = `TO-${randomCode(6)}`;
        for (let attempt = 0; attempt < 5; attempt++) {
          const clash = await db
            .select()
            .from(schema.users)
            .where(eq(schema.users.userCode, userCode))
            .limit(1);
          if (!clash[0]) break;
          userCode = `TO-${randomCode(6)}`;
        }
        // Signup race (owner fix #53): two simultaneous first
        // sign-ins for one email both pass the lookup above; the
        // UNIQUE email index lets only one account (and one pending
        // welcome bonus) be created. The loser signs in to the
        // winner's account instead of erroring.
        let inserted;
        let racedExisting = false;
        // Fix #35: the username is DB-unique now too, so a collision
        // with a DIFFERENT email's sign-up a moment earlier retries
        // with the next free name instead of erroring — a Google
        // sign-up is still never blocked by a name collision.
        for (let insertAttempt = 0; ; insertAttempt++) {
        try {
          inserted = await db
          .insert(schema.users)
          .values({
            userCode,
            name,
            email,
            pictureUrl: pictureUrl ?? null,
            loginMethod: "google",
            // Welcome bonus popup (owner order 2026-12-02, OFF rule
            // 2026-12-02): a NEW account starts with its one-time
            // bonus waiting ONLY while the Admin toggle is ON. If the
            // owner has it OFF, pending stays 0 — that user never
            // gets the popup, not even after the toggle is turned
            // back ON. Old rows keep the 0 default.
            welcomeBonusPending: welcomeBonusEnabledFrom(settings) ? 1 : 0,
            ip: geo.ip,
            countryCode: geo.countryCode,
            countryName: geo.countryName,
            flagEmoji: geo.flagEmoji,
            isp: geo.isp,
            // VPN flag (owner order 2026-12-11): 1 when the sign-up
            // connection looks like a VPN. Display-only in Admin →
            // Users; the account is created normally either way.
            // vpnChecked=2: checked with the new detection
            // (2026-12-13), so the recheck button skips this user.
            vpnSuspected: geo.vpnSuspected ? 1 : 0,
            vpnChecked: 2,
            referralCode: randomCode(8),
            offerToken: await uniqueOfferToken(db),
            referredById,
          })
          .returning();
          break;
        } catch (err) {
          if (!isUniqueViolation(err)) throw err;
          const raced = await db.select().from(schema.users).where(eq(schema.users.email, email)).limit(1);
          if (raced[0]) {
            if (raced[0].blocked === 1) return { status: "blocked", token: null, user: null };
            inserted = raced;
            racedExisting = true;
            break;
          }
          if (insertAttempt >= 4) throw err;
          name = await uniqueUsername(db, name);
          userCode = `TO-${randomCode(6)}`;
        }
        }
        user = inserted[0];
        if (!user) throw new Error("Could not create your account.");
        // Registration alert for the owner — stored on the server so it
        // shows in the admin Notifications / Inbox for every new account.
        // A race loser created nothing, so it sends no second alert.
        if (!racedExisting) await db.insert(schema.adminNotifications).values({
          type: "registration",
          userId: user.id,
          userName: user.name,
          userEmail: user.email,
          userCode: user.userCode,
          countryCode: user.countryCode,
          countryName: user.countryName,
          flagEmoji: user.flagEmoji ?? flagFromCountryCode(user.countryCode),
          ip: user.ip,
          read: 0,
        });
      } else if (user.emailVerified === 0) {
        // Never-activated email account (new audit #4): Google has
        // just proven this email is verified and owned by the
        // caller, so THIS is the activation. The password someone
        // typed at the unverified signup (possibly not the owner)
        // is wiped, pending codes die, and country/IP lock from
        // this real connection — not the unverified signup's.
        if (!signupsEnabledFrom(settings))
          return { status: "signups_closed", token: null, user: null };
        const banned = await findBannedCountry(db, geo.countryCode);
        if (banned)
          return { status: "country_banned", token: null, user: null };
        // Fresh audit #54: the unverified row's referredById may
        // be a pre-registration attacker's invite - only an invite
        // code on THIS proven-owner request counts.
        let referredById: number | null = null;
        if (args.referralCode) {
          const referrers = await db
            .select()
            .from(schema.users)
            .where(
              eq(
                schema.users.referralCode,
                args.referralCode.trim().toUpperCase(),
              ),
            )
            .limit(1);
          if (referrers[0] && referrers[0].id !== user.id)
            referredById = referrers[0].id;
        }
        await db.batch([
          db
            .update(schema.users)
            .set({
              emailVerified: 1,
              loginMethod: "google",
              passwordHash: null,
              pictureUrl: user.pictureUrl ?? pictureUrl,
              ...(geo.ip ? { ip: geo.ip } : {}),
              ...(geo.countryCode
                ? {
                    countryCode: geo.countryCode,
                    countryName: geo.countryName,
                    flagEmoji: geo.flagEmoji,
                    isp: geo.isp,
                  }
                : {}),
              vpnSuspected: geo.vpnSuspected ? 1 : 0,
              vpnChecked: 2,
              referredById,
              lastSeenAt: new Date(),
            })
            .where(eq(schema.users.id, user.id)),
          db
            .delete(schema.emailVerifications)
            .where(eq(schema.emailVerifications.email, email)),
          db
            .delete(schema.sessions)
            .where(eq(schema.sessions.userId, user.id)),
        ]);
        await db.insert(schema.adminNotifications).values({
          type: "registration",
          userId: user.id,
          userName: user.name,
          userEmail: user.email,
          userCode: user.userCode,
          countryCode: geo.countryCode,
          countryName: geo.countryName,
          flagEmoji: geo.flagEmoji ?? flagFromCountryCode(geo.countryCode),
          ip: geo.ip,
          read: 0,
        });
        const refreshed = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.id, user.id))
          .limit(1);
        user = refreshed[0] ?? user;
      } else {
        await db
          .update(schema.users)
          .set({
            // NOTE: the stored display name is deliberately NOT
            // overwritten with the Google account name here — a name
            // the user picked in Profile (they get 3 lifetime changes)
            // must survive every later sign-in.
            pictureUrl: user.pictureUrl ?? pictureUrl,
            // COUNTRY + IP LOCK (owner rule 2026-11-21): the country
            // and IP stored at ACCOUNT CREATION decide the user's
            // withdraw methods and content for the account's whole
            // life, so a later sign-in must NEVER overwrite them —
            // re-detecting on every login silently flipped accounts
            // to whatever country the latest connection resolved to
            // (a Pakistan account lost Easypaisa/JazzCash that way).
            // Only the owner can correct a locked country, from
            // Admin → Users (adminSetUserCountry). The fresh geo is
            // still used above for the ban check on THIS login.
            lastSeenAt: new Date(),
          })
          .where(eq(schema.users.id, user.id));
        const refreshed = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.id, user.id))
          .limit(1);
        user = refreshed[0] ?? user;
      }

      const token = newToken("sess");
      // Guarded insert (#43): a block / login reset that landed
      // while Google was verifying must not leave a live session.
      if (
        !(await insertUserSessionIfCurrent(db, token, user.id, { email }))
      )
        return { status: "blocked", token: null, user: null };
      // One-time proof-rewards invite (owner order 2026-11-28) — same
      // rule as email sign-in (see issueSession): a user who still has
      // a proof task incomplete gets the invite in their bell once per
      // message version. Never allowed to break sign-in.
      try {
        await maybeSendProofInviteNotification(db, user.id, settings);
      } catch {
        // Invite is best-effort; the sign-in above already succeeded.
      }
      ctx.invalidateQueries();
      return {
        status: "ok",
        token,
        user: publicUser(
          user,
          levelConfigFrom(settings).titles,
          welcomeBonusAmountFrom(settings),
          welcomeBonusEnabledFrom(settings),
          faceVerificationEnabledFrom(settings),
        ),
      };
    },
  }),

  checkEmailAccount: defineAction({
    description:
      "First step of the sign-in card (owner order 2026-12-13): given an email address, says whether an account already exists for it and how it signs in, so the card can route to the log-in form (existing email account), the sign-up form (no account, or an email account that was never verified — signing up again sends a fresh code), or point at the Google button (Google account). Reveals existence only, never name or any other account data; rate limited per connection.",
    request: z.object({ email: z.string().trim().min(3).max(254) }),
    response: z.object({
      exists: z.boolean(),
      loginMethod: z.enum(["email", "google"]).nullable(),
      emailVerified: z.boolean(),
    }),
    async handler(ctx, args) {
      const email = normalizeEmail(args.email);
      if (!email) throw new Error("Enter a valid email address.");
      const ip = (ctx as { clientIp?: unknown }).clientIp;
      checkEmailCheckRate(
        typeof ip === "string" && ip ? `ip:${ip}` : `email:${email}`,
      );
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          loginMethod: schema.users.loginMethod,
          emailVerified: schema.users.emailVerified,
        })
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);
      const user = rows[0];
      if (!user)
        return { exists: false, loginMethod: null, emailVerified: false };
      return {
        exists: true,
        loginMethod: user.loginMethod === "google" ? ("google" as const) : ("email" as const),
        emailVerified: user.emailVerified === 1,
      };
    },
  }),

  signUpWithEmail: defineAction({
    description:
      "Starts an email + password sign-up: creates the account UNVERIFIED and emails a 6-digit code to that address. The account activates only when verifyEmailCode succeeds — no session is issued here, and the admin registration alert is sent at activation, not at this step. One account per email (owner order 2026-11-27): an address that already has an activated account — email or Google — returns email_in_use and creates nothing. A username is REQUIRED (owner order 2026-11-27): an empty username is refused with an error and creates nothing, and the old email-prefix default is no longer used. Usernames are unique, case-insensitively (owner order 2026-11-27): a typed username that is already taken is refused with an error and creates nothing. Signing up again with an unverified address just sends a fresh code; the typed password/username apply only after that code is verified. VPN connections are allowed (owner order 2026-11-27).",
    request: z.object({
      email: z.string().trim().min(3).max(254),
      // No zod minimum here on purpose: the handler below throws the
      // clear "Password must be at least 8 characters." error (owner
      // rule 2026-11-27) instead of a generic validation message.
      password: z.string().max(128),
      name: z.string().trim().max(80).optional(),
      ip: z.string().max(64).optional(),
      referralCode: z.string().trim().max(32).optional(),
    }),
    response: z.object({
      status: z.enum([
        "code_sent",
        "email_in_use",
        "email_unavailable",
        "country_banned",
        "signups_closed",
      ]),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{
      status:
        | "code_sent"
        | "email_in_use"
        | "email_unavailable"
        | "country_banned"
        | "signups_closed";
    }> {
      const email = normalizeEmail(args.email);
      if (!email) throw new Error("Enter a valid email address.");
      const signupIp = clientIpFromCtx(ctx);
      if (signupIp)
        checkRateLimit("signup-ip", signupIp, 60, HOUR_MS, RATE_LIMIT_MESSAGE);
      // Peek only (fresh audit #45): a stranger typing a victim's
      // email here must not burn the victim's mail quota; the
      // spend is recorded when a code is actually issued below.
      checkCodeMailQuota(ctx, email);
      if (args.password.length < 8)
        throw new Error("Password must be at least 8 characters.");
      // A username is REQUIRED (owner order 2026-11-27): an empty
      // username is refused before anything is created or any code is
      // sent. This sits before the account lookup, so it covers both
      // the new-account path and the unverified re-send path below.
      if (!args.name?.trim())
        throw new Error("Please enter a username.");
      const db = ctx.db<typeof schema>();

      const existing = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);
      const user = existing[0];
      if (user) {
        if (user.loginMethod === "email" && user.emailVerified === 0) {
          // Emergency signup switch (owner fix #41): an unverified
          // account has not finished signing up, so while signups
          // are OFF it gets no fresh code and nothing is updated.
          if (!signupsEnabledFrom(await getSettings(db)))
            return { status: "signups_closed" };
          // Still unverified: a fresh code, and the password they just
          // typed becomes the account password.
          const typedName = args.name ? normalizeUsername(args.name) : undefined;
          // Usernames are unique (owner order 2026-11-27): a typed
          // username that belongs to someone else is refused before
          // anything is updated and before any code is sent.
          // Reserved/emoji names are refused for a NEW name; keeping
          // the name already on the account is never blocked.
          if (typedName && typedName !== normalizeUsername(user.name))
            validateNewUsername(typedName);
          if (
            typedName &&
            typedName.toLowerCase() !== user.name.toLowerCase() &&
            (await isUsernameTaken(db, typedName, user.id))
          )
            throw new Error(
              "This username is already taken — please choose another.",
            );
          // Fix #12: the typed password/username are NOT written to
          // the account yet — anyone can type someone else's
          // unverified email here. They ride on the code row and
          // apply only when the code from that inbox is verified.
          const issued = await issueEmailCodeRateLimited(db, ctx, email, "signup", {
            passwordHash: await hashPassword(args.password),
            name: typedName || normalizeUsername(user.name),
            referralCode: args.referralCode?.trim().toUpperCase() || null,
          });
          if (issued === "too_soon")
            throw new Error(
              "A code was just sent — please wait a minute before asking again.",
            );
          if (issued === "unavailable") return { status: "email_unavailable" };
          return { status: "code_sent" };
        }
        return { status: "email_in_use" }; // Activated account of
        // either kind — one account per email (owner order
        // 2026-11-27); no duplicate is created.
      }

      // Usernames are unique (owner order 2026-11-27): a typed username
      // that is already taken is refused BEFORE any account is created
      // and before any code is sent. The username is required (see the
      // check at the top of this handler) — the old email-prefix
      // default is no longer used for an empty username.
      // Emergency signup switch (owner fix #41): OFF means no new
      // email account row and no code. Checked before the username
      // work so a closed signup creates nothing at all.
      if (!signupsEnabledFrom(await getSettings(db)))
        return { status: "signups_closed" };
      const typedUsername = normalizeUsername(args.name ?? "");
      validateNewUsername(typedUsername);
      if (await isUsernameTaken(db, typedUsername))
        throw new Error(
          "This username is already taken — please choose another.",
        );
      const username = typedUsername;

      const geo = await lookupGeoForRequest(ctx);
      // VPN is allowed (owner order 2026-11-27) — no check here.
      const banned = await findBannedCountry(db, geo.countryCode);
      if (banned) {
        return { status: "country_banned" };
      }
      // Fresh audit #54: the invite is NOT written to the
      // unverified row - it rides the code row as pending and is
      // resolved only at activation, so a pre-registration can
      // never plant its own referrer on the victim's account.
      const pendingReferralCode =
        args.referralCode?.trim().toUpperCase() || null;
      let userCode = `TO-${randomCode(6)}`;
      for (let attempt = 0; attempt < 5; attempt++) {
        const clash = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.userCode, userCode))
          .limit(1);
        if (!clash[0]) break;
        userCode = `TO-${randomCode(6)}`;
      }
      // Welcome bonus OFF rule (owner order 2026-12-02): the toggle
      // is read at signup — pending is set only while it is ON.
      const settings = await getSettings(db);
      // Signup race (owner fix #53): a simultaneous signup with the
      // same email wins the UNIQUE email index; only one account
      // (and one pending welcome bonus) exists. The loser gets the
      // plain email_in_use answer, never a raw database error.
      let inserted;
      try {
        inserted = await db
        .insert(schema.users)
        .values({
          userCode,
          name: username,
          email,
          passwordHash: await hashPassword(args.password),
          emailVerified: 0,
          pictureUrl: null,
          loginMethod: "email",
          // Welcome bonus popup (owner order 2026-12-02, OFF rule
          // 2026-12-02): same as Google sign-up — a NEW account
          // starts with its one-time bonus waiting ONLY while the
          // Admin toggle is ON. The popup shows after the account
          // is verified and the user signs in for the first time.
          welcomeBonusPending: welcomeBonusEnabledFrom(settings) ? 1 : 0,
          ip: geo.ip,
          countryCode: geo.countryCode,
          countryName: geo.countryName,
          flagEmoji: geo.flagEmoji,
          isp: geo.isp,
          // VPN flag (owner order 2026-12-11): 1 when the sign-up
          // connection looks like a VPN. Display-only in Admin →
          // Users; the account is created normally either way.
          // vpnChecked=2: new detection (2026-12-13).
          vpnSuspected: geo.vpnSuspected ? 1 : 0,
          vpnChecked: 2,
          referralCode: randomCode(8),
          offerToken: await uniqueOfferToken(db),
          referredById: null,
        })
        .returning();
      } catch (err) {
        if (isUniqueViolation(err)) {
          // Which unique index lost the race? Same email = the #53
          // scene; a different email means the username (fix #35
          // index) was grabbed a moment ago — say so plainly instead
          // of the wrong "email in use".
          const raced = await db
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(eq(schema.users.email, email))
            .limit(1);
          if (raced[0]) return { status: "email_in_use" };
          throw new Error(
            "This username is already taken — please choose another.",
          );
        }
        throw err;
      }
      const created = inserted[0];
      if (!created) throw new Error("Could not create your account.");
      const issued = await issueEmailCodeRateLimited(db, ctx, email, "signup", {
        passwordHash: created.passwordHash ?? "",
        name: created.name,
        referralCode: pendingReferralCode,
      });
      if (issued === "unavailable") return { status: "email_unavailable" };
      return { status: "code_sent" };
    },
  }),

  verifyEmailCode: defineAction({
    description:
      "Verifies the 6-digit sign-up code sent to an email address and signs the user in: the email account activates here (the admin registration alert is sent now, not at sign-up). The code works exactly once.",
    request: z.object({
      email: z.string().trim().min(3).max(254),
      code: z.string().trim().min(6).max(6),
      ip: z.string().max(64).optional(),
    }),
    response: signInResponse,
    async handler(ctx, args): Promise<SignInResult> {
      const email = normalizeEmail(args.email);
      if (!email) throw new Error("Enter a valid email address.");
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      // Emergency signup switch (owner fix #41): while signups are
      // OFF an unverified account cannot activate — checked BEFORE
      // the code is consumed, so the code is not burned by the
      // refusal. An already-verified user is untouched.
      if (!signupsEnabledFrom(settings)) {
        const pendingRows = await db
          .select({ emailVerified: schema.users.emailVerified })
          .from(schema.users)
          .where(eq(schema.users.email, email))
          .limit(1);
        if (pendingRows[0] && pendingRows[0].emailVerified === 0)
          return { status: "signups_closed", token: null, user: null };
      }
      // Fresh audit #54: activation locks country/IP from THIS
      // proven-owner connection, so the banned-country check must
      // run on this connection too - before the code is consumed,
      // so a refusal does not burn it. A pre-registration from an
      // allowed country can no longer smuggle a banned-country
      // activation (or lock the victim to the attacker's country).
      const preRows = await db
        .select({ emailVerified: schema.users.emailVerified })
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);
      let activationGeo: Awaited<ReturnType<typeof lookupGeoForRequest>> | null =
        null;
      if (preRows[0] && preRows[0].emailVerified === 0) {
        activationGeo = await lookupGeoForRequest(ctx);
        if (await findBannedCountry(db, activationGeo.countryCode))
          return { status: "country_banned", token: null, user: null };
      }
      checkCodeGuessRate(ctx, email, "signup");
      const checkResult = await checkEmailCode(db, email, "signup", args.code);
      const check = checkResult.status;
      if (check === "not_found")
        throw new Error("No code was sent to this email — request a new one.");
      if (check === "expired")
        throw new Error("That code has expired — request a new one.");
      if (check === "wrong")
        throw new Error(
          "Wrong code — check the code in your email and try again.",
        );
      if (check === "too_many")
        throw new Error("Too many wrong attempts — request a new code.");
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);
      const user = rows[0];
      if (!user) throw new Error("No account for this email — sign up first.");
      if (user.loginMethod !== "email")
        throw new Error("This email does not use email sign-in.");
      if (user.blocked === 1) {
        return { status: "blocked", token: null, user: null };
      }
      if (user.emailVerified === 0) {
        // Registration alert for the owner — the account becomes a
        // real account only now, when the email is proven.
        const geo = activationGeo ?? (await lookupGeoForRequest(ctx));
        // Inbox proven: a re-signup's pending password/username
        // (fix #12) apply now, together with activation. The name
        // is re-checked for uniqueness — it may have been taken
        // since the code was sent; then the old name stays.
        let applyName: string | undefined;
        if (
          checkResult.pendingName &&
          checkResult.pendingName.toLowerCase() !== user.name.toLowerCase() &&
          !(await isUsernameTaken(db, checkResult.pendingName, user.id))
        )
          applyName = checkResult.pendingName;
        // Fresh audit #54: country/IP/ISP lock from the activation
        // connection (inbox proven), never the unverified signup -
        // a stranger pre-registering this email from another
        // country no longer decides the account's locked country.
        // The referrer likewise comes only from the pending invite
        // typed at (re-)signup; the row's old referredById is
        // discarded either way.
        let referredById: number | null = null;
        if (checkResult.pendingReferralCode) {
          const referrers = await db
            .select({ id: schema.users.id })
            .from(schema.users)
            .where(
              eq(
                schema.users.referralCode,
                checkResult.pendingReferralCode,
              ),
            )
            .limit(1);
          if (referrers[0] && referrers[0].id !== user.id)
            referredById = referrers[0].id;
        }
        const activation = {
          emailVerified: 1,
          ...(checkResult.pendingPasswordHash
            ? { passwordHash: checkResult.pendingPasswordHash }
            : {}),
          // Geo lookup failure (country unknown) must not erase
          // the locked country to null - keep the old values then.
          ...(geo.ip ? { ip: geo.ip } : {}),
          ...(geo.countryCode
            ? {
                countryCode: geo.countryCode,
                countryName: geo.countryName,
                flagEmoji: geo.flagEmoji,
                isp: geo.isp,
              }
            : {}),
          referredById,
          // VPN flag (owner order 2026-12-11): refreshed from the
          // activation connection, same check as at sign-up.
          vpnSuspected: geo.vpnSuspected ? 1 : 0,
          vpnChecked: 2,
        };
        try {
          await db
            .update(schema.users)
            .set({ ...activation, ...(applyName ? { name: applyName } : {}) })
            .where(eq(schema.users.id, user.id));
        } catch (err) {
          // Username grabbed between the check and the write (fix
          // #35 index): activation still goes through, old name stays.
          if (!applyName || !isUniqueViolation(err)) throw err;
          await db
            .update(schema.users)
            .set(activation)
            .where(eq(schema.users.id, user.id));
        }
        await db.insert(schema.adminNotifications).values({
          type: "registration",
          userId: user.id,
          userName: applyName ?? user.name,
          userEmail: user.email,
          userCode: user.userCode,
          countryCode: geo.countryCode ?? user.countryCode,
          countryName: geo.countryName ?? user.countryName,
          flagEmoji:
            geo.flagEmoji ??
            user.flagEmoji ??
            flagFromCountryCode(geo.countryCode ?? user.countryCode),
          ip: geo.ip ?? user.ip,
          read: 0,
        });
      }
      const refreshed = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, user.id))
        .limit(1);
      return issueSession(db, ctx, refreshed[0] ?? user, settings, {
        email,
        passwordHash:
          checkResult.pendingPasswordHash ?? user.passwordHash ?? null,
      });
    },
  }),

  signInWithEmail: defineAction({
    description:
      "Signs in with email + password ONLY — no code step at login, ever (owner order 2026-11-27: the verification code lives only in the sign-up flow). An account whose email was never verified at sign-up was never activated and cannot log in; signing up again with the same email sends a fresh code. 'No such email' and 'wrong password' share one message so the form cannot probe which emails exist.",
    request: z.object({
      email: z.string().trim().min(3).max(254),
      password: z.string().min(1).max(128),
      ip: z.string().max(64).optional(),
    }),
    response: signInResponse,
    async handler(ctx, args): Promise<SignInResult> {
      const email = normalizeEmail(args.email);
      if (!email) throw new Error("Enter a valid email address.");
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      // Brute-force protection (audit fix 2026-12-07, B3): the lockout
      // is checked before the account is even looked up, and failed
      // attempts count for unknown emails too, so the check can never
      // reveal whether an email has an account. Fix #13: the lock is
      // per email+IP, so a stranger's wrong passwords cannot lock
      // the real user out of their own account.
      const loginIp = clientIpFromCtx(ctx);
      await loginAttemptGate(`email:${email}`);
      checkLoginLockout(`email:${email}`, loginIp);
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);
      const user = rows[0];
      if (!user) {
        recordLoginFailure(`email:${email}`, loginIp);
        throw new Error("Wrong email or password.");
      }
      if (user.loginMethod === "google")
        throw new Error(
          "This email uses Google sign-in — use the Google button instead.",
        );
      if (!(await verifyPassword(args.password, user.passwordHash))) {
        recordLoginFailure(`email:${email}`, loginIp);
        throw new Error("Wrong email or password.");
      }
      clearLoginFailures(`email:${email}`, loginIp);
      if (user.blocked === 1) {
        return { status: "blocked", token: null, user: null };
      }
      // An email account that was never verified at sign-up was never
      // activated, so it cannot log in at all (owner order
      // 2026-11-27: the code step lives ONLY in the sign-up flow, never
      // at login). Same generic message as a wrong password — the
      // account is simply not usable yet. Signing up again with the
      // same email sends a fresh code and finishes the activation.
      if (user.emailVerified === 0) throw new Error("Wrong email or password.");
      await db
        .update(schema.users)
        .set({ lastSeenAt: new Date() })
        .where(eq(schema.users.id, user.id));
      const refreshed = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, user.id))
        .limit(1);
      return issueSession(db, ctx, refreshed[0] ?? user, settings, {
        email,
        passwordHash: user.passwordHash ?? null,
        onStale: "wrong-password",
      });
    },
  }),

  requestPasswordReset: defineAction({
    description:
      "Sends a 6-digit password-reset code to an email account. Returns code_sent when a code was actually issued (or the email is unknown, so nothing about the account is revealed); returns google_account — and sends no code — when the email belongs to a Google-only account, so the sign-in screen can point the user at Google instead of a code that will never arrive.",
    request: z.object({ email: z.string().trim().min(3).max(254) }),
    response: z.object({
      ok: z.literal(true),
      status: z.enum(["code_sent", "google_account"]),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{ ok: true; status: "code_sent" | "google_account" }> {
      const email = normalizeEmail(args.email);
      const db = ctx.db<typeof schema>();
      if (email) {
        // Fix #12: reset mail was uncapped — anyone could flood an
        // inbox ~1/minute forever. Cap per connection and per inbox
        // (shared with signup/resend code mail), counted whether or
        // not the account exists so the cap reveals nothing.
        const resetIp = clientIpFromCtx(ctx);
        if (resetIp)
          checkRateLimit("reset-ip", resetIp, 30, HOUR_MS, RATE_LIMIT_MESSAGE);
        // No email-keyed request cap here (fresh audit #45): it
        // counted requests that sent no mail, so anyone could
        // burn a victim's reset quota. The mail quota inside
        // issueEmailCodeRateLimited records only issued codes.
        const rows = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.email, email))
          .limit(1);
        const user = rows[0];
        if (user && user.loginMethod !== "email") {
          // A Google-only account has no password to reset, so no code
          // is issued. The caller is told (rather than the generic
          // code screen) so the user is not left waiting for a code
          // that will never arrive. Signup already reveals that an
          // email has an account, so this is consistent with the
          // site's existing posture.
          return { ok: true, status: "google_account" };
        }
        // Only a verified email account can reset (fix #12): an
        // unverified row was never activated, and a reset code must
        // not become a side door into it. Unknown/unverified both
        // answer code_sent and send nothing.
        if (user && user.emailVerified === 1) {
          try {
            await issueEmailCodeRateLimited(db, ctx, email, "reset");
          } catch {
            // Mail quota spent: answer exactly like the unknown-
            // email case, so the cap reveals nothing about the
            // account and no code is minted.
          }
        }
      }
      return { ok: true, status: "code_sent" };
    },
  }),

  resetPasswordWithCode: defineAction({
    description:
      "Resets an email account's password with the 6-digit code sent to that email. The code works once, and every other session for the account is ended.",
    request: z.object({
      email: z.string().trim().min(3).max(254),
      code: z.string().trim().min(6).max(6),
      // No zod minimum here on purpose — see signUpWithEmail: the
      // handler throws the clear 8-character error instead.
      newPassword: z.string().max(128),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const email = normalizeEmail(args.email);
      if (!email) throw new Error("Enter a valid email address.");
      if (args.newPassword.length < 8)
        throw new Error("New password must be at least 8 characters.");
      const db = ctx.db<typeof schema>();
      checkCodeGuessRate(ctx, email, "reset");
      const check = (await checkEmailCode(db, email, "reset", args.code)).status;
      if (check === "not_found")
        throw new Error("No reset code was sent to this email — request a new one.");
      if (check === "expired")
        throw new Error("That code has expired — request a new one.");
      if (check === "wrong")
        throw new Error(
          "Wrong code — check the code in your email and try again.",
        );
      if (check === "too_many")
        throw new Error("Too many wrong attempts — request a new code.");
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);
      const user = rows[0];
      if (!user || user.loginMethod !== "email")
        throw new Error("No email account for this address.");
      const newPasswordHash = await hashPassword(args.newPassword);
      // One batch (#43): the new password and the session revoke
      // commit together — a crash between them can no longer leave
      // old sessions alive on the new password, and a sign-in that
      // verified the OLD password either lands before this batch
      // (and is deleted here) or is refused by its guarded insert.
      await db.batch([
        db
          .update(schema.users)
          .set({ passwordHash: newPasswordHash })
          .where(eq(schema.users.id, user.id)),
        db
          .delete(schema.sessions)
          .where(eq(schema.sessions.userId, user.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  resendEmailCode: defineAction({
    description:
      "Re-sends the sign-up verification code to a still-unverified email account (at most one code per minute).",
    request: z.object({ email: z.string().trim().min(3).max(254) }),
    response: z.object({
      status: z.enum([
        "code_sent",
        "not_pending",
        "email_unavailable",
        "signups_closed",
      ]),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{
      status: "code_sent" | "not_pending" | "email_unavailable" | "signups_closed";
    }> {
      const email = normalizeEmail(args.email);
      if (!email) throw new Error("Enter a valid email address.");
      const resendIp = clientIpFromCtx(ctx);
      if (resendIp)
        checkRateLimit("resend-ip", resendIp, 30, HOUR_MS, RATE_LIMIT_MESSAGE);
      // Mail quota is peeked/recorded inside the issue helper
      // (fresh audit #45) — a stranger resending to a victim's
      // email burns only their own email+connection pair.
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .limit(1);
      const user = rows[0];
      if (!user || user.loginMethod !== "email" || user.emailVerified === 1)
        return { status: "not_pending" };
      // Emergency signup switch (owner fix #41): no fresh signup
      // code while signups are OFF.
      if (!signupsEnabledFrom(await getSettings(db)))
        return { status: "signups_closed" };
      const issued = await issueEmailCodeRateLimited(db, ctx, email, "signup");
      if (issued === "too_soon")
        throw new Error(
          "A code was just sent — please wait a minute before asking again.",
        );
      if (issued === "unavailable") return { status: "email_unavailable" };
      return { status: "code_sent" };
    },
  }),

  getMe: defineAction({
    description: "Returns the signed-in user's profile, balance and unread message count.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      user: userShape,
      unreadMessages: z.number(),
      // Per-USD exchange rate for the user's chosen display currency
      // (1 for USD). The client converts every shown amount with it.
      currencyRate: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const unread = await db
        .select()
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.userId, user.id),
            eq(schema.messages.sender, "admin"),
            eq(schema.messages.readByUser, 0),
          ),
        );
      const settings = await getSettings(db);
      const fxRates = await getFxRates(db, settings);
      return {
        user: publicUser(
          user,
          levelConfigFrom(settings).titles,
          welcomeBonusAmountFrom(settings),
          welcomeBonusEnabledFrom(settings),
          faceVerificationEnabledFrom(settings),
        ),
        unreadMessages: unread.length,
        currencyRate: rateForCurrency(fxRates, normalizeCurrency(user.currency)),
      };
    },
  }),

  signOut: defineAction({
    description: "Ends the current session.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.sessions)
        .where(eq(schema.sessions.token, args.token));
      return { ok: true };
    },
  }),

  getClickAdsStats: defineAction({
    description:
      "Click Ads totals for the signed-in user: clicks completed, total earned (millicents — thousandths of a cent, because the per-click user share is sub-cent), and the current per-click user share.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      clicksCompleted: z.number(),
      earnedMillicents: z.number(),
      paidCents: z.number(),
      perClickGrossMillicents: z.number(),
      perClickUserMillicents: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const settings = await getSettings(db);
      const gross = clickAdsGrossMillicentsFrom(settings);
      // #41 self-heal: pay any whole cent left due by a crash.
      await settleClickAdsCents(db, user.id);
      const totals = await clickAdsTotals(db, user.id);
      return {
        clicksCompleted: totals.clicksCompleted,
        earnedMillicents: totals.earnedMillicents,
        paidCents:
          (await db
            .select({ paid: schema.users.clickAdsPaidCents })
            .from(schema.users)
            .where(eq(schema.users.id, user.id)))[0]?.paid ??
          user.clickAdsPaidCents,
        perClickGrossMillicents: gross,
        perClickUserMillicents: Math.floor((gross * CLICK_ADS_USER_SHARE_PCT) / 100),
      };
    },
  }),

  getClickAdsStatus: defineAction({
    description:
      "Click Ads daily user limit (owner order 2026-12-14): how many completed clicks this user still has in the rolling 24 hours and when the next one frees up. No session is minted — the client calls this when the section opens, after each completion, and when the timer expires.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      remaining: z.number(),
      resetAtMs: z.number().nullable(),
      adCode: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const settings = await getSettings(db);
      await settleClickAdsCents(db, user.id);
      const usage = await getClickAdsDailyUsage(db, user.id);
      return { ...usage, adCode: settings["click_ads_ad_code"] ?? "" };
    },
  }),

  startClickAd: defineAction({
    description:
      "Click Ads: mints a pending click session for the signed-in user when they tap Click Ad (the client opens the Smartlink (or fires the preloaded pop-under script) directly from the tap and runs this mint in parallel, never awaiting it before the ad opens). Returns available:false when rewards are off in Admin — the client shows 'No ads right now' instead of an error. Also returns available:false with the daily limit state when this user has already completed 10 clicks in 24 hours — no session is minted then, so no 11th click can start.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      available: z.boolean(),
      sessionId: z.string(),
      perClickUserMillicents: z.number(),
      clicksCompleted: z.number(),
      earnedMillicents: z.number(),
      remaining: z.number(),
      resetAtMs: z.number().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const settings = await getSettings(db);
      // Mint brake (fix #71): completed clicks are capped at
      // 10/24h, but pending sessions could be minted endlessly.
      // 30 mints/hour is far above real tapping (10 completions +
      // early-return retries) and stops row spam.
      checkRateLimit("click-mint-user", String(user.id), 30, HOUR_MS, RATE_LIMIT_MESSAGE);
      const gross = clickAdsGrossMillicentsFrom(settings);
      const userMillicents = Math.floor((gross * CLICK_ADS_USER_SHARE_PCT) / 100);
      const totals = await clickAdsTotals(db, user.id);
      const ip = clickAdsIpFromCtx(ctx, user.id);
      const usage = await getClickAdsDailyUsage(db, user.id);
      const unavailable = {
        available: false as const,
        sessionId: "",
        perClickUserMillicents: userMillicents,
        clicksCompleted: totals.clicksCompleted,
        earnedMillicents: totals.earnedMillicents,
        remaining: usage.remaining,
        resetAtMs: usage.resetAtMs,
      };
      // Rewards off in Admin (gross 0) or a zero user share: no
      // session is minted, so nothing can be earned by mistake.
      if (gross <= 0 || userMillicents <= 0) return unavailable;
      // No ad code in Admin = no ads: never mint/credit.
      if (!clickAdsCodeUsable(settings["click_ads_ad_code"] ?? ""))
        return unavailable;
      // Daily user cap reached: no session is minted, so the 11th
      // click cannot start at all.
      if (usage.remaining <= 0) return unavailable;
      // Per-IP ceiling (#41): a real connection IP (not the
      // per-account fallback bucket) that already earned the
      // generous shared-IP ceiling today mints nothing more.
      if (!ip.startsWith("user:")) {
        const ipRows = await db
          .select({ n: sql<number>`count(*)` })
          .from(schema.clickAdClicks)
          .where(
            and(
              eq(schema.clickAdClicks.ip, ip),
              eq(schema.clickAdClicks.status, "credited"),
              gte(
                schema.clickAdClicks.creditedAt,
                new Date(Date.now() - CLICK_ADS_WINDOW_MS),
              ),
            ),
          );
        if (Number(ipRows[0]?.n ?? 0) >= CLICK_ADS_PER_IP_PER_DAY)
          return unavailable;
      }
      // One pending session per user (#41, includes the #30
      // expiry sweep): minting a fresh session ends every older
      // pending one. Before, a script could mint many sessions,
      // wait 10s once, then complete them back-to-back — each
      // claiming the same 10 seconds away. Now each credited
      // click needs its own mint and its own 10 seconds after
      // it. A real double-tap is unaffected: the client tracks
      // only the latest click.
      await db
        .update(schema.clickAdClicks)
        .set({ status: "rejected" })
        .where(
          and(
            eq(schema.clickAdClicks.userId, user.id),
            eq(schema.clickAdClicks.status, "pending"),
          ),
        );
      const sessionId = `ca_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
      await db.insert(schema.clickAdClicks).values({
        id: sessionId,
        userId: user.id,
        ip,
        grossMillicents: gross,
        userMillicents,
        status: "pending",
      });
      return {
        available: true,
        sessionId,
        perClickUserMillicents: userMillicents,
        clicksCompleted: totals.clicksCompleted,
        earnedMillicents: totals.earnedMillicents,
        remaining: usage.remaining,
        resetAtMs: usage.resetAtMs,
      };
    },
  }),

  completeClickAd: defineAction({
    description:
      "Click Ads: finishes one click when the user returns. Credit requires the TapOne tab to have been hidden/blurred for a full 10 seconds (stayedAwayMs, measured by the client while the ad tab was in front) and the session to be under 5 minutes old; returning sooner, never leaving, or completing an expired session flips it to rejected with no credit. The guarded pending -> credited flip means a refresh, double tap or replayed request can never credit twice. Sub-cent user shares accumulate in millicents; whole cents move into the balance (counting toward check-in / levels / contests like any other earning) only once 1,000 millicents have accumulated. No History row is shown (sub-cent rows would confuse users); a whole-cent payout writes one internal click_ads ledger row so it counts toward weekly check-in and Daily Contest.",
    request: z.object({
      token: z.string().min(1).max(200),
      sessionId: z.string().min(1).max(100),
      // Milliseconds the TapOne tab spent hidden/blurred during
      // this click (#30). Missing = 0 = never left = no credit.
      stayedAwayMs: z.number().int().min(0).max(3_600_000).optional(),
    }),
    response: z.object({
      credited: z.boolean(),
      alreadyCredited: z.boolean(),
      // True when the session was older than the 5-minute TTL.
      expired: z.boolean(),
      // True when the user came back before 10 seconds — the
      // click is rejected, nothing was credited.
      tooEarly: z.boolean(),
      // True when the completion was refused by the daily user
      // cap (10 completed clicks in 24 hours) — nothing
      // was credited. The client shows the limit/timer state.
      limitReached: z.boolean(),
      creditedCents: z.number(),
      clicksCompleted: z.number(),
      earnedMillicents: z.number(),
      remaining: z.number(),
      resetAtMs: z.number().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const result = async (flags: {
        credited: boolean;
        alreadyCredited: boolean;
        expired: boolean;
        tooEarly: boolean;
        limitReached: boolean;
        creditedCents: number;
      }) => {
        const t = await clickAdsTotals(db, user.id);
        const usage = await getClickAdsDailyUsage(db, user.id);
        return {
          ...flags,
          clicksCompleted: t.clicksCompleted,
          earnedMillicents: t.earnedMillicents,
          remaining: usage.remaining,
          resetAtMs: usage.resetAtMs,
        };
      };
      const sessionRows = await db
        .select()
        .from(schema.clickAdClicks)
        .where(eq(schema.clickAdClicks.id, args.sessionId));
      const session = sessionRows[0];
      if (!session || session.userId !== user.id)
        throw new Error("Ad session not found — please click a new ad.");
      if (session.status === "credited")
        return result({
          credited: false,
          alreadyCredited: true,
          expired: false,
          tooEarly: false,
          limitReached: false,
          creditedCents: 0,
        });
      if (session.status === "rejected")
        return result({
          credited: false,
          alreadyCredited: false,
          expired: false,
          tooEarly: true,
          limitReached: false,
          creditedCents: 0,
        });
      // Stay-on-ad rule (#30): credit needs BOTH 10+ seconds
      // elapsed since the mint AND 10+ seconds with the TapOne
      // tab hidden/blurred (ad in front). Coming back sooner —
      // or never leaving at all — ends the click with no credit
      // (terminal; the user clicks again for a fresh one). The
      // away claim is capped against the session age (+5s for
      // the parallel mint, which starts at the tap but lands
      // after it) so it cannot claim more away time than the
      // session has existed. Sessions older than the TTL are
      // expired, never credited.
      const sessionAgeMs =
        Date.now() - new Date(session.createdAt).getTime();
      const stayedAwayMs = Math.min(
        args.stayedAwayMs ?? 0,
        sessionAgeMs + 5000,
      );
      if (
        sessionAgeMs > CLICK_ADS_SESSION_TTL_MS ||
        sessionAgeMs < CLICK_ADS_MIN_SECONDS * 1000 ||
        stayedAwayMs < CLICK_ADS_MIN_SECONDS * 1000
      ) {
        await db
          .update(schema.clickAdClicks)
          .set({ status: "rejected" })
          .where(
            and(
              eq(schema.clickAdClicks.id, args.sessionId),
              eq(schema.clickAdClicks.status, "pending"),
            ),
          );
        return result({
          credited: false,
          alreadyCredited: false,
          expired: sessionAgeMs > CLICK_ADS_SESSION_TTL_MS,
          tooEarly: sessionAgeMs <= CLICK_ADS_SESSION_TTL_MS,
          limitReached: false,
          creditedCents: 0,
        });
      }
      // Daily user cap (#52): the cap lives INSIDE the guarded
      // flip as a subquery, so check-and-credit is one atomic
      // UPDATE. Pending sessions do not reduce `remaining`, so
      // several sessions minted while 1 slot was left can all
      // try to complete at once — SQLite serialises the writes
      // and each flip re-counts credited clicks in the rolling
      // 24h window, so exactly the clicks that fit under the
      // cap land and the rest flip nothing. (The old separate
      // usage check let every concurrent completion see the
      // same free slot and all credit.)
      const windowStartMs = Date.now() - CLICK_ADS_WINDOW_MS;
      const flipped = await db
        .update(schema.clickAdClicks)
        .set({ status: "credited", creditedAt: new Date() })
        .where(
          and(
            eq(schema.clickAdClicks.id, args.sessionId),
            eq(schema.clickAdClicks.status, "pending"),
            sql`(select count(*) from ${schema.clickAdClicks} where ${schema.clickAdClicks.userId} = ${user.id} and ${schema.clickAdClicks.status} = 'credited' and ${schema.clickAdClicks.creditedAt} >= ${windowStartMs}) < ${CLICK_ADS_PER_USER_PER_DAY}`,
            // Per-IP ceiling inside the same atomic flip (#41):
            // concurrent completions from many accounts on one
            // connection re-count credited clicks for the mint
            // IP, so the ceiling cannot be raced past. The
            // per-account fallback bucket (no real IP) is exempt
            // — it is already bounded by the account cap.
            sql`(${session.ip} like 'user:%' or (select count(*) from ${schema.clickAdClicks} where ${schema.clickAdClicks.ip} = ${session.ip} and ${schema.clickAdClicks.status} = 'credited' and ${schema.clickAdClicks.creditedAt} >= ${windowStartMs}) < ${CLICK_ADS_PER_IP_PER_DAY})`,
          ),
        )
        .returning({ id: schema.clickAdClicks.id });
      if (flipped.length === 0) {
        // Nothing flipped: either a concurrent request already
        // finished this session, or the cap subquery refused it.
        const nowRows = await db
          .select({ status: schema.clickAdClicks.status })
          .from(schema.clickAdClicks)
          .where(eq(schema.clickAdClicks.id, args.sessionId));
        if (nowRows[0]?.status === "credited")
          return result({
            credited: false,
            alreadyCredited: true,
          expired: false,
            tooEarly: false,
            limitReached: false,
            creditedCents: 0,
          });
        // Still pending (or rejected by a twin limit refusal):
        // the cap is full. End the session so it cannot be
        // completed later when a slot frees up.
        await db
          .update(schema.clickAdClicks)
          .set({ status: "rejected" })
          .where(
            and(
              eq(schema.clickAdClicks.id, args.sessionId),
              eq(schema.clickAdClicks.status, "pending"),
            ),
          );
        return result({
          credited: false,
          alreadyCredited: false,
          expired: false,
          tooEarly: false,
          limitReached: true,
          creditedCents: 0,
        });
      }
      // Whole-cent payout (#41): atomic claim+pay in
      // settleClickAdsCents — a crash can no longer advance the
      // paid marker without paying the cent.
      const creditedCents = await settleClickAdsCents(db, user.id);
      return result({
        credited: true,
        alreadyCredited: false,
        expired: false,
        tooEarly: false,
        limitReached: false,
        creditedCents,
      });
    },
  }),

  listContent: defineAction({
    description:
      "Lists active offerwalls, surveys or games visible in the signed-in user's country (all active items when signed out). With `section` (\"offerwalls\" | \"partners\") it lists the walls whose Admin \"Show in\" choice puts them in that section; with `kind` it lists that kind only. For a signed-in user, partner URLs are personalised: {user_id} is replaced with the user's Offer Token and {transaction_id} with a fresh unique ID.",
    request: z.object({
      token: z.string().max(200).optional(),
      kind: z.enum(["offerwall", "survey", "game"]).optional(),
      section: z.enum(["offerwalls", "partners"]).optional(),
    }),
    response: z.object({ items: z.array(contentShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let countryCode: string | null = null;
      let viewer: UserRow | null = null;
      if (args.token) {
        try {
          viewer = await requireUser(ctx, args.token);
          countryCode = viewer.countryCode;
        } catch {
          countryCode = null;
          viewer = null;
        }
      }
      if (!args.kind && !args.section)
        throw new Error("listContent needs a kind or a section.");
      // Section mode (owner order 2026-11-30): one tab, one section —
      // the Offerwalls and Survey Partners tabs each ask for their own
      // section, and the server returns the walls whose Admin "Show
      // in" choice puts them there. Kind mode is unchanged for the
      // Games tab and every other caller.
      const section = args.section;
      const kind = args.kind;
      const rows = section
        ? await db
            .select()
            .from(schema.contentItems)
            .where(
              and(
                inArray(schema.contentItems.kind, ["offerwall", "survey"]),
                eq(schema.contentItems.active, 1),
              ),
            )
            .orderBy(schema.contentItems.sortOrder, desc(schema.contentItems.id))
        : await db
            .select()
            .from(schema.contentItems)
            .where(
              and(
                eq(schema.contentItems.kind, kind as "offerwall" | "survey" | "game"),
                eq(schema.contentItems.active, 1),
              ),
            )
            .orderBy(schema.contentItems.sortOrder, desc(schema.contentItems.id));
      const visible = rows.filter((r) => {
        if (!visibleInCountry(r.countries, countryCode)) return false;
        // Feed-marker rows are NOT cards: a survey or game row with
        // an Items feed URL exists only so listSurveyFeed /
        // listGameFeed knows which partner feed to pull — its own
        // items arrive through the feed. Showing the row itself
        // renders a phantom card (OfferwallCard with no Offer URL —
        // a dead logo tile), so drop it here, server-side, where its
        // feedUrl is visible. publicContent does not expose feedUrl,
        // so the client cannot tell a marker row from a real wall —
        // that is why this is done here and not in ContentSection.
        // Game rows were already dropped this way; survey rows follow
        // the same rule from 2026-11-30, when a survey feed row's
        // dead card in Survey Partners was removed.
        // A row whose partner has its own dedicated adapter (GemiAd:
        // its own Offers API is the feed, so no Items feed URL is
        // saved) is a marker row too — drop it the same way, or it
        // renders as a dead card in the Games tab.
        // Admin-added walls (no feed URL) are unaffected, and
        // listSurveyFeed / listGameFeed still read the marker rows
        // directly from the DB.
        if (
          ((r.feedUrl ?? "").trim() !== "" ||
            hasDedicatedGameAdapter(partnerKeyOf(r.provider, r.title))) &&
          (r.kind === "survey" || r.kind === "game")
        )
          return false;
        // Section mode: only the walls whose Admin "Show in" choice
        // puts them in this section ("both" shows in both).
        if (section === "offerwalls") {
          const s = r.showIn ?? defaultShowIn(r.kind);
          return s === "offerwalls" || s === "both";
        }
        if (section === "partners") {
          const s = r.showIn ?? defaultShowIn(r.kind);
          return s === "partners" || s === "both";
        }
        return true;
      });
      // One card per partner in Offers / Surveys partners (owner
      // order 2026-11-21): duplicate rows for the same partner —
      // e.g. TheoremReach added twice — collapse to a single card,
      // preferring the featured row. Games are NOT deduped: every
      // game the admin adds shows.
      let deduped = visible;
      if (args.kind !== "game") {
        const kept: typeof visible = [];
        const indexByPartner = new Map<string, number>();
        for (const r of visible) {
          const k = partnerKeyOf(r.provider, r.title);
          const at = indexByPartner.get(k);
          if (at === undefined) {
            indexByPartner.set(k, kept.length);
            kept.push(r);
          } else {
            const existing = kept[at];
            if (existing && existing.featured !== 1 && r.featured === 1)
              kept[at] = r;
          }
        }
        deduped = kept;
      }
      return {
        items: await Promise.all(
          deduped.map(async (r) => {
            const item = publicContent(r);
            // Signed-in users get a short-lived signed /partner-open
            // link (fresh audit #53) - never the raw stored URL.
            // Opening it redirects server-side to the personalised
            // wall URL ({user_id} -> their Offer Token etc.), so the
            // wall still opens with its api_key while no credential
            // ever sits in this payload.
            if (viewer) {
              item.url = r.url
                ? await mintPartnerOpenUrl(db, r.id, viewer.id)
                : "";
            }
            return item;
          }),
        ),
      };
    },
  }),

  listSurveyFeed: defineAction({
    description:
      "The signed-in user's individual surveys, pulled live from every active survey partner the admin has added (TheoremReach, CPX, …) and visible in the user's country: the partner matched them to this user's account/IP, and each entry carries that survey's own entry link, the payout the user will earn (their revenue share) and its length in minutes. Partner walls/websites are never returned — only individual surveys.",
    request: z.object({
      token: z.string().min(1).max(200),
      // The visitor's device + user agent — the survey panels
      // match per person from these (same as the Games tab).
      device: z.enum(["android", "iphone"]).optional(),
      userAgent: z.string().max(512).optional(),
    }),
    response: z.object({ surveys: z.array(surveyFeedItemShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const settings = await getSettings(db);
      const sharePct = settingInt(settings, "user_share_pct") || 70;
      const device: "android" | "iphone" =
        args.device === "iphone" ? "iphone" : "android";
      const rows = await db
        .select()
        .from(schema.contentItems)
        .where(
          and(
            eq(schema.contentItems.kind, "survey"),
            eq(schema.contentItems.active, 1),
          ),
        )
        .orderBy(schema.contentItems.sortOrder, desc(schema.contentItems.id));
      // One feed per partner, from the partners visible in the
      // user's own (login-IP) country — the same IP rule as content.
      const seenPartners = new Set<string>();
      const partners = rows.filter((r) => {
        if (!visibleInCountry(r.countries, user.countryCode)) return false;
        const k = partnerKeyOf(r.provider, r.title);
        if (seenPartners.has(k)) return false;
        seenPartners.add(k);
        return true;
      });
      const feedCtx: PartnerFeedCtx = {
        sharePct,
        theoremReachSecret: settings["theoremreach_secret"] ?? "",
        device,
        userAgent: args.userAgent?.trim() ?? "",
      };
      const perPartner = await Promise.all(
        partners.map((p) => surveyFeedForPartner(p, user, feedCtx)),
      );
      const byUrl = new Map<string, SurveyFeedItem>();
      for (const s of perPartner.flat())
        if (!byUrl.has(s.url)) byUrl.set(s.url, s);
      // Partners return their items in the order they recommend
      // showing them (TheoremReach is explicit about this) — keep
      // that order; do not re-sort by payout.
      const surveys = [...byUrl.values()].slice(0, 100);
      return { surveys };
    },
  }),

  listGameFeed: defineAction({
    description:
      "The signed-in user's individual games, pulled live from every active game partner that exposes an items feed (Admin → Content → Items feed URL) and visible in the user's country: each entry carries that game's own link and the payout the user will earn (their revenue share). This is how a game WALL's own games reach the same Games tab as admin-added games (listContent), with the same per-user IP/country matching and the same callback crediting on completion.",
    request: z.object({
      token: z.string().min(1).max(200),
      // The Games tab's Android/iOS toggle — any device-aware feed
      // is asked for this device's games.
      device: z.enum(["android", "iphone"]).optional(),
      userAgent: z.string().max(512).optional(),
    }),
    response: z.object({ games: z.array(surveyFeedItemShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const settings = await getSettings(db);
      const device: "android" | "iphone" =
        args.device === "iphone" ? "iphone" : "android";
      // GemiAd's placement id is the path segment of its wall URL in
      // Admin → Content (gemiwall.com/<placementId>/{user_id}). It is
      // public, never a secret.
      const wallRows = await db
        .select()
        .from(schema.contentItems)
        .where(
          and(
            eq(schema.contentItems.kind, "offerwall"),
            eq(schema.contentItems.active, 1),
          ),
        );
      const gemiadWall = wallRows.find((r) =>
        partnerKeyOf(r.provider, r.title).includes("gemiad"),
      );
      const gemiadPlacementId =
        gemiadWall?.url.match(/gemiwall\.com\/([A-Za-z0-9]+)/)?.[1] ?? "";
      // PubScale's App ID is the app_id query param of its wall URL in
      // Admin → Content (wow.pubscale.com?app_id=…). It is public,
      // never a secret.
      const pubscaleWall = wallRows.find((r) =>
        partnerKeyOf(r.provider, r.title).includes("pubscale"),
      );
      const pubscaleAppId =
        pubscaleWall?.url.match(/[?&]app_id=([0-9]+)/)?.[1] ?? "";
      const feedCtx: PartnerFeedCtx = {
        sharePct: settingInt(settings, "user_share_pct") || 70,
        theoremReachSecret: settings["theoremreach_secret"] ?? "",
        gemiadApiKey: settings["gemiad_secret_key"] ?? "",
        gemiadPlacementId,
        pubscalePubKey: settings["pubscale_pub_key"] ?? "",
        pubscaleAppId,
        device,
        userAgent: args.userAgent?.trim() ?? "",
      };
      const rows = await db
        .select()
        .from(schema.contentItems)
        .where(
          and(
            eq(schema.contentItems.kind, "game"),
            eq(schema.contentItems.active, 1),
          ),
        )
        .orderBy(schema.contentItems.sortOrder, desc(schema.contentItems.id));
      // One feed per partner, from the partners visible in the
      // user's own (login-IP) country — the same IP rule as surveys.
      const seenPartners = new Set<string>();
      const partners = rows.filter((r) => {
        // A dedicated adapter (GemiAd) needs no Items feed URL — the
        // wall's own API is the feed. Every other game partner lists
        // only with a feed URL saved.
        const k = partnerKeyOf(r.provider, r.title);
        if (!r.feedUrl && !hasDedicatedGameAdapter(k)) return false;
        if (!visibleInCountry(r.countries, user.countryCode)) return false;
        if (seenPartners.has(k)) return false;
        seenPartners.add(k);
        return true;
      });
      const perPartner = await Promise.all(
        partners.map((p) => gameFeedForPartner(p, user, feedCtx)),
      );
      return { games: dedupeFeedGamesByName(perPartner.flat()).slice(0, 100) };
    },
  }),

  // Completed-goal ticks for the Games-tab popup — WALL-AGNOSTIC
  // (owner order 2026-12-07; replaces the old single-wall tick path,
  // which went away with that wall): the popup shows a
  // green Done tick on a goal row only when that goal's amount was
  // actually credited to this user. The match is by offer id +
  // goal/event id against the user's CREDITED postbacks, read from
  // postbacks.rawJson in both shapes it is stored in:
  //   - top-level keys (GemiAd: offerId + eventId, stored flat by
  //     gemiadCallback);
  //   - nested params (generic partnerCallback stores { partner,
  //     params } — a callback URL that carries &offerId=…&goalId=…
  //     or &eventId=… lands there).
  // A goal with no matching credited postback stays unticked —
  // ticks are never shown from guesswork. A reversal does not
  // untick: the original postback row stays "credited" (the
  // reversal is a separate transaction), so a tick earned by a
  // real credit stays — the same rule the old path had.
  getCompletedGameGoals: defineAction({
    description:
      "The goal ids this user already completed for one game — the popup ticks those rows. Matches the user's credited postbacks by offer id + goal/event id, for whichever wall the game came from. Only real credited payments ever tick a row.",
    request: z.object({
      token: z.string().min(1).max(200),
      // The partner's own offer id, as carried by the feed item
      // (the `id` in the partner's feed response).
      offerId: z.string().min(1).max(200),
      // The game's own goal steps (id + the amount the step pays,
      // in user cents), as shown in the popup. Only used for
      // PubScale: its callback carries no goal id, so a goal ticks
      // when the offer matched AND the credited amount matches the
      // step's amount (see the handler). Other walls keep the
      // id-match above; this field is optional and ignored for them.
      goals: z
        .array(z.object({ goalId: z.string(), amountCents: z.number() }))
        .optional(),
    }),
    response: z.object({
      completedGoalIds: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const credited = await db
        .select()
        .from(schema.postbacks)
        .where(
          and(
            eq(schema.postbacks.userId, user.id),
            eq(schema.postbacks.status, "credited"),
            gt(schema.postbacks.creditedCents, 0),
          ),
        )
        .orderBy(desc(schema.postbacks.id))
        // No offerId column exists on postbacks (the id lives inside
        // rawJson), so the offer match stays in JS below. The cap is
        // 5000, not 200, so a user with hundreds of credited
        // completions never loses ticks for older games (audit fix
        // 2026-12-07, M2).
        .limit(5000);
      const done = new Set<string>();
      // PubScale credited amounts for this offer, by offer id:
      // PubScale's callback carries no goal id, so its goals can
      // only tick by amount (see below). Only rows whose stored
      // network is PubScale ever feed this map.
      const pubscaleAmounts = new Map<string, number[]>();
      for (const row of credited) {
        try {
          const parsed = JSON.parse(row.rawJson) as Record<
            string,
            unknown
          >;
          if (!parsed || typeof parsed !== "object") continue;
          // Both stored shapes: the flat keys (GemiAd) and the
          // nested params (generic partnerCallback).
          const shapes: Record<string, unknown>[] = [parsed];
          const params = parsed["params"];
          if (params && typeof params === "object")
            shapes.push(params as Record<string, unknown>);
          for (const rec of shapes) {
            const oid = rec["offerId"] ?? rec["offer_id"];
            if (oid !== args.offerId) continue;
            if (
              parsed["network"] === "PubScale" &&
              typeof oid === "string"
            ) {
              const list = pubscaleAmounts.get(oid) ?? [];
              list.push(row.creditedCents);
              pubscaleAmounts.set(oid, list);
            }
            const gid =
              rec["eventId"] ??
              rec["event_id"] ??
              rec["goalId"] ??
              rec["goal_id"];
            if (typeof gid === "string" && gid.trim())
              done.add(gid.trim());
          }
        } catch {
          // A malformed stored row must never break the popup.
        }
      }
      // PubScale amount-match (owner rule 2026-12-07): the PubScale
      // callback echoes c1=<offer id> but no goal id, so a goal
      // ticks when the offer matched AND the credited amount equals
      // the step's amount (±1 cent for rounding). A real credit is
      // still required — an unmatched amount never ticks. Edge case,
      // documented: two goals in one offer sharing the same amount
      // both tick when either one pays.
      for (const goal of args.goals ?? []) {
        if (done.has(goal.goalId)) continue;
        const amounts = pubscaleAmounts.get(args.offerId) ?? [];
        if (amounts.some((c) => Math.abs(c - goal.amountCents) <= 1))
          done.add(goal.goalId);
      }
      return { completedGoalIds: [...done] };
    },
  }),

  getDashboard: defineAction({
    description:
      "Dashboard summary for the signed-in user: balance, totals, recent activity, pending withdrawals.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      user: userShape,
      pendingWithdrawals: z.number(),
      referralCount: z.number(),
      affiliateEarnedCents: z.number(),
      // Per-USD exchange rate for the user's chosen display currency
      // (1 for USD). The client converts every shown amount with it.
      currencyRate: z.number(),
      recent: z.array(
        z.object({
          id: z.number(),
          kind: z.string(),
          amountCents: z.number(),
          note: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      // Daily Contest: settle any finished UTC day now, so prizes land
      // on the first dashboard visit after midnight even if nobody
      // opens the Contest tab. Best-effort — a settlement failure must
      // never break the dashboard.
      await settleDueDailyContestsBestEffort(db);
      // Affiliate Contest: same, for finished UTC weeks.
      await settleDueAffiliateContestsBestEffort(db);
      const pending = await db
        .select()
        .from(schema.withdrawals)
        .where(
          and(
            eq(schema.withdrawals.userId, user.id),
            eq(schema.withdrawals.status, "pending"),
          ),
        );
      const referrals = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.referredById, user.id));
      const txns = await db
        .select()
        .from(schema.transactions)
        .where(
          and(
            eq(schema.transactions.userId, user.id),
            ne(schema.transactions.amountCents, 0),
            // #35: internal Click Ads cent rows never show.
            ne(schema.transactions.kind, "click_ads"),
          ),
        )
        .orderBy(desc(schema.transactions.id))
        .limit(8);
      const affiliateEarned = txns
        .filter((t) => t.kind === "affiliate_earning")
        .reduce((sum, t) => sum + t.amountCents, 0);
      const allAffiliate = await db
        .select()
        .from(schema.transactions)
        .where(
          and(
            eq(schema.transactions.userId, user.id),
            eq(schema.transactions.kind, "affiliate_earning"),
          ),
        );
      // Manual "Affiliate earnings" balance adds (adminAdjustBalance
      // with countsIn "affiliate") count in this total only — see
      // manualAffiliateEarnedCents. They are not affiliate_earning
      // transactions, so they never count toward the Weekly Check-in
      // goal or either contest.
      const manualAffiliate = await manualAffiliateEarnedCents(db, user.id);
      const dashSettings = await getSettings(db);
      const dashFxRates = await getFxRates(db, dashSettings);
      return {
        user: publicUser(
          user,
          levelConfigFrom(dashSettings).titles,
          welcomeBonusAmountFrom(dashSettings),
          welcomeBonusEnabledFrom(dashSettings),
          faceVerificationEnabledFrom(dashSettings),
        ),
        pendingWithdrawals: pending.length,
        referralCount: referrals.length,
        affiliateEarnedCents:
          (allAffiliate.reduce((sum, t) => sum + t.amountCents, 0) ||
            affiliateEarned) + manualAffiliate,
        currencyRate: rateForCurrency(dashFxRates, normalizeCurrency(user.currency)),
        recent: txns.map((t) => ({
          id: t.id,
          kind: t.kind,
          amountCents: t.amountCents,
          note: t.note,
          createdAt: t.createdAt.toISOString(),
        })),
      };
    },
  }),

  getWithdrawInfo: defineAction({
    description:
      "Withdraw methods for the user's locked country — the built-in methods for that country plus any extra methods the owner added for it in the admin panel (chosen server-side; the country itself is never sent to the user's client) — the minimum withdrawal, balance, and the user's own withdrawal requests.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      balanceCents: z.number(),
      minWithdrawCents: z.number(),
      // The user's chosen display currency + its per-USD rate, so the
      // Withdraw tab shows the minimum, the balance and past requests
      // in that currency — and converts an amount typed in that
      // currency back to USD cents before sending the request.
      currency: z.string(),
      currencyRate: z.number(),
      methods: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          imageUrl: z.string().nullable(),
          fields: z.array(z.object({ key: z.string(), label: z.string() })),
        }),
      ),
      withdrawals: z.array(withdrawalShape),
      faceVerified: z.boolean(),
      faceVerificationStatus: z.enum(["none", "required", "pending"]),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const user = await requireUser(ctx, args.token);
      const rows = await db
        .select()
        .from(schema.withdrawals)
        .where(eq(schema.withdrawals.userId, user.id))
        .orderBy(desc(schema.withdrawals.id))
        .limit(50);
      const customLabels = await customMethodLabels(db);
      const fxRates = await getFxRates(db, settings);
      return {
        balanceCents: user.balanceCents,
        minWithdrawCents: settingInt(settings, "min_withdraw_cents"),
        currency: normalizeCurrency(user.currency),
        currencyRate: rateForCurrency(fxRates, normalizeCurrency(user.currency)),
        methods: await methodsForCountryWithCustom(db, user.countryCode),
        withdrawals: rows.map((r) => publicWithdrawal(r, customLabels)),
        // Face verification state for the Withdraw tab (owner order
        // 2026-12-02): hidden as "none" while the Admin toggle is OFF.
        faceVerified: user.faceVerified === 1,
        faceVerificationStatus: faceVerificationEnabledFrom(settings)
          ? (user.faceVerificationStatus as "none" | "required" | "pending")
          : "none",
      };
    },
  }),

  requestWithdrawal: defineAction({
    description:
      "Creates a withdrawal request: validates the method against the user's country, holds the amount from the balance, sends it to the admin queue, and tells the user by bell notification at once.",
    request: z.object({
      token: z.string().min(1).max(200),
      amountCents: z.number().int().positive().max(100_000_000),
      method: z.string().min(1).max(40),
      details: z.record(z.string().max(60), z.string().trim().min(1).max(200)),
    }),
    response: z.object({ withdrawal: withdrawalShape, verificationRequired: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const user = await requireUser(ctx, args.token);
      const min = settingInt(settings, "min_withdraw_cents");
      if (args.amountCents < min)
        throw new Error(
          `Minimum withdrawal is $${(min / 100).toFixed(2)}.`,
        );
      if (args.amountCents > user.balanceCents)
        throw new Error("Amount is more than your available balance.");
      const allowed = await methodsForCountryWithCustom(db, user.countryCode);
      const method = allowed.find((m) => m.id === args.method);
      if (!method)
        throw new Error("That payment method is not available for your account.");
      for (const field of method.fields) {
        if (!args.details[field.key]?.trim())
          throw new Error(`Please fill in: ${field.label}.`);
        // Fresh audit #27 (owner-scoped): email payout fields only
        // need "@" with something before/after — nothing else is
        // format-checked.
        if (
          isEmailPayoutField(field) &&
          !hasEmailAtSign(args.details[field.key] ?? "")
        )
          throw new Error("Enter a valid email address.");
      }
      // A withdrawal already held for a face scan: return it instead
      // of creating a second one, and do not notify again. The scan
      // state on the user row decides whether the Verify screen opens.
      const [existingHeld] = await db
        .select()
        .from(schema.withdrawals)
        .where(
          and(
            eq(schema.withdrawals.userId, user.id),
            eq(schema.withdrawals.status, "awaiting_verification"),
          ),
        )
        .orderBy(desc(schema.withdrawals.id))
        .limit(1);
      if (existingHeld) {
        // Audit fix #8: a held withdrawal is only handed back for an
        // identical retry. A different amount/method/details must
        // never silently return the old held withdrawal as if the
        // new request had been accepted.
        let heldDetails: Record<string, string> = {};
        try { heldDetails = JSON.parse(existingHeld.detailsJson || "{}"); } catch { heldDetails = {}; }
        const sameDetails =
          Object.keys(heldDetails).length === Object.keys(args.details).length &&
          Object.entries(args.details).every(([k, v]) => heldDetails[k] === v);
        if (
          existingHeld.amountCents !== args.amountCents ||
          existingHeld.method !== method.id ||
          !sameDetails
        )
          throw new Error(
            "You already have a withdrawal waiting for face verification. Complete the face scan first — its amount and payment details cannot be changed.",
          );
        return {
          withdrawal: publicWithdrawal(existingHeld, await customMethodLabels(db)),
          verificationRequired: user.faceVerificationStatus === "required",
        };
      }
      // Audit fix #8 (idempotency): an identical pending withdrawal
      // created in the last 2 minutes is a retry of the same request
      // (double tap / lost response / crash after commit) — hand the
      // same withdrawal back instead of deducting a second time.
      const [recentSame] = await db
        .select()
        .from(schema.withdrawals)
        .where(
          and(
            eq(schema.withdrawals.userId, user.id),
            eq(schema.withdrawals.status, "pending"),
            eq(schema.withdrawals.amountCents, args.amountCents),
            eq(schema.withdrawals.method, method.id),
            eq(schema.withdrawals.detailsJson, JSON.stringify(args.details)),
            gte(schema.withdrawals.createdAt, new Date(Date.now() - 2 * 60 * 1000)),
          ),
        )
        .orderBy(desc(schema.withdrawals.id))
        .limit(1);
      if (recentSame) {
        return {
          withdrawal: publicWithdrawal(recentSame, await customMethodLabels(db)),
          verificationRequired: false,
        };
      }
      // Audit fix #8: cap withdrawal requests per account (generous —
      // a real user withdraws rarely; this only brakes hammering).
      checkRateLimit("withdrawal", String(user.id), 10, HOUR_MS, RATE_LIMIT_MESSAGE);
      // Face verification at withdrawal (owner order 2026-12-02, scope
      // corrected the same day; DEFAULT changed 2026-12-02 ~01:45 PST
      // — the toggle is ON when it goes live, the owner turns it OFF
      // from Admin any time): when ON, EVERY unverified user — old or
      // new, first withdrawal or any later one — must complete a face
      // scan before their withdrawal can go through. The trigger is
      // ONLY this Continue click, after the user entered payment
      // details + amount: nothing about verification exists anywhere
      // before it. The scan is owed exactly once per user: once the
      // owner approves, face_verified = 1 and this gate never fires
      // again. While the toggle is OFF the gate is completely inactive.
      const faceOn = faceVerificationEnabledFrom(settings);
      const needsFaceVerification = faceOn && user.faceVerified !== 1;
      const withdrawalStatus = needsFaceVerification ? "awaiting_verification" : "pending";
      // Audit fix #8 (withdrawal crash atomicity): the balance
      // deduction, the withdrawal row, the History hold row, the
      // face-scan state and both bell notifications now commit in
      // ONE db.batch transaction. Before, the balance was deducted
      // first and the withdrawal inserted afterwards, so a crash in
      // between took the money with no withdrawal for Admin to see.
      // Each insert is chained on SQLite changes()=1 — it only lands
      // when the previous statement actually wrote its row — so an
      // insufficient balance writes nothing at all, and any failure
      // (e.g. the unique held-withdrawal index) rolls the deduction
      // back with everything else. No refund path is needed.
      const nowMs = Date.now();
      const chained = () =>
        and(eq(schema.users.id, user.id), sql`changes() = 1`);
      const statements: BatchItem<"sqlite">[] = [
        db
          .update(schema.users)
          .set({
            balanceCents: sql`${schema.users.balanceCents} - ${args.amountCents}`,
            ...(needsFaceVerification
              ? { faceVerificationStatus: "required" as const }
              : {}),
          })
          .where(
            and(
              eq(schema.users.id, user.id),
              gte(schema.users.balanceCents, args.amountCents),
            ),
          )
          .returning({ id: schema.users.id }),
        db
          .insert(schema.withdrawals)
          .select(
            db
              .select({
                id: sql<number>`NULL`.as("id"),
                userId: sql<number>`${user.id}`.as("user_id"),
                amountCents: sql<number>`${args.amountCents}`.as("amount_cents"),
                method: sql<string>`${method.id}`.as("method"),
                detailsJson: sql<string>`${JSON.stringify(args.details)}`.as("details_json"),
                status: sql<"pending" | "awaiting_verification">`${withdrawalStatus}`.as("status"),
                adminNote: sql<string>`''`.as("admin_note"),
                createdAt: sql<Date>`${nowMs}`.as("created_at"),
                decidedAt: sql<Date | null>`NULL`.as("decided_at"),
              })
              .from(schema.users)
              .where(chained()),
          )
          .returning({ id: schema.withdrawals.id }),
        db.insert(schema.transactions).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              userId: sql<number>`${user.id}`.as("user_id"),
              kind: sql<"withdrawal_hold">`'withdrawal_hold'`.as("kind"),
              amountCents: sql<number>`${-args.amountCents}`.as("amount_cents"),
              note: sql<string>`${`Withdrawal requested via ${method.label}`}`.as("note"),
              refId: sql<number | null>`NULL`.as("ref_id"),
              createdAt: sql<Date>`${nowMs}`.as("created_at"),
            })
            .from(schema.users)
            .where(chained()),
        ),
      ];
      if (needsFaceVerification) {
        // Bell notification tapping through to the face-scan screen;
        // the email follows after the batch commits.
        statements.push(
          db.insert(schema.announcements).select(
            db
              .select({
                id: sql<number>`NULL`.as("id"),
                kind: sql<"face_verification">`'face_verification'`.as("kind"),
                userId: sql<number | null>`${user.id}`.as("user_id"),
                title: sql<string>`'Verify your identity'`.as("title"),
                body: sql<string>`'Your withdrawal needs a quick face scan. Tap here to start the scan.'`.as("body"),
                target: sql<string | null>`'face-verification'`.as("target"),
                expiresAt: sql<Date | null>`NULL`.as("expires_at"),
                createdAt: sql<Date>`${nowMs}`.as("created_at"),
                updatedAt: sql<Date>`${nowMs}`.as("updated_at"),
              })
              .from(schema.users)
              .where(chained()),
          ),
        );
      }
      // Bell notification on EVERY successful submit (owner order
      // 2026-12-06), separate from the face-verification bell above.
      statements.push(
        db.insert(schema.announcements).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              kind: sql<"withdrawal">`'withdrawal'`.as("kind"),
              userId: sql<number | null>`${user.id}`.as("user_id"),
              title: sql<string>`'Withdrawal request submitted'`.as("title"),
              body: sql<string>`'Your withdrawal request has been submitted. You will receive your withdrawal within 5 days.'`.as("body"),
              target: sql<string | null>`'withdraw'`.as("target"),
              expiresAt: sql<Date | null>`NULL`.as("expires_at"),
              createdAt: sql<Date>`${nowMs}`.as("created_at"),
              updatedAt: sql<Date>`${nowMs}`.as("updated_at"),
            })
            .from(schema.users)
            .where(chained()),
        ),
      );
      const [first, ...rest] = statements;
      let createdId: number | null = null;
      try {
        if (first) {
          const results = await db.batch([first, ...rest]);
          createdId = (results[1] as { id: number }[] | undefined)?.[0]?.id ?? null;
        }
      } catch (err) {
        // The whole batch rolled back — balance untouched. #70 race:
        // two simultaneous requests from an unverified user — the
        // unique held-withdrawal index lets only one
        // awaiting_verification row exist; the loser gets the
        // winner's held withdrawal back, never a second hold.
        if (needsFaceVerification) {
          const [heldNow] = await db.select().from(schema.withdrawals)
            .where(and(
              eq(schema.withdrawals.userId, user.id),
              eq(schema.withdrawals.status, "awaiting_verification"),
            )).orderBy(desc(schema.withdrawals.id)).limit(1);
          if (heldNow) {
            return {
              withdrawal: publicWithdrawal(heldNow, await customMethodLabels(db)),
              verificationRequired: user.faceVerificationStatus !== "pending",
            };
          }
        }
        throw err;
      }
      if (createdId == null)
        throw new Error("Amount is more than your available balance.");
      const [created] = await db.select().from(schema.withdrawals)
        .where(eq(schema.withdrawals.id, createdId)).limit(1);
      if (!created) throw new Error("Withdrawal could not be saved.");
      if (needsFaceVerification)
        await sendFaceVerificationEmail(user, "required");
      ctx.invalidateQueries();
      return {
        withdrawal: publicWithdrawal(created, await customMethodLabels(db)),
        verificationRequired: needsFaceVerification,
      };
    },
  }),

  getHistory: defineAction({
    description: "The signed-in user's full money history: earnings, commissions, withdrawal holds, approvals and refunds. Admin balance adjustments are NEVER listed here (owner order 2026-11-30): the user only sees the changed balance/total, never an 'admin adjusted' row. The one exception is the PubScale chargeback, which reuses the admin_adjust kind — its note always contains 'chargeback', so it stays visible, exactly as its own description promises.",
    request: z.object({
      token: z.string().min(1).max(200),
      limit: z.number().int().positive().max(100).default(50),
      // Paged reads (owner order 2026-12-07): the full History page
      // loads 100 entries at a time and asks for the next page as the
      // user scrolls, so ALL of a user's history is reachable — even
      // 100,000 entries — without ever rendering them all at once.
      // The 100-per-page cap stays (one page at a time); there is no
      // cap on the total reachable through paging. Old entries are
      // never deleted — this is display-only.
      offset: z.number().int().nonnegative().default(0),
    }),
    response: z.object({
      entries: z.array(
        z.object({
          id: z.number(),
          kind: z.string(),
          amountCents: z.number(),
          note: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const rows = await db
        .select()
        .from(schema.transactions)
        .where(
          and(
            eq(schema.transactions.userId, user.id),
            // Zero-amount rows are hidden — except the withdrawal
            // approval row (kind "withdrawal_approved", owner order
            // 2026-12-06) and the face-verification approval row
            // (kind "face_verification", Demo 7 patch, owner order
            // 2026-12-07) and the three rejection rows (kinds
            // "proof_rejected", "face_verification_rejected" and
            // "withdrawal_rejected", owner order 2026-12-09): all
            // carry amount 0 on purpose, because the money already
            // left as the withdrawal_hold at request time (or, for
            // verification/rejection, no money moves at all), and
            // approving/rejecting must never double-count. Every
            // other consumer sums by kind and/or amount > 0, so these
            // rows change no totals anywhere.
            sql`(${schema.transactions.amountCents} <> 0 OR ${schema.transactions.kind} = 'withdrawal_approved' OR ${schema.transactions.kind} = 'face_verification' OR ${schema.transactions.kind} = 'proof_rejected' OR ${schema.transactions.kind} = 'face_verification_rejected' OR ${schema.transactions.kind} = 'withdrawal_rejected')`,
            // Admin balance adjustments are NEVER shown in the
            // user's History (owner order 2026-11-30): the user
            // only sees the changed balance/total. The one
            // exception is the PubScale chargeback, which REUSES
            // the admin_adjust kind — its note always contains
            // "chargeback" (see pubscaleChargeback), so it stays
            // visible, and chargebackRatePct counts exactly those
            // rows. Filtering is done here in SQL (not after the
            // limit) so the page still fills with real entries.
            sql`(${schema.transactions.kind} <> 'admin_adjust' OR lower(${schema.transactions.note}) LIKE '%chargeback%')`,
            // #35: internal Click Ads cent rows never show in History.
            ne(schema.transactions.kind, "click_ads"),
          ),
        )
        // Order by time, not by id: rows can be backdated (seeded,
        // settled, or approved later with an earlier timestamp), so
        // id order is not time order. The client groups entries by
        // calendar day assuming newest-first; id order split same-day
        // entries into two groups and the "Today" heading appeared
        // twice (fixed 2026-12-08). id is only the tiebreak.
        .orderBy(desc(schema.transactions.createdAt), desc(schema.transactions.id))
        .limit(args.limit)
        .offset(args.offset);
      return {
        entries: rows.map((t) => ({
          id: t.id,
          kind: t.kind,
          amountCents: t.amountCents,
          note: t.note,
          createdAt: t.createdAt.toISOString(),
        })),
      };
    },
  }),


  getAffiliate: defineAction({
    description:
      "The user's referral code, the withdrawal commission rates (first withdrawal % / lifetime withdrawal %), and the COMPLETE referral table: every user who signed up with this user's invite link (no limit, nothing hidden — old and new signups), each with their name, signup date, whether they have taken their first withdrawal yet, their own total earnings, and the total commission this user earned from that referral. Each referral also carries their live profile picture (pictureUrl, read from the users table so a changed photo shows) and a letterAvatar for email-signup users with no photo.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      referralCode: z.string(),
      firstWithdrawalPct: z.number(),
      lifetimePct: z.number(),
      totalCommissionCents: z.number(),
      referrals: z.array(
        z.object({
          name: z.string(),
          joinedAt: z.string(),
          firstWithdrawalDone: z.boolean(),
          totalEarnedCents: z.number(),
          earnedForYouCents: z.number(),
          pictureUrl: z.string().nullable(),
          letterAvatar: z.object({ letter: z.string(), colorIndex: z.number() }).nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const user = await requireUser(ctx, args.token);
      // EVERY signup made with this user's invite link — no limit and
      // no filtering: the inviter sees all of them.
      const refs = await db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          email: schema.users.email,
          loginMethod: schema.users.loginMethod,
          pictureUrl: schema.users.pictureUrl,
          createdAt: schema.users.createdAt,
          totalEarnedCents: schema.users.totalEarnedCents,
        })
        .from(schema.users)
        .where(eq(schema.users.referredById, user.id))
        .orderBy(desc(schema.users.id));
      // All withdrawal commission this user has ever received,
      // attributed per referral via refId (kind affiliate_earning —
      // the withdrawal-based commission rows).
      // #28: commission aggregated in SQL per referral — no
      // 10,000-transaction cap that dropped older commissions.
      const commissionRows = await db
        .select({
          refId: schema.transactions.refId,
          total: sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
        })
        .from(schema.transactions)
        .where(
          and(
            eq(schema.transactions.userId, user.id),
            eq(schema.transactions.kind, "affiliate_earning"),
          ),
        )
        .groupBy(schema.transactions.refId);
      const perRef = new Map<number, number>();
      let commissionTotal = 0;
      for (const t of commissionRows) {
        commissionTotal += Number(t.total);
        if (t.refId != null) perRef.set(t.refId, Number(t.total));
      }
      // First-withdrawal status per referral: has this invitee had ANY
      // approved withdrawal yet? (Old and new invitees alike.)
      const refIds = refs.map((r) => r.id);
      const withdrawn = new Set<number>();
      if (refIds.length > 0) {
        const approved = await db
          .select({ userId: schema.withdrawals.userId })
          .from(schema.withdrawals)
          .where(
            and(
              eq(schema.withdrawals.status, "approved"),
              inArray(schema.withdrawals.userId, refIds),
            ),
          )
          .groupBy(schema.withdrawals.userId);
        for (const w of approved) withdrawn.add(w.userId);
      }
      // Manual "Affiliate earnings" balance adds (adminAdjustBalance
      // with countsIn "affiliate") count in the TOTAL below only —
      // never against one single referral (there is no invitee behind
      // them) and never toward the Weekly Check-in goal or contests.
      // See manualAffiliateEarnedCents.
      const manualAffiliate = await manualAffiliateEarnedCents(db, user.id);
      return {
        referralCode: user.referralCode,
        firstWithdrawalPct: settingInt(settings, "affiliate_earning_pct"),
        lifetimePct: settingInt(settings, "affiliate_spending_pct"),
        totalCommissionCents: commissionTotal + manualAffiliate,
        referrals: refs.map((r) => ({
          name: r.name,
          joinedAt: r.createdAt.toISOString(),
          firstWithdrawalDone: withdrawn.has(r.id),
          totalEarnedCents: r.totalEarnedCents,
          earnedForYouCents: perRef.get(r.id) ?? 0,
          pictureUrl: r.pictureUrl ?? null,
          letterAvatar: letterAvatarFor(r),
        })),
      };
    },
  }),

  sendHelpMessage: defineAction({
    description:
      "Sends a help message from the signed-in user to the admin inbox. A screenshot/photo (PNG/JPG/WebP, under 2 MB) is REQUIRED (owner order 2026-11-28) and stored as a site blob. The user's Offer Token is REQUIRED too (owner order 2026-11-30): it is stored on the appeal and shown to the admin in the Inbox thread next to the sender's details, so a token that does not match the sender's account stands out. The appeal starts as Pending until the admin approves it, and a copy is emailed to the business inbox (info@tapone.store) when RESEND_API_KEY is set.",
    request: z.object({
      token: z.string().min(1).max(200),
      subject: z.string().trim().min(1).max(120),
      body: z.string().trim().min(1).max(2000),
      offerToken: z.string().trim().min(1).max(40),
      imageDataBase64: z.string().min(1).max(3_000_000),
      imageMimeType: z.string().min(1).max(60),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      checkRateLimit("upload-user", String(user.id), 30, HOUR_MS, RATE_LIMIT_MESSAGE);
      // #29: Help has its own tighter cap — every message lands in
      // the Admin inbox AND emails the owner, so 30/hour was an
      // inbox/mail flood. 10/hour is far above real help use.
      checkRateLimit(
        "help-user",
        String(user.id),
        HELP_MAX_PER_HOUR,
        HOUR_MS,
        "Too many messages — please try again later.",
      );
      // Photo is REQUIRED (owner order 2026-11-28): the request
      // schema above already rejects a missing photo, and the
      // client blocks sending without one — this handler is the
      // server-side enforcement for any other caller.
      let imageUrl: string | null = null;
      const { bytes, mimeType } = decodeImageUpload(
        args.imageDataBase64,
        args.imageMimeType,
      );
      if (bytes.length === 0 || bytes.length > 2_200_000)
        throw new Error("That image is too large — please pick one under 2 MB.");
      await checkStoredUploadDailyQuota(db, user.id);
      const key = `help/user-${user.id}-${randomBytes(16).toString("hex")}`;
      // #29 orphan cleanup: if anything after the blob write fails,
      // the stored file is deleted again — no ownerless files pile
      // up in storage that no row points at.
      let inserted: { id: number }[];
      try {
        await ctx.blobs.put(key, bytes, { contentType: mimeType });
        imageUrl = await ctx.blobs.getUrl(key);
        inserted = await db
          .insert(schema.messages)
        .values({
          userId: user.id,
          sender: "user",
          subject: args.subject,
          body: args.body,
          imageUrl,
          // Offer Token the user typed into the Help form (required):
          // the admin sees it in the Inbox thread next to the
          // sender's details. A token that does not match the
          // sender's own Offer Token is still accepted — the message
          // is never blocked for it; the mismatch is flagged to the
          // admin in adminGetThread instead.
          offerToken: args.offerToken,
          status: "pending",
          readByAdmin: 0,
          readByUser: 1,
        })
          .returning({ id: schema.messages.id });
      } catch (err) {
        await ctx.blobs.delete(key).catch(() => {});
        throw err;
      }
      // Email copy to the business inbox — best effort: a mail failure
      // must never lose the appeal itself.
      await notifyHelpByEmail({
        userName: user.name,
        userEmail: user.email,
        subject: args.subject,
        body: args.body,
        imageUrl,
        messageId: inserted[0]?.id ?? 0,
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  sendSupportMessage: defineAction({
    description:
      "Public Support form (owner order 2026-12-13): ANYONE can send from the footer Support link — no sign-up/log-in, no Offer Token, no live chat, no image. Fields only: country (any country, sender chooses their own), email (so the owner can reply back) and message text. Saved to Admin → Inbox (Public Support) and emailed to info@tapone.store with country + email + message. A signed-in sender's token is optional and only links the message to their account for reference. Rate limited per connection.",
    request: z.object({
      token: z.string().min(1).max(200).optional(),
      countryCode: z.string().trim().length(2),
      countryName: z.string().trim().min(1).max(80),
      email: z.string().trim().min(3).max(254),
      body: z.string().trim().min(1).max(2000),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const email = normalizeEmail(args.email);
      if (!email) throw new Error("Enter a valid email address.");
      const countryCode = args.countryCode.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(countryCode))
        throw new Error("Please choose your country.");
      // #29: cap BOTH the connection and the sender email. Before,
      // only one key was checked (IP when present), so rotating IPs
      // with one email — or emails on one IP — dodged the cap and
      // every message also emailed the owner inbox.
      const ip = clientIpFromCtx(ctx);
      if (ip) checkSupportRate(`ip:${ip}`);
      checkSupportRate(`email:${email}`);
      const db = ctx.db<typeof schema>();
      let userId: number | null = null;
      if (args.token) {
        try {
          const user = await requireUser(ctx, args.token);
          userId = user.id;
        } catch {
          userId = null;
        }
      }
      const inserted = await db
        .insert(schema.supportMessages)
        .values({
          userId,
          countryCode,
          countryName: args.countryName.trim(),
          email,
          body: args.body,
          readByAdmin: 0,
        })
        .returning({ id: schema.supportMessages.id });
      await notifyHelpByEmail({
        userName: args.countryName.trim(),
        userEmail: email,
        subject: "Public Support — " + args.countryName.trim(),
        body:
          "Country: " + args.countryName.trim() + " (" + countryCode + ")\n" +
          "Email: " + email + "\n\n" + args.body,
        imageUrl: null,
        messageId: inserted[0]?.id ?? 0,
        label: "Support message",
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------------- live chat
  //
  // Public Live Chat inside Help: one shared room where all signed-in
  // users can message each other. Messages are plain text (max 1000
  // chars) and show the sender's name + current profile picture. The
  // chat only loads when the user opens it (lazy) and refreshes every
  // few seconds while open. A blocked user can still READ the chat,
  // just not send. The owner replies from the Admin panel as
  // "Official TapOne" (verified tick); a chat manager's messages carry
  // a "Manager" tick and a manager can also block / unblock users.
  // Only the owner can appoint or remove a manager.

  getLiveChat: defineAction({
    description:
      "Live Chat (Help): the newest messages in the shared public chat, oldest first, with each sender's name, current profile picture and role. Also says whether the signed-in user can send (blocked users can read but not send) and which users are currently blocked.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      messages: z.array(chatMessageShape),
      blocked: z.array(
        z.object({
          userId: z.number(),
          expiresAt: z.string().nullable(),
        }),
      ),
      myUserId: z.number(),
      myRole: z.enum(["user", "manager"]),
      canSend: z.boolean(),
      blockedUntil: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const block = await activeChatBlock(db, user.id);
      const { messages, blocked } = await loadChatMessages(db, 100);
      return {
        messages,
        blocked,
        myUserId: user.id,
        myRole:
          user.isChatManager === 1 ? ("manager" as const) : ("user" as const),
        canSend: block == null,
        blockedUntil: block?.expiresAt ? block.expiresAt.toISOString() : null,
      };
    },
  }),

  sendChatMessage: defineAction({
    description:
      "Sends one message to the shared Live Chat. Blocked users cannot send (they can still read). A chat manager's message carries the Manager role.",
    request: z.object({
      token: z.string().min(1).max(200),
      body: z.string().trim().min(1).max(1000),
    }),
    response: z.object({ ok: z.literal(true), id: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; id: number }> {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const block = await activeChatBlock(db, user.id);
      if (block) {
        throw new Error(
          "You are blocked from sending messages in Live Chat" +
            (block.expiresAt
              ? " until " + block.expiresAt.toISOString().slice(0, 10) + "."
              : " permanently."),
        );
      }
      // #29: same send limit for every user (manager included) —
      // 15/minute per account is normal fast chat, a script flood
      // hits the wall; the wider per-IP cap stops multi-account
      // flooding from one connection.
      checkRateLimit(
        "chat-user",
        String(user.id),
        CHAT_MAX_PER_MINUTE,
        60 * 1000,
        "Too many messages — please wait a moment.",
      );
      const chatIp = clientIpFromCtx(ctx);
      if (chatIp)
        checkRateLimit(
          "chat-ip",
          chatIp,
          CHAT_IP_MAX_PER_MINUTE,
          60 * 1000,
          "Too many messages — please wait a moment.",
        );
      const inserted = await db
        .insert(schema.chatMessages)
        .values({
          userId: user.id,
          role: user.isChatManager === 1 ? "manager" : "user",
          body: args.body,
        })
        .returning({ id: schema.chatMessages.id });
      ctx.invalidateQueries();
      return { ok: true, id: inserted[0]?.id ?? 0 };
    },
  }),

  managerBlockChatUser: defineAction({
    description:
      "A chat manager blocks a user from sending messages in Live Chat (the user can still read). days 1 / 7 / 30 = timed block; omitted = permanent.",
    request: z.object({
      token: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      days: z.number().int().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const manager = await requireUser(ctx, args.token);
      if (manager.isChatManager !== 1)
        throw new Error("Only a chat manager can do this.");
      if (args.userId === manager.id)
        throw new Error("You cannot block yourself.");
      await blockChatUser(db, args.userId, manager.id, args.days);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  managerUnblockChatUser: defineAction({
    description:
      "A chat manager unblocks a user in Live Chat so they can send messages again.",
    request: z.object({
      token: z.string().min(1).max(200),
      userId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const manager = await requireUser(ctx, args.token);
      if (manager.isChatManager !== 1)
        throw new Error("Only a chat manager can do this.");
      await db
        .delete(schema.chatBlocks)
        .where(eq(schema.chatBlocks.userId, args.userId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  managerDeleteChatMessage: defineAction({
    description:
      "A chat manager deletes one Live Chat message so no user sees it any more. A manager cannot delete Official TapOne messages or their own messages; the owner deletes those from the Admin panel.",
    request: z.object({
      token: z.string().min(1).max(200),
      messageId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const manager = await requireUser(ctx, args.token);
      if (manager.isChatManager !== 1)
        throw new Error("Only a chat manager can do this.");
      const rows = await db
        .select()
        .from(schema.chatMessages)
        .where(eq(schema.chatMessages.id, args.messageId))
        .limit(1);
      const target = rows[0];
      if (!target) throw new Error("That message no longer exists.");
      if (target.role === "owner")
        throw new Error("Official TapOne messages cannot be deleted by a manager.");
      if (target.userId === manager.id)
        throw new Error("You cannot delete your own message.");
      await db
        .delete(schema.chatMessages)
        .where(eq(schema.chatMessages.id, args.messageId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getCheckin: defineAction({
    description:
      "Weekly check-in streak state on rolling 24-hour windows: settles any completed day first, then returns the user's current 7-day streak — Day 1 to Day 7, in order — with each day's earnings toward the daily goal, completion, its streak-position reward, the current streak and today's position, plus the countdown timer fields. Every user has their own 24-hour clock: Day N opens only after Days 1..N-1 are complete, exactly 24 hours after the previous day's completion moment (never midnight, never the next calendar day); a missed 24h window restarts the streak at Day 1 immediately. After any day completes, nextDayStartsAt is the next window's open time (ISO) and the client shows a live countdown to it; when the user is on Day 1 after a broken streak the window is open at once, so nextDayStartsAt is null and no timer shows. todayEndsAt is the open window's end time (ISO) — the client shows a live countdown to it on open days Day 2–7 only; it is null while waiting and on open Day 1. The goal and the 7 amounts are the owner's settings (Admin → Settings → Money; the 7 amounts are the streak positions in order, whatever they sum to — the owner set the live total to $15.00). There is no claim action — a day completes automatically when the user earns the goal amount inside its 24h window from offers, surveys or invite commissions, and its bonus is credited at that moment. Rewards follow the streak position, never the calendar weekday. Earnings outside an open window never count.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      goalCents: z.number(),
      scheduleCents: z.array(z.number()),
      weekTotalCents: z.number(),
      currentStreak: z.number(),
      todayPosition: z.number(),
      todayEarnedCents: z.number(),
      todayCompleted: z.boolean(),
      todayRewardCents: z.number(),
      weekBonusCents: z.number(),
      totalCheckinCents: z.number(),
      // Countdown timer: true while the next window has not opened yet
      // (a day was just completed); nextDayStartsAt is the next
      // window's open time (ISO), nextDayPosition its streak position.
      // Both are null when a window is open now (no timer) — including
      // on Day 1 after a broken streak, when the window opens at once.
      waitingForNext: z.boolean(),
      nextDayStartsAt: z.string().nullable(),
      nextDayPosition: z.number().nullable(),
      // Deadline countdown: the open window's end time (ISO). The
      // client shows a live countdown to it, but ONLY on open days
      // Day 2–7. Null while waiting for the next window, and null on
      // open Day 1 (owner order 2026-12-01: Day 1 is already set/open,
      // no timer there).
      todayEndsAt: z.string().nullable(),
      lastCompletedPosition: z.number().nullable(),
      lastCompletedRewardCents: z.number().nullable(),
      days: z.array(
        z.object({
          dayKey: z.string(),
          label: z.string(),
          isToday: z.boolean(),
          isPast: z.boolean(),
          earnedCents: z.number(),
          completed: z.boolean(),
          missed: z.boolean(),
          rewardCents: z.number(),
          paidCents: z.number().nullable(),
          // When this position's 24h window opens (ISO). For future
          // positions this is a projection (24h steps from the live
          // window); the real open time depends on completion times.
          windowOpensAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const settings = await getSettings(db);
      const goalCents = checkinGoalFrom(settings);
      const rewardsCents = checkinRewardsFrom(settings);
      // Settle first: any day that crossed the goal gets its bonus now.
      await syncWeeklyCheckin(db, user.id);
      const state = await loadRollingCheckinState(
        db,
        user.id,
        goalCents,
        new Date(),
        user.createdAt.getTime(),
      );
      const allRows = await db
        .select()
        .from(schema.checkins)
        .where(eq(schema.checkins.userId, user.id))
        .limit(1000);
      // The 7 boxes are the STREAK positions of the cycle on screen,
      // Day 1..Day 7 — not calendar weekdays. Positions before the
      // current one are complete, the current one is in progress or
      // next up, later positions are still to come. A missed window
      // never appears as a box: the streak already restarted at Day 1,
      // so the old cycle is history (its paid rows stay in
      // totalCheckinCents and are never paid again). During the wait
      // after Day 7 the just-finished cycle stays on screen, all 7
      // ticked, until the new Day 1 window opens.
      const days = Array.from({ length: 7 }, (_, i) => {
        const position = i + 1;
        const comp = state.cycleCompletionByPosition.get(position);
        const winOpen =
          state.cycleWindowOpenByPosition.get(position) ?? new Date();
        // A completed position keys on its completion date; any other
        // position keys on its window-open date (projected for future
        // ones). Completions are >= 24h apart, so keys never collide.
        const key = dayKeyOf(comp ? comp.completedAt : winOpen);
        const paid = state.paidByDay.get(key) ?? null;
        const isToday = position === state.position;
        const isPast = position < state.position;
        return {
          dayKey: key,
          label: `Day ${position}`,
          isToday,
          isPast,
          earnedCents: comp
            ? comp.earnedCents
            : position === state.position
              ? state.windowEarnedCents
              : 0,
          completed: comp !== undefined,
          missed: false,
          rewardCents: paid ?? (state.cycleRewardByPosition.get(position) ?? rewardsCents[i] ?? 0),
          paidCents: paid,
          windowOpensAt: winOpen.toISOString(),
        };
      });
      const last = state.lastCompleted;
      const lastPaid = last
        ? (state.paidByDay.get(dayKeyOf(last.completedAt)) ?? null)
        : null;
      const lastReward = last
        ? (lastPaid ?? last.rewardCents)
        : null;
      return {
        // #38: show the goal/ladder locked for the live window, not
        // a rule the owner changed after that window opened.
        goalCents: state.windowGoalCents,
        scheduleCents: [...state.windowRewardsCents],
        weekTotalCents: state.windowRewardsCents.reduce((s, r) => s + r, 0),
        currentStreak: state.cycleCompletedPositions.length,
        todayPosition: state.position,
        todayEarnedCents: state.windowEarnedCents,
        // In the 24h model a day completes the moment its goal is
        // crossed, which immediately starts the wait for the next
        // window — so "today is complete" is exactly the waiting
        // state, and its reward is the just-completed day's reward.
        todayCompleted: state.waiting,
          todayRewardCents:
          state.waiting && last
            ? (lastReward ?? 0)
            : (state.windowRewardsCents[state.position - 1] ?? 0),
        weekBonusCents: days.reduce((s, d) => s + (d.paidCents ?? 0), 0),
        totalCheckinCents: allRows.reduce((s, r) => s + r.amountCents, 0),
        waitingForNext: state.waiting,
        nextDayStartsAt: state.windowOpenAt
          ? state.windowOpenAt.toISOString()
          : null,
        nextDayPosition: state.waiting ? state.position : null,
        // Deadline countdown, Day 2–7 open days only: the open
        // window's end. Null while waiting and on open Day 1.
        todayEndsAt:
          !state.waiting && state.position >= 2 && state.windowEndsAt
            ? state.windowEndsAt.toISOString()
            : null,
        lastCompletedPosition: last ? last.position : null,
        lastCompletedRewardCents: lastReward,
        days,
      };
    },
  }),

  getDailyContest: defineAction({
    description:
      "The signed-in user's Daily Contest: today's UTC-day standings (top 30 by today's total earnings from every source — offers, surveys, games, invite commissions, check-in bonuses, level rewards, redeem codes and proof rewards; $0 earners never shown), the prize ladder for the owner's current pool total, the live countdown target (next UTC midnight), the user's own rank/earnings/prize, and the most recent settled day. Settles any finished day first (lazy, idempotent — a day pays at most once).",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      dayKey: z.string(),
      endsAt: z.string(),
      totalCents: z.number(),
      ladderCents: z.array(z.number()),
      standings: z.array(
        z.object({
          rank: z.number(),
          name: z.string(),
          pictureUrl: z.string().nullable(),
          flagEmoji: z.string().nullable(),
          letterAvatar: z.object({ letter: z.string(), colorIndex: z.number() }).nullable(),
          earnedCents: z.number(),
          prizeCents: z.number(),
          isMe: z.boolean(),
        }),
      ),
      myRank: z.number().nullable(),
      myEarnedCents: z.number(),
      myPrizeCents: z.number(),
      // Lifetime total earnings of the viewer — the contest unlock
      // gate reads this (see contestGate.ts). NOT today's earnings.
      myLifetimeEarnedCents: z.number(),
      // The contest unlock amount in force (Admin setting, default
      // $1.00) and whether the viewer is unlocked (stored flag OR
      // lifetime at/above the amount) — the client lock card reads
      // these, never a hardcoded $1 (owner order 2026-12-04).
      unlockCents: z.number(),
      contestUnlocked: z.boolean(),
      lastSettlement: z
        .object({
          dayKey: z.string(),
          totalCents: z.number(),
          winners: z.number(),
          totalPaidCents: z.number(),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      await settleDueDailyContestsBestEffort(db);
      const settings = await getSettings(db);
      const totalCents = dailyContestTotalFrom(settings);
      const unlockCents = contestUnlockAmountFrom(settings);
      const dayKey = utcDayKeyOf(new Date());
      const standings = await dailyContestStandings(db, dayKey);
      const ladder = dailyContestLadder(totalCents);
      const ids = standings.map((s) => s.userId);
      const users = ids.length
        ? await db.select().from(schema.users).where(inArray(schema.users.id, ids))
        : [];
      const byId = new Map(users.map((u) => [u.id, u]));
      const rows = standings.map((s, i) => {
        const u = byId.get(s.userId);
        return {
          rank: i + 1,
          name: (u?.name ?? "TapOne user").split(" ")[0] ?? "TapOne user",
          pictureUrl: u?.pictureUrl ?? null,
          flagEmoji: u?.flagEmoji ?? flagFromCountryCode(u?.countryCode) ?? null,
          letterAvatar: letterAvatarFor(u ?? { email: "", loginMethod: "google", pictureUrl: null }),
          earnedCents: s.earnedCents,
          prizeCents: ladder[i] ?? 0,
          isMe: s.userId === user.id,
        };
      });
      const mine = rows.find((r) => r.isMe);
      const last = await db
        .select()
        .from(schema.dailyContestSettlements)
        .orderBy(desc(schema.dailyContestSettlements.id))
        .limit(1);
      const lastRow = last[0];
      let lastSettlement: {
        dayKey: string;
        totalCents: number;
        winners: number;
        totalPaidCents: number;
      } | null = null;
      if (lastRow) {
        const winners = JSON.parse(lastRow.winnersJson) as DailyContestWinner[];
        lastSettlement = {
          dayKey: lastRow.dayKey,
          totalCents: lastRow.totalCents,
          winners: winners.length,
          totalPaidCents: winners.reduce((s, w) => s + w.prizeCents, 0),
        };
      }
      const contestUnlocked = await ensureContestUnlocked(db, user, unlockCents);
      return {
        dayKey,
        endsAt: new Date(nextUtcMidnightMs()).toISOString(),
        totalCents,
        ladderCents: ladder,
        standings: rows,
        myRank: mine?.rank ?? null,
        myEarnedCents: mine?.earnedCents ?? 0,
        myPrizeCents: mine?.prizeCents ?? 0,
        myLifetimeEarnedCents: user.totalEarnedCents,
        unlockCents,
        contestUnlocked,
        lastSettlement,
      };
    },
  }),

  adminGetDailyContest: defineAction({
    description:
      "Admin view of the Daily Contest: today's UTC-day standings, the prize ladder for the current pool total, the countdown target, and the recent settled days (day, pool total, winners, total paid). Settles any finished day first (lazy, idempotent).",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({
      dayKey: z.string(),
      endsAt: z.string(),
      totalCents: z.number(),
      ladderCents: z.array(z.number()),
      standings: z.array(
        z.object({
          rank: z.number(),
          name: z.string(),
          pictureUrl: z.string().nullable(),
          earnedCents: z.number(),
          prizeCents: z.number(),
        }),
      ),
      settlements: z.array(
        z.object({
          dayKey: z.string(),
          totalCents: z.number(),
          winners: z.number(),
          totalPaidCents: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await settleDueDailyContestsBestEffort(db);
      const settings = await getSettings(db);
      const totalCents = dailyContestTotalFrom(settings);
      const dayKey = utcDayKeyOf(new Date());
      const standings = await dailyContestStandings(db, dayKey);
      const ladder = dailyContestLadder(totalCents);
      const ids = standings.map((s) => s.userId);
      const users = ids.length
        ? await db.select().from(schema.users).where(inArray(schema.users.id, ids))
        : [];
      const byId = new Map(users.map((u) => [u.id, u]));
      const settled = await db
        .select()
        .from(schema.dailyContestSettlements)
        .orderBy(desc(schema.dailyContestSettlements.id))
        .limit(7);
      return {
        dayKey,
        endsAt: new Date(nextUtcMidnightMs()).toISOString(),
        totalCents,
        ladderCents: ladder,
        standings: standings.map((s, i) => {
          const u = byId.get(s.userId);
          return {
            rank: i + 1,
            name: (u?.name ?? "TapOne user").split(" ")[0] ?? "TapOne user",
            pictureUrl: u?.pictureUrl ?? null,
            earnedCents: s.earnedCents,
            prizeCents: ladder[i] ?? 0,
          };
        }),
        settlements: settled.map((row) => {
          const winners = JSON.parse(row.winnersJson) as DailyContestWinner[];
          return {
            dayKey: row.dayKey,
            totalCents: row.totalCents,
            winners: winners.length,
            totalPaidCents: winners.reduce((s, w) => s + w.prizeCents, 0),
          };
        }),
      };
    },
  }),

  // CONTEST AUTO-SETTLE (owner order 2026-11-29) — the only entry point
  // the server's in-process midnight timer uses. It settles every
  // finished Daily Contest day AND every finished Affiliate Contest
  // week that is not settled yet, then returns what it settled.
  //   - Unauthenticated on purpose: the timer in server.ts dispatches
  //     it with no user token, and it needs none — it cannot do
  //     anything a dashboard load does not already do. Both
  //     settleDue* functions only ever settle periods that already
  //     ended, and each period is claimed first by inserting its
  //     UNIQUE day_key / week_key settlement row
  //     (onConflictDoNothing), so a double run — timer + dashboard
  //     load, two servers, a redeploy mid-settle — can never pay a
  //     winner twice.
  //   - The old admin actions adminSettleDailyContest /
  //     adminSettleAffiliateContest were REMOVED with the manual
  //     settle buttons (owner order 2026-11-29); this replaces them.
  settleDueContests: defineAction({
    description:
      "Internal auto-settle: settle every finished Daily Contest day and every finished Affiliate Contest week that is not settled yet. Idempotent — a period that already settled pays nothing again. Returns the days and weeks settled by this call.",
    request: z.object({}),
    response: z.object({
      settledDays: z.array(z.string()),
      settledWeeks: z.array(z.string()),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const d = await settleDueDailyContests(db);
      const a = await settleDueAffiliateContests(db);
      ctx.invalidateQueries();
      return { settledDays: d.settledDays, settledWeeks: a.settledWeeks };
    },
  }),

  getAffiliateContest: defineAction({
    description:
      "The signed-in user's Affiliate Contest: this UTC week's standings (top 30 by valid invites — invitees whose first withdrawal was approved this week, signups alone never count), the prize ladder for the owner's current pool total, the live countdown target (next Monday 00:00 UTC), the user's own rank/valid invites/prize, and the most recent settled week. Settles any finished week first (lazy, idempotent — a week pays at most once).",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      weekKey: z.string(),
      endsAt: z.string(),
      totalCents: z.number(),
      ladderCents: z.array(z.number()),
      standings: z.array(
        z.object({
          rank: z.number(),
          name: z.string(),
          pictureUrl: z.string().nullable(),
          flagEmoji: z.string().nullable(),
          letterAvatar: z.object({ letter: z.string(), colorIndex: z.number() }).nullable(),
          validInvites: z.number(),
          prizeCents: z.number(),
          isMe: z.boolean(),
        }),
      ),
      myRank: z.number().nullable(),
      myValidInvites: z.number(),
      myPrizeCents: z.number(),
      // Lifetime total earnings of the viewer — the contest unlock
      // gate reads this (see contestGate.ts).
      myLifetimeEarnedCents: z.number(),
      // The contest unlock amount in force (Admin setting, default
      // $1.00) and whether the viewer is unlocked (stored flag OR
      // lifetime at/above the amount) — the client lock card reads
      // these, never a hardcoded $1 (owner order 2026-12-04).
      unlockCents: z.number(),
      contestUnlocked: z.boolean(),
      lastSettlement: z
        .object({
          weekKey: z.string(),
          totalCents: z.number(),
          winners: z.number(),
          totalPaidCents: z.number(),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      await settleDueAffiliateContestsBestEffort(db);
      const settings = await getSettings(db);
      const totalCents = affiliateContestTotalFrom(settings);
      const unlockCents = contestUnlockAmountFrom(settings);
      const weekKey = utcWeekKeyOf(new Date());
      const standings = await affiliateContestStandings(db, weekKey);
      const ladder = affiliateContestLadder(totalCents);
      const ids = standings.map((s) => s.userId);
      const users = ids.length
        ? await db.select().from(schema.users).where(inArray(schema.users.id, ids))
        : [];
      const byId = new Map(users.map((u) => [u.id, u]));
      const rows = standings.map((s, i) => {
        const u = byId.get(s.userId);
        return {
          rank: i + 1,
          name: (u?.name ?? "TapOne user").split(" ")[0] ?? "TapOne user",
          pictureUrl: u?.pictureUrl ?? null,
          flagEmoji: u?.flagEmoji ?? flagFromCountryCode(u?.countryCode) ?? null,
          letterAvatar: letterAvatarFor(u ?? { email: "", loginMethod: "google", pictureUrl: null }),
          validInvites: s.validInvites,
          prizeCents: ladder[i] ?? 0,
          isMe: s.userId === user.id,
        };
      });
      const mine = rows.find((r) => r.isMe);
      const last = await db
        .select()
        .from(schema.affiliateContestSettlements)
        .orderBy(desc(schema.affiliateContestSettlements.id))
        .limit(1);
      const lastRow = last[0];
      let lastSettlement: {
        weekKey: string;
        totalCents: number;
        winners: number;
        totalPaidCents: number;
      } | null = null;
      if (lastRow) {
        const winners = JSON.parse(lastRow.winnersJson) as AffiliateContestWinner[];
        lastSettlement = {
          weekKey: lastRow.weekKey,
          totalCents: lastRow.totalCents,
          winners: winners.length,
          totalPaidCents: winners.reduce((s, w) => s + w.prizeCents, 0),
        };
      }
      const contestUnlocked = await ensureContestUnlocked(db, user, unlockCents);
      return {
        weekKey,
        endsAt: new Date(nextUtcMondayMs()).toISOString(),
        totalCents,
        ladderCents: ladder,
        standings: rows,
        myRank: mine?.rank ?? null,
        myValidInvites: mine?.validInvites ?? 0,
        myPrizeCents: mine?.prizeCents ?? 0,
        myLifetimeEarnedCents: user.totalEarnedCents,
        unlockCents,
        contestUnlocked,
        lastSettlement,
      };
    },
  }),

  adminGetAffiliateContest: defineAction({
    description:
      "Admin view of the Affiliate Contest: this UTC week's standings, the prize ladder for the current pool total, the countdown target, and the recent settled weeks (week, pool total, winners, total paid). Settles any finished week first (lazy, idempotent).",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({
      weekKey: z.string(),
      endsAt: z.string(),
      totalCents: z.number(),
      ladderCents: z.array(z.number()),
      standings: z.array(
        z.object({
          rank: z.number(),
          name: z.string(),
          pictureUrl: z.string().nullable(),
          validInvites: z.number(),
          prizeCents: z.number(),
        }),
      ),
      settlements: z.array(
        z.object({
          weekKey: z.string(),
          totalCents: z.number(),
          winners: z.number(),
          totalPaidCents: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await settleDueAffiliateContestsBestEffort(db);
      const settings = await getSettings(db);
      const totalCents = affiliateContestTotalFrom(settings);
      const weekKey = utcWeekKeyOf(new Date());
      const standings = await affiliateContestStandings(db, weekKey);
      const ladder = affiliateContestLadder(totalCents);
      const ids = standings.map((s) => s.userId);
      const users = ids.length
        ? await db.select().from(schema.users).where(inArray(schema.users.id, ids))
        : [];
      const byId = new Map(users.map((u) => [u.id, u]));
      const settled = await db
        .select()
        .from(schema.affiliateContestSettlements)
        .orderBy(desc(schema.affiliateContestSettlements.id))
        .limit(7);
      return {
        weekKey,
        endsAt: new Date(nextUtcMondayMs()).toISOString(),
        totalCents,
        ladderCents: ladder,
        standings: standings.map((s, i) => {
          const u = byId.get(s.userId);
          return {
            rank: i + 1,
            name: (u?.name ?? "TapOne user").split(" ")[0] ?? "TapOne user",
            pictureUrl: u?.pictureUrl ?? null,
            validInvites: s.validInvites,
            prizeCents: ladder[i] ?? 0,
          };
        }),
        settlements: settled.map((row) => {
          const winners = JSON.parse(row.winnersJson) as AffiliateContestWinner[];
          return {
            weekKey: row.weekKey,
            totalCents: row.totalCents,
            winners: winners.length,
            totalPaidCents: winners.reduce((s, w) => s + w.prizeCents, 0),
          };
        }),
      };
    },
  }),

  // (adminSettleAffiliateContest REMOVED — owner order 2026-11-29:
  // the Affiliate Contest now settles automatically; see
  // settleDueContests above. The manual "Settle finished weeks now"
  // button was removed from Admin.tsx with it.)

  getMyStats: defineAction({
    description:
      "The signed-in user's own per-section statistics: offers completed + offer earnings, surveys completed + survey earnings, challenges completed, check-in totals, and pending earnings (amounts in pending withdrawals). Each section of the dashboard shows its own stats.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      offersCompleted: z.number(),
      offerEarningsCents: z.number(),
      surveysCompleted: z.number(),
      surveyEarningsCents: z.number(),
      challengesCompleted: z.number(),
      challengeEarningsCents: z.number(),
      checkins: z.number(),
      checkinCents: z.number(),
      pendingCents: z.number(),
      totalCashoutCents: z.number(),
      chargebackRatePct: z.number(),
      totalEarnedCents: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const credited = await db
        .select()
        .from(schema.postbacks)
        .where(
          and(
            eq(schema.postbacks.userId, user.id),
            eq(schema.postbacks.status, "credited"),
          ),
        )
        .limit(10000);
      let offersCompleted = 0;
      let offerEarningsCents = 0;
      let surveysCompleted = 0;
      let surveyEarningsCents = 0;
      for (const pb of credited) { if (pb.creditedCents <= 0) continue;
        if (isSurveyNetwork(pb.network)) {
          surveysCompleted += 1;
          surveyEarningsCents += pb.creditedCents;
        } else {
          offersCompleted += 1;
          offerEarningsCents += pb.creditedCents;
        }
      }
      const myCheckins = await db
        .select()
        .from(schema.checkins)
        .where(eq(schema.checkins.userId, user.id))
        .limit(1000);
      const pending = await db
        .select()
        .from(schema.withdrawals)
        .where(
          and(
            eq(schema.withdrawals.userId, user.id),
            eq(schema.withdrawals.status, "pending"),
          ),
        );
      return {
        offersCompleted,
        offerEarningsCents,
        surveysCompleted,
        surveyEarningsCents,
        challengesCompleted: offersCompleted,
        challengeEarningsCents: offerEarningsCents,
        checkins: myCheckins.length,
        checkinCents: myCheckins.reduce((s, c) => s + c.amountCents, 0),
        pendingCents: pending.reduce((s, w) => s + w.amountCents, 0),
        totalCashoutCents: (
          await db
            .select()
            .from(schema.withdrawals)
            .where(
              and(
                eq(schema.withdrawals.userId, user.id),
                eq(schema.withdrawals.status, "approved"),
              ),
            )
        ).reduce((s, w) => s + w.amountCents, 0),
        chargebackRatePct: await chargebackRatePct(db, user.id),
        totalEarnedCents: user.totalEarnedCents,
      };
    },
  }),



  getLevel: defineAction({
    description:
      "The signed-in user's Level & Privileges: level from lifetime earnings ($1 = 1 level), current and next title, progress to the next title, all titles with their one-time Level Reward amounts, and Level Reward history. Syncs level and pays due rewards first.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      level: z.number(),
      totalEarnedCents: z.number(),
      title: z.string().nullable(),
      nextTitle: z
        .object({
          name: z.string(),
          level: z.number(),
          standardPct: z.number(),
          enhancedPct: z.number(),
          rewardCents: z.number(),
        })
        .nullable(),
      progressPct: z.number(),
      chargebackRatePct: z.number(),
      titles: z.array(
        z.object({
          name: z.string(),
          level: z.number(),
          standardPct: z.number(),
          enhancedPct: z.number(),
          rewardCents: z.number(),
          reached: z.boolean(),
          current: z.boolean(),
        }),
      ),
      rewardHistory: z.array(
        z.object({ id: z.number(), amountCents: z.number(), note: z.string(), createdAt: z.string() }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user0 = await requireUser(ctx, args.token);
      await checkLevelUps(db, user0.id);
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, user0.id))
        .limit(1);
      const user = rows[0] ?? user0;
      const levelCfg = levelConfigFrom(await getSettings(db));
      const level = user.level;
      const current = titleForLevel(level, levelCfg.titles);
      const next = nextTitleForLevel(level, levelCfg.titles);
      const prevThreshold = (current?.level ?? 0) * levelCfg.centsPerLevel;
      const nextThreshold = next ? next.level * levelCfg.centsPerLevel : prevThreshold;
      const progressPct = next
        ? Math.min(
            100,
            Math.max(
              0,
              Math.floor(
                ((user.totalEarnedCents - prevThreshold) /
                  Math.max(1, nextThreshold - prevThreshold)) *
                  100,
              ),
            ),
          )
        : 100;
      const history = await db
        .select()
        .from(schema.transactions)
        .where(
          and(
            eq(schema.transactions.userId, user.id),
            eq(schema.transactions.kind, "level_reward"),
          ),
        )
        .orderBy(desc(schema.transactions.id))
        .limit(20);
      return {
        level,
        totalEarnedCents: user.totalEarnedCents,
        title: current?.name ?? null,
        nextTitle: next
          ? {
              name: next.name,
              level: next.level,
              standardPct: next.standardPct,
              enhancedPct: next.enhancedPct,
              rewardCents: next.rewardCents,
            }
          : null,
        progressPct,
        chargebackRatePct: await chargebackRatePct(db, user.id),
        titles: levelCfg.titles.map((title) => ({
          name: title.name,
          level: title.level,
          standardPct: title.standardPct,
          enhancedPct: title.enhancedPct,
          rewardCents: title.rewardCents,
          reached: level >= title.level,
          current: current?.name === title.name,
        })),
        rewardHistory: history.map((h) => ({
          id: h.id,
          amountCents: h.amountCents,
          note: h.note,
          createdAt: h.createdAt.toISOString(),
        })),
      };
    },
  }),

  updateProfilePicture: defineAction({
    description:
      "Uploads a new profile picture for the signed-in user. The image is stored as a site blob and its URL saved on the user row, so it shows everywhere the user's avatar appears.",
    request: z.object({
      token: z.string().min(1).max(200),
      dataBase64: z.string().min(1).max(3_000_000),
      mimeType: z.string().min(1).max(60),
    }),
    response: z.object({ pictureUrl: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      checkRateLimit("upload-user", String(user.id), 30, HOUR_MS, RATE_LIMIT_MESSAGE);
      const { bytes, mimeType } = decodeImageUpload(
        args.dataBase64,
        args.mimeType,
      );
      if (bytes.length === 0 || bytes.length > 2_200_000)
        throw new Error("That image is too large — please pick one under 2 MB.");
      // #30: replacing the photo deletes the old stored blob, so
      // storage holds only the current photo. Guarded update on
      // the previous URL: concurrent uploads race, the loser
      // cleans its own blob and retries; the winning photo is
      // never deleted. External (Google) photos are untouched,
      // and a URL another account also uses is never deleted.
      const avatarKeyOf = (url: string | null): string | null => {
        if (!url) return null;
        const at = url.indexOf("/blobs/");
        if (at < 0) return null;
        try {
          const k = decodeURIComponent(
            url.slice(at + "/blobs/".length).split(/[?#]/)[0] ?? "",
          );
          return k.startsWith(`avatars/user-${user.id}-`) ? k : null;
        } catch {
          return null;
        }
      };
      let previousUrl = user.pictureUrl ?? null;
      for (let attempt = 0; attempt < 8; attempt++) {
        const key = `avatars/user-${user.id}-${randomBytes(16).toString("hex")}`;
        // #29 orphan cleanup: a failure after the blob write
        // deletes the new file again (the race loser below already
        // cleaned its own; a thrown update did not).
        let url: string;
        let claimed: { id: number }[];
        try {
          await ctx.blobs.put(key, bytes, { contentType: mimeType, public: true });
          url = await ctx.blobs.getUrl(key);
          claimed = await db
            .update(schema.users)
            .set({ pictureUrl: url })
            .where(
              and(
                eq(schema.users.id, user.id),
                previousUrl === null
                  ? isNull(schema.users.pictureUrl)
                  : eq(schema.users.pictureUrl, previousUrl),
              ),
            )
            .returning({ id: schema.users.id });
        } catch (err) {
          await ctx.blobs.delete(key).catch(() => {});
          throw err;
        }
        if (claimed.length === 0) {
          await ctx.blobs.delete(key);
          const [fresh] = await db
            .select({ pictureUrl: schema.users.pictureUrl })
            .from(schema.users)
            .where(eq(schema.users.id, user.id))
            .limit(1);
          previousUrl = fresh?.pictureUrl ?? null;
          continue;
        }
        const oldKey = avatarKeyOf(previousUrl);
        if (oldKey && previousUrl) {
          const [shared] = await db
            .select({ n: sql<number>`count(*)` })
            .from(schema.users)
            .where(eq(schema.users.pictureUrl, previousUrl));
          if (Number(shared?.n ?? 0) === 0) await ctx.blobs.delete(oldKey);
        }
        ctx.invalidateQueries();
        return { pictureUrl: url };
      }
      throw new Error("That image could not be saved — please try again.");
    },
  }),

  updateDisplayName: defineAction({
    description:
      "Changes the signed-in user's username (1–40 characters). Usernames are unique, case-insensitively (owner order 2026-11-27): a username another account already holds is refused and does NOT consume one of the 3 changes. Lifetime limit: 3 changes per account — every successful change is counted on the user row, and once all 3 are used the username is locked and further changes are refused. Saving the username the user already has is not a change and is never counted. The username lives on the user row, so a new username shows at once everywhere it appears — referrals, winner banners, admin lists. The Google email on the account never changes.",
    request: z.object({
      token: z.string().min(1).max(200),
      name: z
        .string()
        .trim()
        .min(1, "Type a username.")
        .max(40, "Username can be at most 40 characters."),
    }),
    response: z.object({ name: z.string(), nameChangesLeft: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const newName = normalizeUsername(args.name);
      // Re-saving the current username is not a change — never counted,
      // and allowed even when the limit is used up.
      if (newName === normalizeUsername(user.name)) {
        return { name: newName, nameChangesLeft: nameChangesLeft(user) };
      }
      // Reserved / emoji names refused before a change is consumed
      // (#29); re-saving the current name returned above.
      validateNewUsername(newName);
      if (user.nameChanges >= MAX_NAME_CHANGES)
        throw new Error(
          `You have used all ${MAX_NAME_CHANGES} username changes — your username is now locked as "${user.name}".`,
        );
      // Usernames are unique (owner order 2026-11-27): a taken
      // username is refused here, before any change is saved and
      // before one of the 3 lifetime changes is consumed.
      if (await isUsernameTaken(db, newName, user.id))
        throw new Error(
          "This username is already taken — please choose another.",
        );
      const used = user.nameChanges + 1;
      try {
        await db
          .update(schema.users)
          .set({ name: newName, nameChanges: used })
          .where(eq(schema.users.id, user.id));
      } catch (err) {
        // Lost the race to the unique username index (fix #35): the
        // update rolled back whole, so no change was consumed.
        if (isUniqueViolation(err))
          throw new Error(
            "This username is already taken — please choose another.",
          );
        throw err;
      }
      ctx.invalidateQueries();
      return {
        name: newName,
        nameChangesLeft: Math.max(0, MAX_NAME_CHANGES - used),
      };
    },
  }),

  // NOTE: sign-in is Google-only, so Profile/Settings carries no
  // extra account-verification preference — the owner removed that
  // option entirely on 2026-11-19.

  setThemePreference: defineAction({
    description: "Saves the signed-in user's dark/light choice on their account so it persists across devices and reloads.",
    request: z.object({
      token: z.string().min(1).max(200),
      mode: z.enum(["light", "dark"]),
    }),
    response: z.object({ ok: z.literal(true), mode: z.enum(["light", "dark"]) }),
    async handler(ctx, args): Promise<{ ok: true; mode: "light" | "dark" }> {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      await db
        .update(schema.users)
        .set({ theme: args.mode })
        .where(eq(schema.users.id, user.id));
      ctx.invalidateQueries();
      return { ok: true, mode: args.mode };
    },
  }),

  // App language (owner order 2026-11-30): the website always opens
  // in English; the user picks their country's main language from
  // Profile → Language. English is always allowed. The second
  // language is allowed ONLY when it is the main language of the
  // user's locked signup-IP country AND has a client dictionary —
  // anything else (a language from another country, or a language
  // with no dictionary) is rejected, so a user can never switch
  // the site into a language their country does not offer. The
  // choice is saved on the account and persists across devices and
  // sessions; the client re-reads it from getMe.
  setLanguage: defineAction({
    description: "Saves the signed-in user's app language on their account so it persists across devices and reloads. English is always allowed; the second language only when it is the main language of the user's country.",
    request: z.object({
      token: z.string().min(1).max(200),
      language: z.enum(["en", "ur-Latn", "hi", "ne", "bn"]),
    }),
    response: z.object({
      ok: z.literal(true),
      language: z.enum(["en", "ur-Latn", "hi", "ne", "bn"]),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{ ok: true; language: LanguageCode }> {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const allowed = allowedLanguagesForCountry(user.countryCode);
      if (!allowed.includes(args.language)) {
        throw new Error("That language is not available for your country.");
      }
      await db
        .update(schema.users)
        .set({ language: args.language })
        .where(eq(schema.users.id, user.id));
      ctx.invalidateQueries();
      return { ok: true, language: args.language };
    },
  }),

  setCurrency: defineAction({
    description: "Saves the signed-in user's display currency on their account so it persists across devices and reloads. USD is always allowed; the account country's currency only when it is that country's currency. Amounts stay stored in USD cents — only the display converts.",
    request: z.object({
      token: z.string().min(1).max(200),
      currency: z.string().trim().min(3).max(3),
    }),
    response: z.object({
      ok: z.literal(true),
      currency: z.string(),
    }),
    async handler(
      ctx,
      args,
    ): Promise<{ ok: true; currency: string }> {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const code = normalizeCurrency(args.currency);
      const allowed = allowedCurrenciesForCountry(user.countryCode);
      if (!allowed.includes(code)) {
        throw new Error("That currency is not available for your country.");
      }
      await db
        .update(schema.users)
        .set({ currency: code })
        .where(eq(schema.users.id, user.id));
      ctx.invalidateQueries();
      return { ok: true, currency: code };
    },
  }),

  // NOTE: there is deliberately NO delete-account action. Users can
  // never delete their own (or any) account from the user side — the
  // owner removed that option entirely (2026-11-19). The admin's Block
  // account option (adminSetUserBlocked) is separate and stays.

  theoremReachCallback: defineAction({
    description:
      "TheoremReach server-to-server reward callback: verifies the HMAC-SHA1 signature with the app's Secret Key (Admin → Settings), then credits the user — found by the Offer Token TheoremReach sends back as user_id — the configured user share of the reward. Idempotent per TheoremReach tx_id. A reversal (reversal=true / negative reward) is recorded in Admin → Postbacks and deducts only what the matching credit paid, never more (#67).",
    request: z.object({
      // All values are strings on purpose: they arrive as URL query
      // parameters and the exact text is part of the signed string.
      user_id: z.string().trim().min(1).max(64),
      tx_id: z.string().trim().min(1).max(120),
      reward: z.string().trim().max(32).optional(),
      reward_amount_in_dollars: z.string().trim().max(32).optional(),
      external_transaction_id: z.string().trim().max(160).optional(),
      reversal: z.string().trim().max(16).optional(),
      hash: z.string().trim().max(120).optional(),
      // The full callback URL exactly as TheoremReach called it, minus
      // the trailing &hash=… — supplied by the standalone server's
      // /theoremreach-callback route from the raw request, because the
      // signature covers that exact string.
      signed_url: z.string().trim().max(4000).optional(),
    }),
    response: z.object({
      status: z.enum(["credited", "duplicate", "unknown_user", "rejected", "reversed", "mismatched_user", "no_original_credit"]),
      creditedCents: z.number(),
      deductedCents: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);

      // Fresh audit #58: ONLY the signed URL's own parameters may
      // credit, and the signed URL must be a callback URL. Before,
      // any parameter missing from the signed URL fell back to the
      // unsigned action arguments — so a signed TheoremReach entry
      // link (which every user receives, signed with the same
      // secret, carrying user_id but no tx_id/reward) could be
      // replayed through this directly-dispatchable action with a
      // fresh unsigned tx_id and an arbitrary unsigned reward, and
      // the signature still verified. Now: no fallback at all, the
      // path must be /theoremreach-callback (entry links and the
      // Surveys API live on theoremreach.com paths), user_id and
      // tx_id must be inside the signed string exactly once, and a
      // reward amount must be inside it too.
      if (!args.signed_url || !args.hash)
        throw new Error("Missing callback signature.");
      let signed: URL;
      try {
        signed = new URL(args.signed_url);
      } catch {
        throw new Error("Invalid signed callback URL.");
      }
      if (signed.pathname !== "/theoremreach-callback")
        throw new Error("Invalid signed callback URL.");
      const q = signed.searchParams;
      const signedParam = (name: string): string | undefined => {
        const all = q.getAll(name);
        if (all.length > 1)
          throw new Error("Invalid signed callback URL.");
        const v = all[0]?.trim();
        return v ? v : undefined;
      };
      const userId = signedParam("user_id");
      const txId = signedParam("tx_id");
      const reward = signedParam("reward");
      const rewardDollars = signedParam("reward_amount_in_dollars");
      const externalTxId = signedParam("external_transaction_id");
      const reversal = signedParam("reversal");
      if (!userId || !txId || (!reward && !rewardDollars))
        throw new Error("Invalid signed callback URL.");

      // Signature verification (TheoremReach docs): the callback is
      // signed with the app's Secret Key as
      // base64url(HMAC-SHA1(secret, full callback URL without &hash=)).
      // Fail closed like the other callbacks (audit fix 2026-12-07,
      // B2): refuse when no secret is set in Admin → Settings —
      // never credit an unverified callback.
      const secret = settings["theoremreach_secret"] ?? "";
      if (!secret) throw new Error("TheoremReach secret is not set.");
      {
        const expected = await theoremReachSignature(secret, args.signed_url);
        // A TLS-terminating proxy can make the received URL read http
        // where TheoremReach signed https — that variant is still an
        // HMAC over the exact parameters with the secret, so try it too.
        const httpsVariant = args.signed_url.startsWith("http://")
          ? `https://${args.signed_url.slice("http://".length)}`
          : null;
        const expectedHttps = httpsVariant
          ? await theoremReachSignature(secret, httpsVariant)
          : null;
        if (args.hash !== expected && args.hash !== expectedHttps)
          throw new Error("Invalid callback signature.");
      }

      // The reward: prefer the explicit USD amount; the app's currency
      // is Dollar at exchange rate 1, so `reward` is dollars too.
      const payoutText = rewardDollars ?? reward ?? "";
      const payout = Number.parseFloat(payoutText);
      if (!Number.isFinite(payout))
        throw new Error("Invalid reward amount.");

      const txnKey = `theoremreach:${txId}`;
      const rawJson = JSON.stringify({
        network: "TheoremReach",
        user_id: userId,
        tx_id: txId,
        reward,
        reward_amount_in_dollars: rewardDollars,
        external_transaction_id: externalTxId,
        reversal: reversal ?? null,
      });
      const findUser = async () => {
        let rows = await db.select().from(schema.users)
          .where(eq(schema.users.offerToken, userId)).limit(1);
        if (!rows[0])
          rows = await db.select().from(schema.users)
            .where(eq(schema.users.userCode, userId)).limit(1);
        return rows[0];
      };

      // Reversal (#67): record it and take back only what the
      // matching credit paid — the same scene as GemiAd/PubScale
      // chargebacks. Before, a reversal vanished with no record and
      // the user kept money TheoremReach had taken back.
      if (reversal === "true" || payout < 0) {
        const [originalRow] = await db.select().from(schema.postbacks)
          .where(eq(schema.postbacks.txnId, txnKey)).limit(1);
        const user = await findUser();
        if (!originalRow) {
          // No credit on record: the reversal itself is recorded so
          // Admin → Postbacks shows it, and a late credit for the
          // same tx_id can never land after its reversal.
          try {
            await db.insert(schema.postbacks).values({
              txnId: txnKey, network: "TheoremReach",
              userId: user?.id ?? null, payout: Math.abs(payout),
              creditedCents: 0, status: "reversed", rawJson,
              kind: "survey",
            });
          } catch {
            return { status: "duplicate" as const, creditedCents: 0, deductedCents: 0 };
          }
          ctx.invalidateQueries();
          return { status: "no_original_credit" as const, creditedCents: 0, deductedCents: 0 };
        }
        if (originalRow.status === "reversed") {
          const [prior] = originalRow.userId != null
            ? await db.select().from(schema.transactions).where(and(
                eq(schema.transactions.userId, originalRow.userId),
                eq(schema.transactions.kind, "admin_adjust"),
                eq(schema.transactions.note, `TheoremReach chargeback (tx_id ${txId})`),
              )).limit(1)
            : [];
          return { status: "duplicate" as const, creditedCents: 0, deductedCents: prior ? -prior.amountCents : 0 };
        }
        if (originalRow.status !== "credited" || originalRow.creditedCents <= 0) {
          // unknown_user / rejected original: nothing was paid, so
          // nothing is taken — flip the record to reversed.
          await db.update(schema.postbacks)
            .set({ status: "reversed", rawJson })
            .where(and(eq(schema.postbacks.id, originalRow.id), eq(schema.postbacks.status, originalRow.status)));
          ctx.invalidateQueries();
          return { status: "reversed" as const, creditedCents: 0, deductedCents: 0 };
        }
        if (!user) return { status: "unknown_user" as const, creditedCents: 0, deductedCents: 0 };
        if (originalRow.userId !== user.id)
          return { status: "mismatched_user" as const, creditedCents: 0, deductedCents: 0 };
        const deducted = await reversePostbackCredit(
          db,
          originalRow,
          user,
          `TheoremReach chargeback (tx_id ${txId})`,
        );
        if (deducted === null)
          return { status: "duplicate" as const, creditedCents: 0, deductedCents: 0 };
        ctx.invalidateQueries();
        return {
          status: deducted.duplicate ? ("duplicate" as const) : ("reversed" as const),
          creditedCents: 0,
          deductedCents: deducted.deductedCents,
        };
      }
      if (payout <= 0) {
        return { status: "rejected" as const, creditedCents: 0, deductedCents: 0 };
      }

      // Fresh audit #58 ceiling: a single survey reward above $500
      // is not plausible — hold it for Admin manual credit (same
      // ceiling as GemiAd unverified / generic plain-secret)
      // instead of auto-crediting, whatever the signature says.
      if (payout > 500) {
        const user = await findUser();
        const row = await recordPostbackAttempt(db, {
          txnKey, network: "TheoremReach", userId: user?.id ?? null,
          payout, status: "held", rawJson, kind: "survey",
        });
        ctx.invalidateQueries();
        if (row?.status === "credited" || row?.status === "reversed")
          return {
            status: "duplicate" as const,
            creditedCents: row.status === "credited" ? row.creditedCents : 0,
            deductedCents: 0,
          };
        return { status: "rejected" as const, creditedCents: 0, deductedCents: 0 };
      }

      // Emergency switch OFF: hold, never credit (Admin can still
      // credit manually from Postbacks if it turns out legitimate).
      // Fresh audit #49: the held row is retryable — once the wall
      // is back ON, TheoremReach's retry claims it and credits.
      if (await offerwallSwitchedOff(db, ["theoremreach"])) {
        const user = await findUser();
        const row = await recordPostbackAttempt(db, {
          txnKey, network: "TheoremReach", userId: user?.id ?? null,
          payout, status: "held", rawJson, kind: "survey",
        });
        ctx.invalidateQueries();
        if (row?.status === "credited" || row?.status === "reversed")
          return {
            status: "duplicate" as const,
            creditedCents: row.status === "credited" ? row.creditedCents : 0,
            deductedCents: 0,
          };
        return { status: "rejected" as const, creditedCents: 0, deductedCents: 0 };
      }

      // Idempotent per TheoremReach transaction ID (namespaced so it
      // can never collide with another network's transaction IDs).
      // Only a terminal credited/reversed row is a duplicate; an
      // unknown_user/held row is claimed and credited now (#49).
      const existing = await existingPostback(db, txnKey);
      if (existing?.status === "credited" || existing?.status === "reversed") {
        return {
          status: "duplicate" as const,
          creditedCents: existing.status === "credited" ? existing.creditedCents : 0,
          deductedCents: 0,
        };
      }
      const user = await findUser();
      if (!user) {
        await recordPostbackAttempt(db, {
          txnKey, network: "TheoremReach", userId: null,
          payout, status: "unknown_user", rawJson, kind: "survey",
        });
        return { status: "unknown_user" as const, creditedCents: 0, deductedCents: 0 };
      }
      if (existing && !(await claimRetryablePostback(db, existing))) {
        const now = await existingPostback(db, txnKey);
        return {
          status: "duplicate" as const,
          creditedCents: now?.status === "credited" ? now.creditedCents : 0,
          deductedCents: 0,
        };
      }

      const creditedCents = await applyRewardCredit(db, settings, user, {
        network: "TheoremReach",
        txnId: txnKey,
        payout,
        note: "TheoremReach survey completed",
        rawJson,
      });
      ctx.invalidateQueries();
      return { status: "credited" as const, creditedCents, deductedCents: 0 };
    },
  }),

  pubscaleCallback: defineAction({
    description:
      "PubScale server-to-server reward callback: verifies the MD5 signature with the S2S secret key (Admin → Settings), then credits the user — found by the Offer Token PubScale sends back as user_id — the configured user share of the reward. Idempotent per PubScale token; zero/negative rewards never credit. The generic partner callback cannot verify PubScale: its signature is MD5, while the generic handler only does HMAC-SHA1/SHA-256 — hence this dedicated action, mirroring theoremReachCallback.",
    request: z.object({
      // All values are strings on purpose: they arrive as URL query
      // parameters and the exact text is part of the signed string.
      user_id: z.string().trim().min(1).max(64),
      value: z.string().trim().max(32),
      token: z.string().trim().min(1).max(120),
      signature: z.string().trim().max(120).optional(),
      // c1 is the offer id the click URL carried (see
      // mapPubscaleOffer): PubScale echoes c1–c5 in the callback
      // for reference. It is NOT part of the MD5 signature and
      // never affects crediting — only the popup's goal ticks
      // (see getCompletedGameGoals).
      c1: z.string().trim().max(200).optional(),
    }),
    response: z.object({
      status: z.enum(["credited", "duplicate", "unknown_user", "rejected"]),
      creditedCents: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);

      // Signature verification (PubScale S2S docs 1.0.6):
      //   signature = hex(MD5("<secret>.<user_id>.<int(value)>.<token>"))
      // The secret key is provided along with the App API key. The
      // value is converted from decimal to integer before signing.
      // Enforced whenever a secret is set in Admin → Settings; with
      // no secret stored, callbacks are refused, never waved through.
      const secret = settings["pubscale_secret_key"] ?? "";
      const payoutNumber = Number.parseFloat(args.value);
      if (!Number.isFinite(payoutNumber))
        throw new Error("Invalid reward amount.");
      if (!secret) throw new Error("PubScale callback secret is not set in Admin → Settings.");
      if (!args.signature) throw new Error("Missing callback signature.");
      const expected = createHash("md5")
        .update(
          `${secret}.${args.user_id}.${Math.trunc(payoutNumber)}.${args.token}`,
        )
        .digest("hex");
      if (!secretsEqual(args.signature.toLowerCase(), expected))
        throw new Error("Invalid callback signature.");

      // The reward value is in Coin — the PubScale dashboard's
      // currency for this offerwall is Coin, $1 = 1,000 Coin — so
      // dollars = value / 1000. UNCONFIRMED until a sandbox callback
      // test proves the unit: if PubScale ever sent dollars, this
      // divisor would under-credit 1000x. Do not call PubScale
      // earnings live until that test passes.
      const payout = payoutNumber / 1000;
      if (payout <= 0) {
        return { status: "rejected" as const, creditedCents: 0 };
      }
      const txnKey = `pubscale:${args.token}`;
      // Emergency switch OFF: hold, never credit. The held row is
      // retryable (#49): wall back ON + PubScale retry = credit.
      if (await offerwallSwitchedOff(db, ["pubscale"])) {
        let heldRows = await db.select().from(schema.users)
          .where(eq(schema.users.offerToken, args.user_id)).limit(1);
        if (!heldRows[0])
          heldRows = await db.select().from(schema.users)
            .where(eq(schema.users.userCode, args.user_id)).limit(1);
        const row = await recordPostbackAttempt(db, {
          txnKey, network: "PubScale", userId: heldRows[0]?.id ?? null,
          payout, status: "held",
          rawJson: JSON.stringify({ network: "PubScale", user_id: args.user_id, value: args.value, token: args.token, held_offerwall_off: true }),
        });
        ctx.invalidateQueries();
        if (row?.status === "credited" || row?.status === "reversed")
          return {
            status: "duplicate" as const,
            creditedCents: row.status === "credited" ? row.creditedCents : 0,
          };
        return { status: "rejected" as const, creditedCents: 0 };
      }

      // Idempotent per PubScale transaction token (namespaced so it
      // can never collide with another network's transaction IDs).
      // Only terminal credited/reversed is a duplicate (#49).
      const existing = await existingPostback(db, txnKey);
      if (existing?.status === "credited" || existing?.status === "reversed") {
        return {
          status: "duplicate" as const,
          creditedCents: existing.status === "credited" ? existing.creditedCents : 0,
        };
      }

      // user_id is the publisher user ID from the entry link = the
      // user's Offer Token (OT-…); fall back to the user code.
      let userRows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.offerToken, args.user_id))
        .limit(1);
      if (!userRows[0]) {
        userRows = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.userCode, args.user_id))
          .limit(1);
      }
      const user = userRows[0];
      const rawJson = JSON.stringify({
        network: "PubScale",
        user_id: args.user_id,
        value: args.value,
        token: args.token,
        ...(args.c1 ? { offerId: args.c1 } : {}),
      });
      if (!user) {
        await recordPostbackAttempt(db, {
          txnKey, network: "PubScale", userId: null,
          payout, status: "unknown_user", rawJson,
        });
        return { status: "unknown_user" as const, creditedCents: 0 };
      }
      if (existing && !(await claimRetryablePostback(db, existing))) {
        const now = await existingPostback(db, txnKey);
        return {
          status: "duplicate" as const,
          creditedCents: now?.status === "credited" ? now.creditedCents : 0,
        };
      }

      const creditedCents = await applyRewardCredit(db, settings, user, {
        network: "PubScale",
        txnId: txnKey,
        payout,
        note: "PubScale offer completed",
        rawJson,
      });
      ctx.invalidateQueries();
      return { status: "credited" as const, creditedCents };
    },
  }),

  pubscaleChargeback: defineAction({
    description:
      "PubScale chargeback/reversal callback: verifies the same MD5 signature as the reward callback with the S2S secret key (Admin → Settings), then deducts ONLY what the matching reward callback previously credited for that PubScale token — the credited user-share cents, never the full payout, never more than the user's current balance, never below $0.00. Idempotent per token; unknown tokens, unknown users and bad signatures deduct nothing. The reversal is a negative admin_adjust transaction whose note contains 'chargeback', so it shows in the user's History and counts in the existing chargeback rate. This is the ONLY place a PubScale callback ever deducts — /pubscale-callback credits and never debits.",
    request: z.object({
      // Same four parameters as the reward callback, same signed
      // string: the chargeback doc sends user_id/value/token/
      // signature with the identical MD5 template.
      user_id: z.string().trim().min(1).max(64),
      value: z.string().trim().max(32),
      token: z.string().trim().min(1).max(120),
      signature: z.string().trim().max(120).optional(),
    }),
    response: z.object({
      status: z.enum([
        "reversed",
        "duplicate",
        "unknown_user",
        "mismatched_user",
        "no_original_credit",
        "rejected",
      ]),
      deductedCents: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);

      // Same signature as the reward callback (PubScale chargeback
      // docs 1.0.10): signature =
      // hex(MD5("<secret>.<user_id>.<int(value)>.<token>")). Refuse
      // whenever the secret is unset or the signature is wrong or
      // missing — a chargeback that cannot be verified deducts
      // nothing, exactly like an unverified reward never credits.
      const secret = settings["pubscale_secret_key"] ?? "";
      const payoutNumber = Number.parseFloat(args.value);
      if (!Number.isFinite(payoutNumber))
        throw new Error("Invalid chargeback amount.");
      if (!secret) throw new Error("PubScale callback secret is not set in Admin → Settings.");
      if (!args.signature) throw new Error("Missing callback signature.");
      const expected = createHash("md5")
        .update(
          `${secret}.${args.user_id}.${Math.trunc(payoutNumber)}.${args.token}`,
        )
        .digest("hex");
      if (!secretsEqual(args.signature.toLowerCase(), expected))
        throw new Error("Invalid callback signature.");

      // The chargeback value is the reward value in Coin, same as the
      // earning callback (dollars = value / 1000). The amount deducted
      // does NOT come from this value: it comes from the original
      // credit stored for this token, so a chargeback can never take
      // more than the user was actually credited.
      const payout = payoutNumber / 1000;
      if (payout <= 0) {
        return { status: "rejected" as const, deductedCents: 0 };
      }

      // The original credit, by the same token the reward callback
      // stored it under (pubscale:<token>).
      const txnKey = `pubscale:${args.token}`;
      const originalRow = await existingPostback(db, txnKey);
      if (!originalRow || originalRow.status === "unknown_user" || originalRow.status === "held") {
        // Fresh audit #49: a chargeback BEFORE its credit leaves a
        // reversed placeholder, so the late credit can never land.
        // A retryable unknown/held row flips to that placeholder.
        let cbRows = await db.select().from(schema.users)
          .where(eq(schema.users.offerToken, args.user_id)).limit(1);
        if (!cbRows[0])
          cbRows = await db.select().from(schema.users)
            .where(eq(schema.users.userCode, args.user_id)).limit(1);
        await recordPostbackAttempt(db, {
          txnKey, network: "PubScale", userId: cbRows[0]?.id ?? null,
          payout, status: "reversed",
          rawJson: JSON.stringify({ network: "PubScale", user_id: args.user_id, value: args.value, token: args.token, chargeback_before_credit: true }),
        });
        ctx.invalidateQueries();
        return { status: "no_original_credit" as const, deductedCents: 0 };
      }
      if (originalRow.status === "reversed") {
        const [prior] = originalRow.userId != null
          ? await db.select().from(schema.transactions).where(and(
              eq(schema.transactions.userId, originalRow.userId),
              eq(schema.transactions.kind, "admin_adjust"),
              eq(schema.transactions.note, `PubScale chargeback (token ${args.token})`),
            )).limit(1)
          : [];
        return { status: "duplicate" as const, deductedCents: prior ? -prior.amountCents : 0 };
      }
      if (originalRow.status !== "credited" || originalRow.creditedCents <= 0) {
        return { status: "no_original_credit" as const, deductedCents: 0 };
      }

      // user_id is the Offer Token PubScale sends back; fall back to
      // the user code — same lookup as pubscaleCallback.
      let userRows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.offerToken, args.user_id))
        .limit(1);
      if (!userRows[0]) {
        userRows = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.userCode, args.user_id))
          .limit(1);
      }
      const user = userRows[0];
      if (!user) {
        return { status: "unknown_user" as const, deductedCents: 0 };
      }
      if (originalRow.userId !== user.id) {
        return { status: "mismatched_user" as const, deductedCents: 0 };
      }

      const deducted = await reversePostbackCredit(
        db,
        originalRow,
        user,
        `PubScale chargeback (token ${args.token})`,
      );
      if (deducted === null)
        return { status: "duplicate" as const, deductedCents: 0 };
      ctx.invalidateQueries();
      return {
        status: deducted.duplicate ? ("duplicate" as const) : ("reversed" as const),
        deductedCents: deducted.deductedCents,
      };
    },
  }),

  gemiadCallback: defineAction({
    description:
      "GemiAd (GemiWall) server-to-server reward + reversal callback: verifies the plain SHA256 signature with the Secret Key (Admin → Settings), then credits the user — found by the Offer Token GemiAd sends back as userId — the configured user share of the payout. Idempotent per GemiAd txid; reversals (status rejected) deduct only what the matching conversion credited, never more. The generic partner callback cannot verify GemiAd: its signature is plain SHA256(userId + offerId + txId + secretKey), while the generic handler only does HMAC-SHA1/SHA-256 — hence this dedicated action, mirroring pubscaleCallback.",
    request: z.object({
      // All values are strings on purpose: they arrive as URL query
      // parameters and the exact text is part of the signed string.
      userId: z.string().trim().min(1).max(64),
      offerId: z.string().trim().min(1).max(120),
      offerName: z.string().trim().max(200).optional(),
      eventId: z.string().trim().max(120).optional(),
      eventName: z.string().trim().max(200).optional(),
      payout: z.string().trim().max(32),
      reward: z.string().trim().max(32).optional(),
      txid: z.string().trim().min(1).max(120),
      status: z.string().trim().max(32).optional(),
      ip: z.string().trim().max(64).optional(),
      sub1: z.string().trim().max(120).optional(),
      sub2: z.string().trim().max(120).optional(),
      hash: z.string().trim().max(128).optional(),
    }),
    response: z.object({
      status: z.enum([
        "credited",
        "duplicate",
        "unknown_user",
        "rejected",
        "reversed",
        "mismatched_user",
        "no_original_credit",
        "held",
      ]),
      creditedCents: z.number(),
      deductedCents: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);

      // Signature verification (GemiAd Postbacks docs): the callback
      // is signed with the placement's Secret Key as
      //   hash = hex(SHA256(userId + offerId + txId + secretKey))
      // — a PLAIN hash, not an HMAC, over the three values exactly
      // as received, concatenated with no separators. Enforced
      // always: with no secret stored, callbacks are refused, never
      // waved through (same policy as PubScale).
      const secret = settings["gemiad_secret_key"] ?? "";
      if (!secret)
        throw new Error(
          "GemiAd callback secret is not set in Admin → Settings.",
        );
      if (!args.hash) throw new Error("Missing callback signature.");
      const expected = createHash("sha256")
        .update(`${args.userId}${args.offerId}${args.txid}${secret}`)
        .digest("hex");
      if (!secretsEqual(args.hash.toLowerCase(), expected))
        throw new Error("Invalid callback signature.");

      const payoutNumber = Number.parseFloat(args.payout);
      if (!Number.isFinite(payoutNumber))
        throw new Error("Invalid payout amount.");

      // The transaction key, namespaced so it can never collide with
      // another network's transaction IDs. One key covers the
      // conversion AND its reversal: GemiAd sends both to this same
      // URL, the reversal with the same txid.
      const txnKey = `gemiad:${args.txid}`;

      // Fresh audit #52: status, payout and eventId are NOT signed,
      // so a captured hash could be replayed with altered unsigned
      // fields. GemiAd's docs (checked 2026-12-05) say callbacks
      // come from their server IP 64.226.92.208 and status is
      // "completed" / "rejected" (reversals carry a negative
      // payout). A known public source IP that is not GemiAd's is
      // therefore never auto-credited and never deducts: credits
      // are held for Admin (retryable — GemiAd's own retry from
      // their IP claims the held row and credits), reversals are
      // refused and flagged on the original row. If GemiAd ever
      // moves server, money waits in Admin → Postbacks instead of
      // moving wrongly; update this list then. Unknown/private
      // source (local test, platform proxy with no forwarded IP)
      // keeps the other checks below as the defence.
      const gemiadSourceIp = clientIpFromCtx(ctx);
      const gemiadSourceTrusted =
        !gemiadSourceIp ||
        gemiadSourceIp === "64.226.92.208" ||
        /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fe80:|f[cd])/i.test(
          gemiadSourceIp,
        );
      const gemiadStatus = (args.status ?? "").trim().toLowerCase();
      const flagGemiadOriginal = async (flag: string) => {
        const row = await existingPostback(db, txnKey);
        if (!row || row.status !== "credited") return;
        try {
          const v = JSON.parse(row.rawJson) as Record<string, unknown>;
          if (v && typeof v === "object" && !Array.isArray(v)) {
            v[flag] = true;
            v[`${flag}_source_ip`] = gemiadSourceIp;
            v[`${flag}_payout`] = args.payout;
            await db
              .update(schema.postbacks)
              .set({ rawJson: JSON.stringify(v) })
              .where(
                and(
                  eq(schema.postbacks.id, row.id),
                  eq(schema.postbacks.status, "credited"),
                ),
              );
          }
        } catch { /* flagging is best-effort; the refusal stands */ }
      };

      // Reversals: GemiAd sends status "rejected" with a negative
      // payout/reward and the SAME txid as the original conversion.
      // They never credit — they deduct only what the matching
      // conversion credited (below), exactly like pubscaleChargeback,
      // except on this same endpoint.
      if (gemiadStatus === "rejected") {
        // Unsigned-status flip defence (#52): a real GemiAd reversal
        // always carries a NEGATIVE payout from GemiAd's own server.
        // status=rejected with a positive payout, or from any other
        // public IP, is a replayed hash with altered fields — it
        // deducts nothing and leaves no placeholder that could
        // block the real conversion.
        if (payoutNumber >= 0 || !gemiadSourceTrusted) {
          await flagGemiadOriginal("reversal_refused_unsigned_flip");
          return {
            status: "rejected" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        }
        const originalRow = await existingPostback(db, txnKey);
        if (!originalRow || originalRow.status === "unknown_user" || originalRow.status === "held") {
          // Fresh audit #49: chargeback before credit leaves a
          // reversed placeholder — the late credit never lands.
          let cbRows = await db.select().from(schema.users)
            .where(eq(schema.users.offerToken, args.userId)).limit(1);
          if (!cbRows[0])
            cbRows = await db.select().from(schema.users)
              .where(eq(schema.users.userCode, args.userId)).limit(1);
          await recordPostbackAttempt(db, {
            txnKey, network: "GemiAd", userId: cbRows[0]?.id ?? null,
            payout: Math.abs(payoutNumber), status: "reversed",
            rawJson: JSON.stringify({ network: "GemiAd", userId: args.userId, offerId: args.offerId, payout: args.payout, txid: args.txid, status: args.status ?? null, chargeback_before_credit: true }),
          });
          ctx.invalidateQueries();
          return {
            status: "no_original_credit" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        }
        if (originalRow.status === "reversed") {
          const [prior] = originalRow.userId != null
            ? await db.select().from(schema.transactions).where(and(
                eq(schema.transactions.userId, originalRow.userId),
                eq(schema.transactions.kind, "admin_adjust"),
                eq(schema.transactions.note, `GemiAd chargeback (txid ${args.txid})`),
              )).limit(1)
            : [];
          return {
            status: "duplicate" as const,
            creditedCents: 0,
            deductedCents: prior ? -prior.amountCents : 0,
          };
        }
        if (originalRow.status !== "credited" || originalRow.creditedCents <= 0) {
          return {
            status: "no_original_credit" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        }
        // The reversal amount must mirror the original claimed
        // payout (payout is unsigned — a replay with a made-up
        // amount must not deduct; a real GemiAd reversal repeats
        // the conversion amount, negative). Mismatch: no deduction,
        // flagged on the row for Admin to see in Postbacks.
        let claimedOriginal = originalRow.payout;
        try {
          const v = JSON.parse(originalRow.rawJson) as Record<string, unknown>;
          if (typeof v.payout_claimed === "number" && v.payout_claimed > 0)
            claimedOriginal = v.payout_claimed;
        } catch { /* fall back to the stored payout */ }
        if (
          Math.abs(Math.abs(payoutNumber) - claimedOriginal) >
          Math.max(0.02, claimedOriginal * 0.01)
        ) {
          await flagGemiadOriginal("reversal_refused_amount_mismatch");
          return {
            status: "rejected" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        }

        // userId is the Offer Token GemiAd sends back; fall back to
        // the user code — same lookup as the credit path below.
        let revUserRows = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.offerToken, args.userId))
          .limit(1);
        if (!revUserRows[0]) {
          revUserRows = await db
            .select()
            .from(schema.users)
            .where(eq(schema.users.userCode, args.userId))
            .limit(1);
        }
        const revUser = revUserRows[0];
        if (!revUser) {
          return {
            status: "unknown_user" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        }
        if (originalRow.userId !== revUser.id) {
          return {
            status: "mismatched_user" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        }

        const deducted = await reversePostbackCredit(
          db,
          originalRow,
          revUser,
          `GemiAd chargeback (txid ${args.txid})`,
        );
        if (deducted === null)
          return { status: "duplicate" as const, creditedCents: 0, deductedCents: 0 };
        ctx.invalidateQueries();
        return {
          status: deducted.duplicate
            ? ("duplicate" as const)
            : ("reversed" as const),
          creditedCents: 0,
          deductedCents: deducted.deductedCents,
        };
      }

      // Conversions: negative or zero payouts never credit and never
      // debit automatically — same rule as TheoremReach and the
      // generic partner callback.
      if (payoutNumber <= 0) {
        return {
          status: "rejected" as const,
          creditedCents: 0,
          deductedCents: 0,
        };
      }

      // Only a credit status credits (#52): GemiAd documents
      // "completed" (empty = bare test send); common synonyms are
      // accepted so a wording change at GemiAd cannot silently
      // stop crediting. Status is unsigned, so any OTHER value —
      // pending, cancelled, invented — is held for Admin instead
      // of crediting on an altered field. Held is retryable.
      if (
        !["", "completed", "complete", "approved", "success",
          "successful", "credited", "1", "true"].includes(gemiadStatus)
      ) {
        let heldRows = await db.select().from(schema.users)
          .where(eq(schema.users.offerToken, args.userId)).limit(1);
        if (!heldRows[0])
          heldRows = await db.select().from(schema.users)
            .where(eq(schema.users.userCode, args.userId)).limit(1);
        const row = await recordPostbackAttempt(db, {
          txnKey, network: "GemiAd", userId: heldRows[0]?.id ?? null,
          payout: payoutNumber, status: "held",
          rawJson: JSON.stringify({ network: "GemiAd", userId: args.userId, offerId: args.offerId, eventId: args.eventId ?? null, payout: args.payout, txid: args.txid, status: args.status ?? null, held_unknown_status: true }),
        });
        ctx.invalidateQueries();
        if (row?.status === "credited" || row?.status === "reversed")
          return {
            status: "duplicate" as const,
            creditedCents: row.status === "credited" ? row.creditedCents : 0,
            deductedCents: 0,
          };
        return { status: "held" as const, creditedCents: 0, deductedCents: 0 };
      }
      // Known public source IP that is not GemiAd's server: hold,
      // never auto-credit a replayed hash (#52). GemiAd's retry
      // from their own IP claims this held row and credits.
      if (!gemiadSourceTrusted) {
        let heldRows = await db.select().from(schema.users)
          .where(eq(schema.users.offerToken, args.userId)).limit(1);
        if (!heldRows[0])
          heldRows = await db.select().from(schema.users)
            .where(eq(schema.users.userCode, args.userId)).limit(1);
        const row = await recordPostbackAttempt(db, {
          txnKey, network: "GemiAd", userId: heldRows[0]?.id ?? null,
          payout: payoutNumber, status: "held",
          rawJson: JSON.stringify({ network: "GemiAd", userId: args.userId, offerId: args.offerId, eventId: args.eventId ?? null, payout: args.payout, txid: args.txid, status: args.status ?? null, held_untrusted_source_ip: gemiadSourceIp }),
        });
        ctx.invalidateQueries();
        if (row?.status === "credited" || row?.status === "reversed")
          return {
            status: "duplicate" as const,
            creditedCents: row.status === "credited" ? row.creditedCents : 0,
            deductedCents: 0,
          };
        return { status: "held" as const, creditedCents: 0, deductedCents: 0 };
      }

      // Emergency switch OFF: hold, never credit. Held is
      // retryable (#49) once the wall is back ON.
      if (await offerwallSwitchedOff(db, ["gemiad", "gemiwall"])) {
        let heldRows = await db.select().from(schema.users)
          .where(eq(schema.users.offerToken, args.userId)).limit(1);
        if (!heldRows[0])
          heldRows = await db.select().from(schema.users)
            .where(eq(schema.users.userCode, args.userId)).limit(1);
        const row = await recordPostbackAttempt(db, {
          txnKey, network: "GemiAd", userId: heldRows[0]?.id ?? null,
          payout: payoutNumber, status: "held",
          rawJson: JSON.stringify({ network: "GemiAd", userId: args.userId, offerId: args.offerId, payout: args.payout, txid: args.txid, held_offerwall_off: true }),
        });
        ctx.invalidateQueries();
        if (row?.status === "credited" || row?.status === "reversed")
          return {
            status: "duplicate" as const,
            creditedCents: row.status === "credited" ? row.creditedCents : 0,
            deductedCents: 0,
          };
        return { status: "held" as const, creditedCents: 0, deductedCents: 0 };
      }

      // Idempotent per GemiAd transaction ID. Only terminal
      // credited/reversed is a duplicate (#49) — with one #52
      // exception: a chargeback-first PLACEHOLDER (reversed, 0
      // credited) may itself be an unsigned status flip sent
      // before the real conversion. A later verified credit for
      // that txn is therefore HELD for Admin (who can see both
      // attempts in the raw record and credit manually if the
      // conversion was real) instead of being swallowed as a
      // duplicate or auto-credited over a real chargeback.
      const existing = await existingPostback(db, txnKey);
      if (
        existing?.status === "reversed" &&
        existing.creditedCents === 0 &&
        existing.rawJson.includes("chargeback_before_credit")
      ) {
        const flipped = await db
          .update(schema.postbacks)
          .set({
            status: "held",
            payout: payoutNumber,
            rawJson: JSON.stringify({
              network: "GemiAd", userId: args.userId, offerId: args.offerId,
              eventId: args.eventId ?? null, payout: args.payout,
              payout_claimed: payoutNumber, txid: args.txid,
              status: args.status ?? null,
              held_after_reversal_placeholder: true,
            }),
          })
          .where(
            and(
              eq(schema.postbacks.id, existing.id),
              eq(schema.postbacks.status, "reversed"),
              eq(schema.postbacks.creditedCents, 0),
            ),
          )
          .returning({ id: schema.postbacks.id });
        ctx.invalidateQueries();
        return {
          status: flipped.length === 1 ? ("held" as const) : ("duplicate" as const),
          creditedCents: 0,
          deductedCents: 0,
        };
      }
      if (existing?.status === "credited" || existing?.status === "reversed") {
        return {
          status: "duplicate" as const,
          creditedCents: existing.status === "credited" ? existing.creditedCents : 0,
          deductedCents: 0,
        };
      }

      // userId is the publisher user ID from the entry link = the
      // user's Offer Token (OT-…); fall back to the user code.
      let userRows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.offerToken, args.userId))
        .limit(1);
      if (!userRows[0]) {
        userRows = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.userCode, args.userId))
          .limit(1);
      }
      const user = userRows[0];
      // Audit #6 payout tamper check (see gemiadListedPayout): the
      // hash does not cover payout, so the claimed amount is capped
      // at GemiAd's own listed payout for this offer/event when the
      // offer is in their list; an unverifiable amount above the
      // sanity ceiling is held for Admin manual credit, never
      // auto-credited. A legitimate payout at or under the listed
      // amount credits exactly as before.
      const listedPayout = await gemiadListedPayout(
        db,
        secret,
        args.offerId,
        args.eventId,
      );
      const eventMismatch = listedPayout === -1;
      const ceiling =
        listedPayout != null && listedPayout > 0
          ? listedPayout * 1.05 + 0.01
          : GEMIAD_UNVERIFIED_CEILING_USD;
      const heldForAdmin =
        eventMismatch ||
        (listedPayout == null && payoutNumber > ceiling);
      const effectivePayout = heldForAdmin
        ? payoutNumber
        : Math.min(payoutNumber, ceiling);
      const payoutCapped = !heldForAdmin && effectivePayout < payoutNumber;
      // offer_name / offer_title aliases: offerInfoFromRaw (used by
      // applyRewardCredit and the feeds) reads snake_case keys, while
      // GemiAd sends camelCase — store both so the completed offer
      // shows its real name instead of just "GemiAd".
      const rawJson = JSON.stringify({
        network: "GemiAd",
        userId: args.userId,
        offerId: args.offerId,
        offerName: args.offerName ?? null,
        offer_name: args.offerName ?? null,
        offer_title: args.offerName ?? null,
        eventId: args.eventId ?? null,
        eventName: args.eventName ?? null,
        event_name: args.eventName ?? null,
        payout: args.payout,
        payout_claimed: payoutNumber,
        payout_credited_basis: heldForAdmin ? 0 : effectivePayout,
        payout_listed: eventMismatch ? null : listedPayout,
        payout_capped: payoutCapped,
        held_for_admin: heldForAdmin,
        held_event_mismatch: eventMismatch,
        reward: args.reward ?? null,
        txid: args.txid,
        status: args.status ?? null,
        ip: args.ip ?? null,
        sub1: args.sub1 ?? null,
        sub2: args.sub2 ?? null,
      });
      if (!user) {
        await recordPostbackAttempt(db, {
          txnKey, network: "GemiAd", userId: null,
          payout: payoutNumber, status: "unknown_user", rawJson,
        });
        return {
          status: "unknown_user" as const,
          creditedCents: 0,
          deductedCents: 0,
        };
      }

      if (heldForAdmin) {
        await recordPostbackAttempt(db, {
          txnKey, network: "GemiAd", userId: user.id,
          payout: payoutNumber, status: "held", rawJson,
        });
        ctx.invalidateQueries();
        return {
          status: "held" as const,
          creditedCents: 0,
          deductedCents: 0,
        };
      }
      if (existing && !(await claimRetryablePostback(db, existing))) {
        const now = await existingPostback(db, txnKey);
        return {
          status: "duplicate" as const,
          creditedCents: now?.status === "credited" ? now.creditedCents : 0,
          deductedCents: 0,
        };
      }
      const creditedCents = await applyRewardCredit(db, settings, user, {
        network: "GemiAd",
        txnId: txnKey,
        payout: effectivePayout,
        note: "GemiAd offer completed",
        rawJson,
      });
      ctx.invalidateQueries();
      if (creditedCents <= 0) {
        return {
          status: "rejected" as const,
          creditedCents: 0,
          deductedCents: 0,
        };
      }
      return {
        status: "credited" as const,
        creditedCents,
        deductedCents: 0,
      };
    },
  }),

  partnerCallback: defineAction({
    description:
      "Reward callback for an owner-configured partner (Admin → Partner Callbacks): reads the user ID, transaction ID and payout from the parameter names the owner set for that partner, checks the secret/signature the owner configured (secret parameter / HMAC-SHA1 / HMAC-SHA256 — a partner with no secret check configured is refused, never credited), then credits the user the configured user share through the same path as the built-in postbacks. A reversal (negative payout, or a reversal status value) deducts only what the matching credit paid, and a chargeback arriving before its credit leaves a reversed placeholder so the late credit never lands. Idempotent per partner + transaction ID; unknown_user/held rows are retryable, credited/reversed are terminal.",
    request: z.object({
      // The partner's key from its callback address:
      // /partner-callback/<key> on the standalone server.
      key: z.string().trim().min(1).max(60),
      // Every query parameter the partner sent, verbatim — which ones
      // mean user / transaction / payout / signature is decided by the
      // owner's saved config, never by fixed names here. Bounded in
      // the handler (fresh audit #50): raw params were unbounded and
      // were stored verbatim in the postback log.
      params: z.record(z.string(), z.string()),
    }),
    response: z.object({
      status: z.enum([
        "credited",
        "duplicate",
        "unknown_user",
        "rejected",
        "reversed",
        "held",
        "mismatched_user",
        "no_original_credit",
      ]),
      creditedCents: z.number(),
      deductedCents: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const key = args.key.toLowerCase();
      const rows = await db
        .select()
        .from(schema.partnerCallbacks)
        .where(eq(schema.partnerCallbacks.key, key))
        .limit(1);
      const config = rows[0];
      if (!config || config.active !== 1)
        throw new Error("Unknown partner callback.");

      // Fresh audit #50: bound the raw parameter set before any of
      // it is signed over, stored, or logged. A real partner sends
      // a handful of short values; anything bigger is abuse or a
      // broken integration, never a credit.
      const params = args.params;
      const paramEntries = Object.entries(params);
      if (
        paramEntries.length > 32 ||
        paramEntries.some(([k, v]) => k.length > 60 || v.length > 500) ||
        paramEntries.reduce((n, [k, v]) => n + k.length + v.length, 0) > 12000
      )
        throw new Error("Callback parameters are too large.");
      const userId = (params[config.userParam] ?? "").trim();
      const txId = (params[config.txnParam] ?? "").trim();
      const payoutRaw = (params[config.payoutParam] ?? "").trim();
      if (!userId || !txId || !payoutRaw)
        throw new Error(
          `Missing callback parameters: this partner must send ${config.userParam}, ${config.txnParam} and ${config.payoutParam}.`,
        );
      if (userId.length > 120 || txId.length > 120 || payoutRaw.length > 32)
        throw new Error("Callback parameters are too large.");

      // Strong auth (audit #7): a partner callback MUST prove itself.
      // A legacy config saved with authMethod "none" (no check) is
      // refused outright — anyone who learns the callback address
      // could otherwise credit themselves any amount. The owner sets
      // a secret/signature in Admin → Partner Callbacks to re-enable.
      if (config.authMethod === "none")
        throw new Error(
          "This partner's callback has no secret check configured in Admin → Partner Callbacks, so it is refused.",
        );
      {
        // A stored secret is required — a config that names a method
        // but has no secret is a setup mistake, so the callback is
        // refused, never waved through. Fresh audit #50: a plain
        // secret travels in every callback URL, so it must be long
        // (16+; enforced at Admin save too) — and even then it is
        // replayable by anyone who captures one callback, which is
        // why plain-secret payouts above the ceiling below are held
        // for Admin instead of auto-credited. HMAC is the strong
        // method: the secret itself never travels.
        if (!config.secret)
          throw new Error(
            "This partner's callback secret is not set in Admin → Partner Callbacks.",
          );
        if (config.authMethod === "secret" && config.secret.length < 16)
          throw new Error(
            "This partner's plain secret is too short — set a secret of at least 16 characters (or an HMAC signature) in Admin → Partner Callbacks.",
          );
        if (config.authMethod !== "secret" && config.secret.length < 8)
          throw new Error(
            "This partner's callback secret is too short — check Admin → Partner Callbacks.",
          );
        const given = (params[config.secretParam] ?? "").trim();
        if (!given) throw new Error("Missing callback signature.");
        if (config.authMethod === "secret") {
          if (!secretsEqual(given, config.secret))
            throw new Error("Invalid callback secret.");
        } else {
          const hash = config.authMethod === "hmac_sha1" ? "SHA-1" : "SHA-256";
          const statusRaw = (
            params[config.statusParam || "status"] ?? ""
          ).trim();
          // Which string this partner signs depends on its format:
          // "colon" signs "{user}:{txn}:{payout}";
          // "custom" signs the admin-typed template;
          // every other HMAC partner signs the sorted, percent-
          // encoded name=value&name=value pairs (#50).
          let expected: string;
          if (config.sigFormat === "colon" && config.statusParam)
            // The colon string does not cover the status, so a
            // captured signature could flip a reversal into a credit.
            throw new Error(
              "This partner's signature format does not cover its status parameter — check Admin → Partner Callbacks.",
            );
          if (config.sigFormat === "colon") {
            // Delimiter ambiguity (#50): a ":" inside the user or
            // transaction value lets one captured signature be
            // re-cut into a different user/transaction pair.
            if (userId.includes(":") || txId.includes(":"))
              throw new Error("Invalid callback parameters.");
            expected = await partnerHmacHexRaw(
              config.secret,
              `${userId}:${txId}:${payoutRaw}`,
              hash,
            );
          } else if (config.sigFormat === "custom") {
            const templateError = sigTemplateError(
              config.sigTemplate ?? "",
              [
                config.userParam,
                config.txnParam,
                config.payoutParam,
                config.statusParam,
              ],
              {
                user: config.userParam,
                tx: config.txnParam,
                amount: config.payoutParam,
                status: config.statusParam || undefined,
              },
            );
            if (templateError)
              throw new Error(
                "This partner's signature template does not cover the user, transaction and amount — check Admin → Partner Callbacks.",
              );
            // Delimiter ambiguity (#50): if the user/transaction
            // value itself contains one of the template's literal
            // separators, the signed string can be re-cut.
            const literals = (config.sigTemplate ?? "")
              .split(/\{[^{}]+\}/)
              .filter((chunk) => chunk.length > 0);
            if (
              literals.some(
                (chunk) => userId.includes(chunk) || txId.includes(chunk),
              )
            )
              throw new Error("Invalid callback parameters.");
            const canonical = resolveSigTemplate(
              config.sigTemplate ?? "",
              { user: userId, tx: txId, amount: payoutRaw, status: statusRaw },
              params,
            );
            if (canonical === null)
              throw new Error(
                "This partner's signature template cannot be resolved — check Admin → Partner Callbacks.",
              );
            expected = await partnerHmacHexRaw(config.secret, canonical, hash);
          } else {
            expected = await partnerHmacHex(
              config.secret,
              params,
              config.secretParam,
              hash,
            );
          }
          if (!secretsEqual(given.toLowerCase(), expected))
            throw new Error("Invalid callback signature.");
        }
      }

      // Strict amount (audit #7): "1abc" / "1e9" style values are not
      // amounts a partner sends — refuse instead of parseFloat's
      // partial read.
      if (!/^-?\d+(\.\d+)?$/.test(payoutRaw))
        throw new Error("Invalid payout amount.");
      const payoutNumber = Number.parseFloat(payoutRaw);
      if (!Number.isFinite(payoutNumber))
        throw new Error("Invalid payout amount.");
      let payout =
        config.payoutInCents === 1 ? payoutNumber / 100 : payoutNumber;
      // Partners that price in units (e.g. 1000 units per $1) divide
      // by the configured divisor to reach dollars.
      // Units per $1 can only shrink a payout, never grow it
      // (audit #7): a divisor below 1 would multiply the amount.
      if (
        !Number.isFinite(config.payoutDivisor) ||
        config.payoutDivisor < 1 ||
        config.payoutDivisor > 1000000
      )
        throw new Error(
          "This partner's units-per-$1 setting is invalid — check Admin → Partner Callbacks.",
        );
      payout = payout / config.payoutDivisor;

      // Status gate + reversal detection (fresh audit #50: the
      // generic callback had NO chargeback path — a reversal was
      // simply rejected and the user kept money the partner took
      // back). Only the configured credit value credits. A negative
      // payout, or a reversal-like status value, is a chargeback:
      // it deducts only what the matching credit paid. Any other
      // status (pending, missing, …) neither credits nor debits —
      // dropping the status must not turn a reversal into a credit
      // (audit #7), and a pending state must not deduct either.
      const statusValue = config.statusParam
        ? (params[config.statusParam] ?? "").trim()
        : "";
      const isCreditStatus =
        !config.statusParam || statusValue === config.statusCreditValue;
      const isReversalStatus =
        config.statusParam !== "" &&
        statusValue !== config.statusCreditValue &&
        (/^(0|rejected|reversed|reversal|chargeback|charge_back|cancelled|canceled|fraud|denied|failed|invalid)$/i.test(
          statusValue,
        ) ||
          (config.statusCreditValue === "1" && statusValue === "0"));
      const isReversal = payout < 0 || isReversalStatus;

      const txnKey = `partner:${config.key}:${txId}`;
      const rawJson = JSON.stringify({
        partner: config.key,
        params: redactedPartnerParams(params, config.secretParam, config.secret),
      });
      const findUser = async () => {
        // Offer Token first, then user code. A plain numeric account
        // ID is NOT accepted (audit #7) — IDs are guessable.
        let userRows = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.offerToken, userId))
          .limit(1);
        if (!userRows[0])
          userRows = await db
            .select()
            .from(schema.users)
            .where(eq(schema.users.userCode, userId))
            .limit(1);
        return userRows[0];
      };
      const existing = await existingPostback(db, txnKey);

      if (isReversal) {
        if (!existing || existing.status === "unknown_user" || existing.status === "held") {
          // Chargeback before credit (#49): reversed placeholder,
          // so the late credit for this txn never lands.
          const user = await findUser();
          await recordPostbackAttempt(db, {
            txnKey, network: config.name, userId: user?.id ?? null,
            payout: Math.abs(payout), status: "reversed", rawJson,
          });
          ctx.invalidateQueries();
          return {
            status: "no_original_credit" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        }
        if (existing.status === "reversed") {
          const [prior] = existing.userId != null
            ? await db.select().from(schema.transactions).where(and(
                eq(schema.transactions.userId, existing.userId),
                eq(schema.transactions.kind, "admin_adjust"),
                eq(schema.transactions.note, `${config.name} chargeback (tx ${txId})`),
              )).limit(1)
            : [];
          return {
            status: "duplicate" as const,
            creditedCents: 0,
            deductedCents: prior ? -prior.amountCents : 0,
          };
        }
        if (existing.creditedCents <= 0)
          return {
            status: "no_original_credit" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        const user = await findUser();
        if (!user)
          return {
            status: "unknown_user" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        if (existing.userId !== user.id)
          return {
            status: "mismatched_user" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        const deducted = await reversePostbackCredit(
          db,
          existing,
          user,
          `${config.name} chargeback (tx ${txId})`,
        );
        if (deducted === null)
          return {
            status: "duplicate" as const,
            creditedCents: 0,
            deductedCents: 0,
          };
        ctx.invalidateQueries();
        return {
          status: deducted.duplicate
            ? ("duplicate" as const)
            : ("reversed" as const),
          creditedCents: 0,
          deductedCents: deducted.deductedCents,
        };
      }
      if (!isCreditStatus || payout <= 0)
        return {
          status: "rejected" as const,
          creditedCents: 0,
          deductedCents: 0,
        };

      // Terminal rows are duplicates; unknown/held rows are claimed
      // and credited on this retry (#49).
      if (existing?.status === "credited" || existing?.status === "reversed")
        return {
          status: "duplicate" as const,
          creditedCents: existing.status === "credited" ? existing.creditedCents : 0,
          deductedCents: 0,
        };

      const user = await findUser();
      // Emergency switch OFF on the wall card stops this partner's
      // money (chargebacks above still deduct — that protects the
      // owner). The verified attempt is recorded HELD so Admin can
      // credit manually, and a retry after switch-ON credits (#49).
      // Plain-secret payouts above the ceiling are held the same
      // way (#50): a captured secret must not auto-credit a fortune.
      const switchedOff = await offerwallSwitchedOff(db, [
        config.name,
        config.key,
      ]);
      const secretCeilingHeld =
        config.authMethod === "secret" && payout > 500;
      if (switchedOff || secretCeilingHeld) {
        await recordPostbackAttempt(db, {
          txnKey, network: config.name, userId: user?.id ?? null,
          payout, status: "held", rawJson,
        });
        ctx.invalidateQueries();
        return {
          status: "held" as const,
          creditedCents: 0,
          deductedCents: 0,
        };
      }
      if (!user) {
        await recordPostbackAttempt(db, {
          txnKey, network: config.name, userId: null,
          payout, status: "unknown_user", rawJson,
        });
        return {
          status: "unknown_user" as const,
          creditedCents: 0,
          deductedCents: 0,
        };
      }
      if (existing && !(await claimRetryablePostback(db, existing))) {
        const now = await existingPostback(db, txnKey);
        return {
          status: "duplicate" as const,
          creditedCents: now?.status === "credited" ? now.creditedCents : 0,
          deductedCents: 0,
        };
      }

      const creditedCents = await applyRewardCredit(db, settings, user, {
        network: config.name,
        txnId: txnKey,
        payout,
        note: `${config.name} completed`,
        rawJson,
      });
      ctx.invalidateQueries();
      return {
        status: "credited" as const,
        creditedCents,
        deductedCents: 0,
      };
    },
  }),

  // ------------------------------------------------------------ admin auth

  adminLogin: defineAction({
    description:
      "Signs the site owner into the hidden admin panel with username and password. When a security question is set, a correct password returns the question first (no token); the owner then signs in again with the answer — or the one-time recovery code, which turns the question off.",
    request: z.object({
      username: z.string().trim().min(1).max(80),
      password: z.string().min(1).max(200),
      securityAnswer: z.string().max(200).optional(),
      recoveryCode: z.string().max(60).optional(),
    }),
    response: z.object({
      token: z.string().nullable(),
      securityQuestion: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      // Brute-force protection (audit fix 2026-12-07, B3): 5 wrong
      // attempts lock the admin login for 15 minutes. A wrong
      // security answer / recovery code counts the same way. Fix
      // #13: the lock is per username+IP — a stranger guessing the
      // owner's username locks only their own connection, never the
      // owner signing in from his.
      const lockKey = `admin:${args.username.toLowerCase()}`;
      const loginIp = clientIpFromCtx(ctx);
      await loginAttemptGate(lockKey);
      checkLoginLockout(lockKey, loginIp);
      const { ok: passwordOk, migrateToHash } =
        await verifyAdminCredentials(settings, args.username, args.password);
      if (!passwordOk) {
        recordLoginFailure(lockKey, loginIp);
        throw new Error("Wrong username or password.");
      }
      // Snapshot of exactly what was verified (#43/#44): the session
      // insert below only lands while these stored values are still
      // current, so a password/security change that commits during
      // verification cannot be followed by a stale live session.
      const snap = adminSnapshotFrom(settings);
      if (migrateToHash) {
        // Legacy plaintext / env password -> hash, but ONLY if the
        // stored value is still the one just verified: a concurrent
        // password change must never be overwritten by this login.
        const migratedHash = await hashPassword(args.password);
        const migrated = (await db.all(sql`
          INSERT INTO settings (key, value)
          SELECT 'admin_password', ${migratedHash}
          WHERE COALESCE(
            (SELECT value FROM settings WHERE key = 'admin_password'), ''
          ) = ${snap.passwordStored}
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
            WHERE settings.value = ${snap.passwordStored}
          RETURNING key`)) as unknown[];
        if (migrated.length !== 1)
          throw new Error("Wrong username or password.");
        snap.passwordStored = migratedHash;
      }
      // Second step (fix #45): only a correct password ever reveals
      // the question, and no session exists until it is answered.
      const question = adminSecurityQuestionFrom(settings);
      if (question) {
        const answer = normalizeSecurityAnswer(args.securityAnswer ?? "");
        const recovery = normalizeRecoveryCode(args.recoveryCode ?? "");
        if (!answer && !recovery)
          return { token: null, securityQuestion: question };
        if (recovery) {
          const recoveryOk = await verifyPassword(
            recovery,
            settings["admin_security_recovery"] ?? "",
          );
          if (!recoveryOk) {
            recordLoginFailure(lockKey, loginIp);
            throw new Error("Wrong recovery code.");
          }
          // One-time code, claimed atomically (#44): clearing the
          // question/answer/recovery AND issuing the session is one
          // batch, chained on changes() from a guarded first update
          // that only the FIRST concurrent use can win. Every other
          // simultaneous use of the same code gets no session, and a
          // crash mid-claim rolls the whole thing back — the code
          // can never issue two sessions or leave the old recovery
          // hash valid behind a cleared question.
          const token = newToken("adm");
          await db.batch([
            db.run(sql`
              UPDATE settings SET value = ''
              WHERE key = 'admin_security_recovery'
                AND value = ${snap.recoveryHash}
                AND ${adminSnapshotGuard(snap)}`),
            db.run(sql`
              UPDATE settings SET value = ''
              WHERE key = 'admin_security_question' AND changes() = 1`),
            db.run(sql`
              UPDATE settings SET value = ''
              WHERE key = 'admin_security_answer' AND changes() = 1`),
            db.run(sql`
              INSERT INTO sessions (token, user_id, created_at)
              SELECT ${token}, -1, ${Date.now()} WHERE changes() = 1`),
          ] as never);
          // The token is fresh and unique, so its row existing is
          // exactly "this claim won".
          const issued = await db
            .select({ token: schema.sessions.token })
            .from(schema.sessions)
            .where(eq(schema.sessions.token, token))
            .limit(1);
          if (issued.length !== 1)
            // The code was correct but a concurrent use (or a
            // credential change) won — not a guessing failure, so
            // it does not count toward the lockout.
            throw new Error("Wrong recovery code.");
          clearLoginFailures(lockKey, loginIp);
          return { token, securityQuestion: null };
        }
        const answerOk = await verifyPassword(
          answer,
          settings["admin_security_answer"] ?? "",
        );
        if (!answerOk) {
          recordLoginFailure(lockKey, loginIp);
          throw new Error("Wrong answer to the security question.");
        }
      }
      const token = newToken("adm");
      if (!(await insertAdminSessionIfCurrent(db, token, snap))) {
        // Credentials changed while verifying. If a security
        // question has just been set, hand back that step instead
        // of a session; otherwise this login is simply stale.
        const fresh = await getSettings(db);
        const freshQuestion = adminSecurityQuestionFrom(fresh);
        if (!question && freshQuestion)
          return { token: null, securityQuestion: freshQuestion };
        throw new Error(
          question
            ? "Wrong answer to the security question."
            : "Wrong username or password.",
        );
      }
      clearLoginFailures(lockKey, loginIp);
      return { token, securityQuestion: null };
    },
  }),

  adminSetSecurityQuestion: defineAction({
    description:
      "Sets or changes the Admin login security question and answer (owner fix #45). The current admin password is re-asked; the answer is stored only as a scrypt hash. Returns a one-time recovery code, shown once — using it at sign-in turns the question off. Other admin sessions are signed out.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      currentPassword: z.string().min(1).max(200),
      question: z.string().trim().min(5).max(200),
      answer: z.string().min(1).max(200),
    }),
    response: z.object({ ok: z.literal(true), recoveryCode: z.string() }),
    async handler(ctx, args): Promise<{ ok: true; recoveryCode: string }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const { ok } = await verifyAdminCredentials(
        settings,
        settings["admin_username"] ?? "",
        args.currentPassword,
      );
      if (!ok) throw new Error("Current admin password is wrong.");
      const answer = normalizeSecurityAnswer(args.answer);
      if (answer.length < 4)
        throw new Error("The answer must be at least 4 characters.");
      const recoveryCode = `${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`;
      const answerHash = await hashPassword(answer);
      const recoveryHash = await hashPassword(
        normalizeRecoveryCode(recoveryCode),
      );
      // One batch (#44): question + answer + recovery + signing out
      // every OTHER admin session commit together. Before, each
      // saved separately — a crash could leave the new question
      // with the OLD answer/recovery (old code still valid), and a
      // concurrent change could interleave halves of two sets.
      await saveSettingsAtomic(
        db,
        [
          ["admin_security_question", args.question.trim()],
          ["admin_security_answer", answerHash],
          ["admin_security_recovery", recoveryHash],
        ],
        [
          db
            .delete(schema.sessions)
            .where(
              and(
                eq(schema.sessions.userId, -1),
                ne(schema.sessions.token, args.adminToken),
              ),
            ),
        ],
      );
      ctx.invalidateQueries();
      return { ok: true, recoveryCode };
    },
  }),

  adminRemoveSecurityQuestion: defineAction({
    description:
      "Turns the Admin login security question off (owner fix #45). The current admin password is re-asked. Other admin sessions are signed out.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      currentPassword: z.string().min(1).max(200),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const { ok } = await verifyAdminCredentials(
        settings,
        settings["admin_username"] ?? "",
        args.currentPassword,
      );
      if (!ok) throw new Error("Current admin password is wrong.");
      // Clear + other-session revoke in one batch (#44).
      await clearAdminSecurityQuestion(db, [
        db
          .delete(schema.sessions)
          .where(
            and(
              eq(schema.sessions.userId, -1),
              ne(schema.sessions.token, args.adminToken),
            ),
          ),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminGetOverview: defineAction({
    description:
      "Admin overview: site stats, current settings, and the postback parameter template for offerwall partners.",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({
      stats: z.object({
        users: z.number(),
        blockedUsers: z.number(),
        pendingWithdrawals: z.number(),
        pendingCents: z.number(),
        paidOutCents: z.number(),
        creditedCents: z.number(),
        unreadMessages: z.number(),
        contentItems: z.number(),
        bannedCountries: z.number(),
        unreadNotifications: z.number(),
        totalNotifications: z.number(),
        // Admin section badges (owner order 2026-12-02): live
        // pending/unread counts for the nav pills — pending proof
        // submissions; Live Chat messages from users/managers the
        // owner has not opened yet; "unknown_user" postbacks the
        // owner has not reviewed yet.
        pendingProofs: z.number(),
        unreadChatMessages: z.number(),
        unreviewedUnknownPostbacks: z.number(),
      }),
      settings: z.object({
        googleClientId: z.string(),
        adminUsername: z.string(),
        // Security question (fix #45): the question text only, and
        // only to a signed-in Admin — "" means the second step is
        // off. The answer hash never leaves the server.
        adminSecurityQuestion: z.string(),
        minWithdrawCents: z.number(),
        userSharePct: z.number(),
        // Click Ads (owner order 2026-12-12): gross value of one
        // completed click, in millicents (thousandths of a cent).
        // Default 200 = $0.002 gross; the user keeps 50% ($0.001).
        clickAdsGrossMillicents: z.number(),
        affiliateEarningPct: z.number(),
        affiliateSpendingPct: z.number(),
        theoremReachSecretSet: z.boolean(),
        pubscaleSecretSet: z.boolean(),
        pubscalePubKeySet: z.boolean(),
        gemiadSecretSet: z.boolean(),
        dailyContestTotalCents: z.number(),
        affiliateContestTotalCents: z.number(),
        // Contest unlock gate (owner order 2026-12-04): the lifetime
        // earnings that unlock the Daily + Affiliate contests.
        // Always above $0 — never 0, never disabled.
        contestUnlockCents: z.number(),
        facebookProofAmountCents: z.number(),
        trustpilotProofAmountCents: z.number(),
        // Welcome bonus popup (owner order 2026-12-02): the one-time
        // amount new users get for clicking Continue (default $0.50).
        welcomeBonusAmountCents: z.number(),
        welcomeBonusEnabled: z.boolean(),
        // "Sign ups in the past 24 hours" line on the sign-in card
        // (owner order 2026-12-02): Admin toggle, OFF by default.
        showSignupCount24h: z.boolean(),
        // New signups emergency switch (owner fix #41).
        signupsEnabled: z.boolean(),
        // Sign-in page games carousel (owner order 2026-12-02): the
        // owner's 7 picked games, as snapshots.
        manyWaysGames: z.array(manyWaysGameShape),
        // Top sign-in games (owner order 2026-12-13): the owner's
        // separate 3 picks for the top of the sign-in page.
        topSignInGames: z.array(manyWaysGameShape),
        // The English invite message for the one-time proof rewards
        // (Admin → Settings → Money): sent once per user in their
        // notification bell. {facebook_amount} / {trustpilot_amount}
        // in the text are replaced with the amounts above when sent.
        proofNotificationMessage: z.string(),
        checkinGoalCents: z.number(),
        checkinRewardsCents: z.array(z.number()),
        levelCentsPerLevel: z.number(),
        levelTitles: z.array(
          z.object({
            name: z.string(),
            level: z.number(),
            standardPct: z.number(),
            enhancedPct: z.number(),
            rewardCents: z.number(),
          }),
        ),
        socialLinks: z.record(z.string(), z.string()),
        // The full admin-managed social links list (every entry, even
        // one with no URL yet or switched off) — the Settings editor
        // reads and writes this; socialLinks above is the legacy
        // per-platform URL map, kept so older saves still read.
        socialLinksList: z.array(
          z.object({
            id: z.string(),
            label: z.string(),
            url: z.string(),
            imageUrl: z.string(),
            active: z.number(),
          }),
        ),
        // Site Controls (Admin → Site Controls): the dashboard layout
        // config — section visibility, names, custom menu links.
        siteControls: siteControlsShape,
        faceVerificationEnabled: z.boolean(),
      }),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      // Verified-only counts (owner order 2026-12-02): the Admin →
      // Users list hides unverified email signups (adminListUsers
      // filters emailVerified = 1), so the Overview total must count
      // the same base — an email signup that never entered its code
      // (emailVerified = 0, dashboard never opened) is NOT a user
      // yet and must not inflate the total. Google accounts are
      // created verified (default 1), so they are unaffected.
      // blockedUsers follows the same verified-only base: a blocked
      // unverified row must not count either. Rows are NOT deleted.
      // #37 scaling: aggregates in SQL — the Overview polls every
      // 30s, so it must never load whole tables into memory. Each
      // query returns ONE row of counts/sums, however many users.
      const num = (v: unknown) => Number(v ?? 0);
      const [userAgg] = await db
        .select({
          users: sql<number>`count(*)`,
          blockedUsers: sql<number>`coalesce(sum(case when ${schema.users.blocked} = 1 then 1 else 0 end), 0)`,
        })
        .from(schema.users)
        .where(eq(schema.users.emailVerified, 1));
      const [withdrawalAgg] = await db
        .select({
          pendingWithdrawals: sql<number>`coalesce(sum(case when ${schema.withdrawals.status} = 'pending' then 1 else 0 end), 0)`,
          pendingCents: sql<number>`coalesce(sum(case when ${schema.withdrawals.status} = 'pending' then ${schema.withdrawals.amountCents} else 0 end), 0)`,
          paidOutCents: sql<number>`coalesce(sum(case when ${schema.withdrawals.status} = 'approved' then ${schema.withdrawals.amountCents} else 0 end), 0)`,
        })
        .from(schema.withdrawals);
      const postbacksLastReviewedId = settingInt(
        settings,
        "admin_postbacks_last_reviewed_id",
      );
      const [postbackAgg] = await db
        .select({
          creditedCents: sql<number>`coalesce(sum(case when ${schema.postbacks.status} = 'credited' then ${schema.postbacks.creditedCents} else 0 end), 0)`,
          unreviewedUnknownPostbacks: sql<number>`coalesce(sum(case when ${schema.postbacks.status} in ('unknown_user','held') and ${schema.postbacks.id} > ${postbacksLastReviewedId} then 1 else 0 end), 0)`,
        })
        .from(schema.postbacks);
      const [messageAgg] = await db
        .select({ unreadMessages: sql<number>`count(*)` })
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.sender, "user"),
            eq(schema.messages.readByAdmin, 0),
          ),
        );
      const [contentAgg] = await db
        .select({ contentItems: sql<number>`count(*)` })
        .from(schema.contentItems);
      const [bannedAgg] = await db
        .select({ bannedCountries: sql<number>`count(*)` })
        .from(schema.bannedCountries);
      const [notifAgg] = await db
        .select({
          totalNotifications: sql<number>`count(*)`,
          unreadNotifications: sql<number>`coalesce(sum(case when ${schema.adminNotifications.read} = 0 then 1 else 0 end), 0)`,
        })
        .from(schema.adminNotifications);
      const [proofAgg] = await db
        .select({ pendingProofs: sql<number>`count(*)` })
        .from(schema.proofSubmissions)
        .where(eq(schema.proofSubmissions.status, "pending"));
      // Live Chat: only messages FROM users/managers count — the
      // owner's own replies never do. A message counts as unread
      // until the owner opens the Admin → Live Chat section, which
      // records the newest message id seen (see
      // adminMarkLiveChatRead).
      const chatLastReadId = settingInt(settings, "admin_livechat_last_read_id");
      const [chatAgg] = await db
        .select({ unreadChatMessages: sql<number>`count(*)` })
        .from(schema.chatMessages)
        .where(
          and(
            inArray(schema.chatMessages.role, ["user", "manager"]),
            gt(schema.chatMessages.id, chatLastReadId),
          ),
        );
      return {
        stats: {
          users: num(userAgg?.users),
          blockedUsers: num(userAgg?.blockedUsers),
          pendingWithdrawals: num(withdrawalAgg?.pendingWithdrawals),
          pendingCents: num(withdrawalAgg?.pendingCents),
          paidOutCents: num(withdrawalAgg?.paidOutCents),
          creditedCents: num(postbackAgg?.creditedCents),
          unreadMessages: num(messageAgg?.unreadMessages),
          contentItems: num(contentAgg?.contentItems),
          bannedCountries: num(bannedAgg?.bannedCountries),
          unreadNotifications: num(notifAgg?.unreadNotifications),
          totalNotifications: num(notifAgg?.totalNotifications),
          pendingProofs: num(proofAgg?.pendingProofs),
          unreadChatMessages: num(chatAgg?.unreadChatMessages),
          unreviewedUnknownPostbacks: num(postbackAgg?.unreviewedUnknownPostbacks),
        },
        settings: {
          googleClientId: settings["google_client_id"] ?? "",
          adminUsername: settings["admin_username"] ?? "",
          adminSecurityQuestion: adminSecurityQuestionFrom(settings),
          minWithdrawCents: settingInt(settings, "min_withdraw_cents"),
          userSharePct: settingInt(settings, "user_share_pct"),
          clickAdsGrossMillicents: clickAdsGrossMillicentsFrom(settings),
          affiliateEarningPct: settingInt(settings, "affiliate_earning_pct"),
          affiliateSpendingPct: settingInt(settings, "affiliate_spending_pct"),
          theoremReachSecretSet: (settings["theoremreach_secret"] ?? "") !== "",
          pubscaleSecretSet: (settings["pubscale_secret_key"] ?? "") !== "",
          pubscalePubKeySet: (settings["pubscale_pub_key"] ?? "") !== "",
          gemiadSecretSet: (settings["gemiad_secret_key"] ?? "") !== "",
          dailyContestTotalCents: dailyContestTotalFrom(settings),
          affiliateContestTotalCents: affiliateContestTotalFrom(settings),
          contestUnlockCents: contestUnlockAmountFrom(settings),
          facebookProofAmountCents: settingInt(settings, "facebook_proof_amount_cents"),
          trustpilotProofAmountCents: settingInt(settings, "trustpilot_proof_amount_cents"),
          welcomeBonusAmountCents: welcomeBonusAmountFrom(settings),
          welcomeBonusEnabled: welcomeBonusEnabledFrom(settings),
          showSignupCount24h: showSignupCount24hFrom(settings),
          signupsEnabled: signupsEnabledFrom(settings),
          manyWaysGames: manyWaysGamesFrom(settings),
          topSignInGames: topSignInGamesFrom(settings),
          proofNotificationMessage: effectiveProofInviteMessage(settings),
          checkinGoalCents: checkinGoalFrom(settings),
          checkinRewardsCents: checkinRewardsFrom(settings),
          levelCentsPerLevel: levelConfigFrom(settings).centsPerLevel,
          levelTitles: levelConfigFrom(settings).titles.map((t) => ({
            name: t.name,
            level: t.level,
            standardPct: t.standardPct,
            enhancedPct: t.enhancedPct,
            rewardCents: t.rewardCents,
          })),
          socialLinks: Object.fromEntries(
            SOCIAL_PLATFORMS.map((s) => [s.id, settings[s.key] ?? ""]),
          ),
          socialLinksList: parseSocialLinks(settings),
          siteControls: parseSiteControls(settings),
          faceVerificationEnabled: faceVerificationEnabledFrom(settings),
        },
      };
    },
  }),

  // Click Ads per-user totals (owner order 2026-12-12): how many
  // ad clicks each user completed and what they earned from Click
  // Ads. Earned is in millicents (thousandths of a cent — the
  // per-click user share is sub-cent); paidCents is the whole
  // cents already moved into the user's balance. Only users with
  // at least one completed click appear, most clicks first.
  adminListClickAds: defineAction({
    description:
      "Admin Click Ads totals: per user, clicks completed and Click Ads earnings (millicents), plus the whole cents already paid into their balance.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
    }),
    response: z.object({
      total: z.number(),
      totals: z.object({
        users: z.number(),
        clicksCompleted: z.number(),
        earnedMillicents: z.number(),
        paidCents: z.number(),
      }),
      rows: z.array(
        z.object({
          userId: z.number(),
          name: z.string(),
          email: z.string(),
          clicksCompleted: z.number(),
          earnedMillicents: z.number(),
          paidCents: z.number(),
        }),
      ),
      verifyCode: z.string(),
      adCode: z.string(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      // #37: join + SQL totals + server page — never an inArray of
      // every clicking user (SQLite variable limit) and never all
      // rows in one response.
      const [totAgg] = await db
        .select({
          users: sql<number>`count(distinct ${schema.clickAdClicks.userId})`,
          clicksCompleted: sql<number>`count(*)`,
          earnedMillicents: sql<number>`coalesce(sum(${schema.clickAdClicks.userMillicents}), 0)`,
        })
        .from(schema.clickAdClicks)
        .where(eq(schema.clickAdClicks.status, "credited"));
      const [paidAgg] = await db
        .select({
          paidCents: sql<number>`coalesce(sum(${schema.users.clickAdsPaidCents}), 0)`,
        })
        .from(schema.users)
        .where(
          sql`${schema.users.id} in (select distinct user_id from click_ad_clicks where status = 'credited')`,
        );
      const agg = await db
        .select({
          userId: schema.clickAdClicks.userId,
          name: schema.users.name,
          email: schema.users.email,
          paidCents: schema.users.clickAdsPaidCents,
          clicks: sql<number>`count(*)`,
          earned: sql<number>`coalesce(sum(${schema.clickAdClicks.userMillicents}), 0)`,
        })
        .from(schema.clickAdClicks)
        .leftJoin(schema.users, eq(schema.users.id, schema.clickAdClicks.userId))
        .where(eq(schema.clickAdClicks.status, "credited"))
        .groupBy(schema.clickAdClicks.userId)
        .orderBy(desc(sql`count(*)`), schema.clickAdClicks.userId)
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, Number(totAgg?.users ?? 0)));
      const rows = agg.map((a) => ({
        userId: a.userId,
        name: a.name ?? "Unknown user",
        email: a.email ?? "",
        clicksCompleted: Number(a.clicks ?? 0),
        earnedMillicents: Number(a.earned ?? 0),
        paidCents: a.paidCents ?? 0,
      }));
      return {
        total: Number(totAgg?.users ?? 0),
        totals: {
          users: Number(totAgg?.users ?? 0),
          clicksCompleted: Number(totAgg?.clicksCompleted ?? 0),
          earnedMillicents: Number(totAgg?.earnedMillicents ?? 0),
          paidCents: Number(paidAgg?.paidCents ?? 0),
        },
        rows,
        verifyCode: (await getSettings(db))["click_ads_verify_code"] ?? "",
        adCode: (await getSettings(db))["click_ads_ad_code"] ?? "",
      };
    },
  }),

  adminUpdateClickAdsCodes: defineAction({
    description: "Admin Click Ads codes: website-verify HTML and Smartlink URL or pop-under ad script tag, editable without GitHub (owner order 2026-12-14). Empty ad code = no ads.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      verifyCode: z.string().max(10000),
      adCode: z.string().max(10000),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await saveSetting(db, "click_ads_verify_code", args.verifyCode.trim());
      await saveSetting(db, "click_ads_ad_code", args.adCode.trim());
      return { ok: true };
    },
  }),

  // Admin picker for the sign-in page games carousel (owner order 2026-12-02,
  // clarified the same day): lists Games from EVERY country
  // (Android + iOS), not just the admin's own country. The list is
  // the persisted multi-country catalogue (see the sweep above); a new
  // game partner row in Admin joins the sweep automatically, so its
  // games appear here with no deploy and no code change. The owner
  // picks any 7; their snapshots (title, picture, price) are what the
  // sign-in page shows to everyone.
  adminListManyWaysGames: defineAction({
    description:
      "Admin picker data for the sign-in page games carousel: the full multi-country Games catalogue (Android + iOS, every country swept so far), the owner's current 7 picks, and how many of the 248 countries the catalogue covers yet.",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({
      games: z.array(manyWaysCatalogGameShape),
      picks: z.array(manyWaysGameShape),
      topPicks: z.array(manyWaysGameShape),
      countriesSwept: z.number(),
      countriesTotal: z.number(),
      catalogAt: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await requireAdmin(ctx, args.adminToken);
      const settings = await getSettings(db);
      let catalog = await ensurePermanentGames(db);
      if (catalog.length === 0) {
        catalog = await manyWaysSeedCatalog(db, settings);
      } else {
        void manyWaysRefreshSlice(db);
        manyWaysStartSweepTimer(db);
      }
      const seen = new Set<string>();
      for (const g of catalog) for (const c of g.countries) seen.add(c);
      return {
        games: catalog,
        picks: manyWaysGamesFrom(settings),
        topPicks: topSignInGamesFrom(settings),
        countriesSwept: seen.size,
        countriesTotal: Object.keys(COUNTRY_MAIN_CURRENCY).length,
        catalogAt: settings["many_ways_catalog_at"] ?? null,
      };
    },
  }),

  // Admin inventory (owner order 2026-12-02, item 7): per-country
  // surveys and games from the LIVE offerwall setup — counts, names
  // and prices from the real feeds only, never invented. Sources with
  // no enumerable per-country feed (TheoremReach surveys, wall-only
  // partners like PubScale) are listed with an
  // honest note instead of faked numbers. The sections follow Admin →
  // Content on their own: removing an offerwall removes its inventory;
  // adding one brings it back once its feed is set up as usual.
  adminListInventory: defineAction({
    description:
      "Admin inventory: per-country surveys (count, which surveys, total price for one user) and per-country games split by offerwall (each wall in its own view), from the live feeds only. Sources with no enumerable per-country feed are listed with an honest note instead of invented numbers.",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({
      surveys: z.object({
        // One box per survey partner (owner order 2026-12-03): each
        // partner's own per-country list lives inside its own box —
        // there is no shared "Per country" section any more. A
        // partner's byCountry entry carries its own surveys for that
        // country (catalogue sources); TheoremReach entries carry
        // counts + totals only, no individual rows (aggregates).
        sources: z.array(
          z.object({
            key: z.string(),
            name: z.string(),
            hasFeed: z.boolean(),
            note: z.string().nullable(),
            countries: z.array(z.string()),
            count: z.number(),
            totalCents: z.number(),
            byCountry: z.array(
              z.object({
                countryCode: z.string(),
                count: z.number(),
                totalCents: z.number(),
                items: z.array(manyWaysGameShape),
              }),
            ),
          }),
        ),
      }),
      games: z.object({
        partners: z.array(
          z.object({
            key: z.string(),
            name: z.string(),
            hasFeed: z.boolean(),
            note: z.string().nullable(),
            byCountry: z.array(
              z.object({
                countryCode: z.string(),
                count: z.number(),
                totalCents: z.number(),
                items: z.array(manyWaysGameShape),
              }),
            ),
          }),
        ),
      }),
      catalogAt: z.string().nullable(),
      countriesTotal: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await requireAdmin(ctx, args.adminToken);
      // Fresh survey catalogue on open (one call per enumerable row —
      // right now there are none, so this is instant); games and the
      // TheoremReach per-country inventory keep sweeping in the
      // background.
      await manyWaysRefreshSurveyCatalog(db);
      void manyWaysRefreshSlice(db);
      void manyWaysRefreshTheoremReachInventory(db);
      manyWaysStartSweepTimer(db);
      const fresh = await getSettings(db);
      const gameCatalog = manyWaysCatalogFrom(fresh).filter((g) => !g.key.startsWith("permanent:"));
      const surveyCatalog = parseManyWaysCatalog(fresh["surveys_catalog_json"]);
      // TheoremReach per-country aggregates (one row per country —
      // counts + user-share totals only, never individual surveys).
      // They only show while a live TheoremReach survey row exists
      // in Admin: removing the row hides its inventory on its own.
      const trInventory = parseTheoremReachInventory(
        fresh["theoremreach_inventory_json"],
      );
      const allCountries = Object.keys(COUNTRY_MAIN_CURRENCY).sort();
      const codesOf = (countries: string): string[] =>
        countries === "ALL"
          ? allCountries
          : countries
              .split(",")
              .map((c) => c.trim().toUpperCase())
              .filter((c) => c !== "");

      // ---- Surveys: one source per live survey row, each with its
      // OWN per-country list inside its own box (owner order
      // 2026-12-03 — no shared "Per country" section any more).
      // Catalogue sources contribute their items per country
      // (price = that country's own price, as in the games views);
      // TheoremReach contributes its aggregates (counts + totals
      // only — a country with 0 surveys still lists, with its name).
      const surveyRows = await db
        .select()
        .from(schema.contentItems)
        .where(
          and(
            eq(schema.contentItems.kind, "survey"),
            eq(schema.contentItems.active, 1),
          ),
        )
        .orderBy(schema.contentItems.sortOrder, desc(schema.contentItems.id));
      const surveySources = surveyRows.map((row) => {
        const kind = surveySourceKind(row);
        const name = row.provider || row.title;
        const rowKey = partnerKeyOf(row.provider, row.title);
        const isTR =
          rowKey.includes("theoremreach") || rowKey.includes("theorem reach");
        const trAgg = isTR ? trInventory : [];
        const items = surveyCatalog.filter((g) => g.provider === name);
        const perCountry = new Map<
          string,
          { count: number; totalCents: number; items: ManyWaysGame[] }
        >();
        for (const g of items)
          for (const cc of Object.keys(g.prices)) {
            const price = g.prices[cc] ?? 0;
            const e = perCountry.get(cc) ?? { count: 0, totalCents: 0, items: [] };
            e.count += 1;
            e.totalCents += price;
            // Slim item: the Admin UI only reads key/title/imageUrl/
            // payoutCents — spreading the whole catalogue entry
            // carried the full 248-country `prices` map + `countries`
            // list on EVERY item, which made this response MBs.
            // manyWaysGameShape has no prices/countries fields, and
            // the stored catalogue is untouched by this.
            e.items.push({
              key: g.key,
              offerId: g.offerId,
              provider: g.provider,
              title: g.title,
              imageUrl: g.imageUrl,
              payoutCents: price,
              priceCountry: cc,
            });
            perCountry.set(cc, e);
          }
        for (const a of trAgg) {
          const e = perCountry.get(a.countryCode) ?? {
            count: 0,
            totalCents: 0,
            items: [],
          };
          e.count += a.count;
          e.totalCents += a.totalCents;
          perCountry.set(a.countryCode, e);
        }
        const byCountry = [...perCountry.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([countryCode, e]) => ({ countryCode, ...e }));
        // Header roll-up counts DISTINCT surveys (a catalogue survey
        // stamped onto several countries counts once here, even
        // though it appears in each of those countries' lists below);
        // TheoremReach aggregates have no distinct rows, so their
        // per-country counts add up as-is.
        const distinctCount =
          items.length + trAgg.reduce((sum, a) => sum + a.count, 0);
        const distinctTotal =
          items.reduce((sum, g) => sum + g.payoutCents, 0) +
          trAgg.reduce((sum, a) => sum + a.totalCents, 0);
        // hasFeed is true when the source feeds the inventory at
        // all — individual rows (catalogue) or aggregates
        // (TheoremReach). While TheoremReach aggregates are still
        // being collected, the box says so instead of showing the
        // old wall-link note.
        const hasFeed = kind.enumerable || trAgg.length > 0;
        const note = hasFeed
          ? null
          : kind.aggregate
            ? "TheoremReach per-country inventory is still being collected in the background — check back soon."
            : kind.reason;
        return {
          key: rowKey,
          name,
          hasFeed,
          note,
          countries: byCountry.map((c) => c.countryCode),
          count: distinctCount,
          totalCents: distinctTotal,
          byCountry,
        };
      });

      // ---- Games: one view per live game partner ----
      const gameRows = await db
        .select()
        .from(schema.contentItems)
        .where(
          and(
            eq(schema.contentItems.kind, "game"),
            eq(schema.contentItems.active, 1),
          ),
        )
        .orderBy(schema.contentItems.sortOrder, desc(schema.contentItems.id));
      const offerwallRows = await db
        .select()
        .from(schema.contentItems)
        .where(
          and(
            eq(schema.contentItems.kind, "offerwall"),
            eq(schema.contentItems.active, 1),
          ),
        );
      const feedProviders = [
        ...new Set(
          gameRows
            .filter(
              (r) =>
                r.feedUrl ||
                hasDedicatedGameAdapter(partnerKeyOf(r.provider, r.title)),
            )
            .map((r) => r.provider || r.title),
        ),
      ];
      const manualByProvider = new Map<
        string,
        { title: string; imageUrl: string | null; payoutCents: number; countries: string[] }[]
      >();
      for (const row of gameRows.filter(
        (r) =>
          !r.feedUrl &&
          !hasDedicatedGameAdapter(partnerKeyOf(r.provider, r.title)),
      )) {
        const name = row.provider || row.title;
        const list = manualByProvider.get(name) ?? [];
        list.push({
          title: row.title,
          imageUrl: row.imageUrl ?? null,
          payoutCents: row.rewardCents ?? 0,
          countries: codesOf(row.countries),
        });
        manualByProvider.set(name, list);
      }
      const gamePartners: {
        key: string;
        name: string;
        hasFeed: boolean;
        note: string | null;
        byCountry: {
          countryCode: string;
          count: number;
          totalCents: number;
          items: ManyWaysGame[];
        }[];
      }[] = [];
      const partnerNames = [...new Set([...feedProviders, ...manualByProvider.keys()])];
      for (const provider of partnerNames) {
        const entries = gameCatalog.filter((g) => g.provider === provider);
        const manual = manualByProvider.get(provider) ?? [];
        const perCountry = new Map<
          string,
          { totalCents: number; items: ManyWaysGame[] }
        >();
        for (const g of entries)
          for (const cc of Object.keys(g.prices)) {
            const price = g.prices[cc] ?? 0;
            const e = perCountry.get(cc) ?? { totalCents: 0, items: [] };
            e.totalCents += price;
            // Slim item — see the surveys loop above: only the
            // manyWaysGameShape fields go over the wire, never the
            // full 248-country `prices` map + `countries` list.
            e.items.push({
              key: g.key,
              offerId: g.offerId,
              provider: g.provider,
              title: g.title,
              imageUrl: g.imageUrl,
              payoutCents: price,
              priceCountry: cc,
            });
            perCountry.set(cc, e);
          }
        for (const m of manual)
          for (const cc of m.countries) {
            const e = perCountry.get(cc) ?? { totalCents: 0, items: [] };
            e.totalCents += m.payoutCents;
            e.items.push({
              key: `manual:${provider}:${m.title}`,
              offerId: null,
              provider,
              title: m.title,
              imageUrl: m.imageUrl,
              payoutCents: m.payoutCents,
              priceCountry: cc,
            });
            perCountry.set(cc, e);
          }
        gamePartners.push({
          key: `feed:${provider}`,
          name: provider,
          hasFeed: feedProviders.includes(provider),
          note: feedProviders.includes(provider)
            ? null
            : "No per-country game feed available — this partner's games were added by hand in Admin; their prices are the ones saved on each game.",
          byCountry: [...perCountry.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([countryCode, e]) => ({
              countryCode,
              count: e.items.length,
              totalCents: e.totalCents,
              items: e.items,
            })),
        });
      }
      // Wall-only partners (e.g. PubScale): an offerwall row whose
      // games live inside its wall link — no feed, no list, just the
      // honest note. Removing the row removes this view on its own.
      for (const row of offerwallRows) {
        const name = row.provider || row.title;
        if (partnerNames.includes(name)) continue;
        gamePartners.push({
          key: `wall:${name}`,
          name,
          hasFeed: false,
          note: "No per-country game feed available — this partner's games live inside its wall link; TapOne cannot list them per country.",
          byCountry: [],
        });
      }
      return {
        surveys: {
          sources: surveySources,
        },
        games: { partners: gamePartners },
        catalogAt:
          fresh["many_ways_catalog_at"] ?? fresh["surveys_catalog_at"] ?? null,
        countriesTotal: allCountries.length,
      };
    },
  }),

  adminListUsers: defineAction({
    description:
      "Admin user list with full details: unique user ID, email, IP, country, login method, balances, referral and block state.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      users: z.array(
        userShape.extend({
          // Admin-only fields: the user's IP, ISP and country code
          // are visible ONLY in this admin response. (Country name +
          // flag are in the base shape too — they show on the user's
          // own Profile; the re-declaration here keeps the admin
          // response identical.)
          ip: z.string().nullable(),
          isp: z.string().nullable(),
          // VPN flag (owner order 2026-12-11): admin-only, like IP/ISP
          // — never sent to the user's own client.
          vpnSuspected: z.boolean(),
          countryCode: z.string().nullable(),
          countryName: z.string().nullable(),
          flagEmoji: z.string().nullable(),
          referredByCode: z.string().nullable(),
          lastSeenAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      // Unverified email signups are HIDDEN here, old and new alike
      // (owner order 2026-12-02 ~02:37 PST): an email signup inserts
      // the user row immediately with emailVerified = 0, and the
      // account only becomes real once the code is entered. Until
      // then it must NOT show in Admin → Users. The rows are NOT
      // deleted — they stay in the DB, re-signup with the same email
      // still just sends a fresh code, and the account appears here
      // the moment verifyEmailCode flips emailVerified to 1. Google
      // accounts are created verified (default 1), so they are
      // unaffected.
      const pattern = adminSearchPattern(args.search);
      const phrase = adminFtsPhrase(args.search);
      const where = pattern
        ? and(
            // The unary + keeps the planner from scanning the
            // verified index and probing the FTS list per row; with
            // it, the FTS candidates drive PK lookups (#22).
            phrase
              ? sql`+${schema.users.emailVerified} = 1`
              : eq(schema.users.emailVerified, 1),
            phrase
              ? sql`${schema.users.id} IN (SELECT rowid FROM users_fts WHERE users_fts MATCH ${phrase})`
              : undefined,
            or(
              likeEscaped(schema.users.name, pattern),
              likeEscaped(schema.users.email, pattern),
              likeEscaped(schema.users.userCode, pattern),
              likeEscaped(schema.users.offerToken, pattern),
              likeEscaped(schema.users.countryName, pattern),
              likeEscaped(schema.users.countryCode, pattern),
            ),
          )
        : eq(schema.users.emailVerified, 1);
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.users)
        .where(where);
      const rows = await db
        .select()
        .from(schema.users)
        .where(where)
        .orderBy(desc(schema.users.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, Number(totalRows?.n ?? 0)));
      // Referrer codes for just this page (#37: never whole table).
      const referrerIds = [
        ...new Set(rows.map((u) => u.referredById).filter((id): id is number => id != null)),
      ];
      const referrers = referrerIds.length
        ? await db
            .select({ id: schema.users.id, userCode: schema.users.userCode })
            .from(schema.users)
            .where(inArray(schema.users.id, referrerIds))
        : [];
      const allById = new Map(referrers.map((u) => [u.id, u]));
      const settings = await getSettings(db);
      const titles = levelConfigFrom(settings).titles;
      return {
        total: Number(totalRows?.n ?? 0),
        users: rows.map((u) => ({
          ...publicUser(
            u,
            titles,
            welcomeBonusAmountFrom(settings),
            welcomeBonusEnabledFrom(settings),
            faceVerificationEnabledFrom(settings),
          ),
          ip: u.ip ?? null,
          isp: u.isp ?? null,
          vpnSuspected: u.vpnSuspected === 1,
          countryCode: u.countryCode ?? null,
          countryName: u.countryName ?? null,
          flagEmoji: u.flagEmoji ?? null,
          referredByCode:
            u.referredById != null
              ? (allById.get(u.referredById)?.userCode ?? null)
              : null,
          lastSeenAt: u.lastSeenAt.toISOString(),
        })),
      };
    },
  }),

  // VPN FLAG RECHECK (owner orders 2026-12-11 + 2026-12-13):
  // vpnChecked=2 means checked with the NEW detection. Old users
  // (0 = never checked, 1 = checked with the old keyword-only
  // detection) are rechecked once on their stored sign-up IP, so a
  // premium VPN the old check missed now flags in Admin. Small
  // batch per call so one click never stalls on slow lookups
  // (5 at a time; the 5-minute geo cache is reused). Idempotent:
  // skips users already at 2 and users with no stored IP. Run it
  // again until `remaining` is 0.
  adminBackfillVpnFlags: defineAction({
    description:
      "Admin-only VPN recheck: rechecks the stored sign-up IP of every user not yet checked with the new VPN detection (vpnChecked < 2) and stores whether it looks like a VPN. Small batch per call; idempotent.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(100).default(25),
    }),
    response: z.object({
      checked: z.number(),
      flagged: z.number(),
      remaining: z.number(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pending = and(
        lt(schema.users.vpnChecked, 2),
        isNotNull(schema.users.ip),
      );
      const rows = await db
        .select()
        .from(schema.users)
        .where(pending)
        .orderBy(asc(schema.users.id))
        .limit(args.limit);
      let flagged = 0;
      for (let i = 0; i < rows.length; i += 5) {
        const chunk = rows.slice(i, i + 5);
        const results = await Promise.all(
          chunk.map(async (u) => ({ id: u.id, geo: await lookupGeo(u.ip) })),
        );
        for (const { id, geo } of results) {
          await db
            .update(schema.users)
            .set({
              vpnSuspected: geo.vpnSuspected ? 1 : 0,
              vpnChecked: 2,
            })
            .where(eq(schema.users.id, id));
          if (geo.vpnSuspected) flagged += 1;
        }
      }
      const remainingRows = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.users)
        .where(pending);
      return {
        checked: rows.length,
        flagged,
        remaining: Number(remainingRows[0]?.n ?? 0),
      };
    },
  }),

  adminSetUserBlocked: defineAction({
    description: "Blocks or unblocks a user account; blocked users cannot sign in or use the site.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      blocked: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      // One batch (#43): block + session revoke commit together,
      // and sign-in's guarded insert refuses any login that
      // verified before the block but lands after it.
      const statements: unknown[] = [
        db
          .update(schema.users)
          .set({ blocked: args.blocked ? 1 : 0 })
          .where(eq(schema.users.id, args.userId)),
      ];
      if (args.blocked)
        statements.push(
          db
            .delete(schema.sessions)
            .where(eq(schema.sessions.userId, args.userId)),
        );
      const [first, ...rest] = statements;
      await db.batch([first, ...rest] as never);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminSetUserCountry: defineAction({
    description:
      "Corrects a user's locked account country (set at sign-up from the login IP and never changed by later sign-ins). The user's withdraw methods and country-matched content follow the new country at once. For accounts whose sign-up connection resolved to the wrong country.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      countryCode: z.string().trim().regex(/^[A-Za-z]{2}$/),
      countryName: z.string().trim().min(1).max(80),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const code = args.countryCode.toUpperCase();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      if (!rows[0]) throw new Error("User not found.");
      await db
        .update(schema.users)
        .set({
          countryCode: code,
          countryName: args.countryName,
          flagEmoji: flagFromCountryCode(code),
        })
        .where(eq(schema.users.id, args.userId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ADMIN RESET USER LOGIN (owner fix #48, 2026-12-16): a user who
  // lost their Google account / email contacts the owner, and the
  // owner sets up the SAME account with a new email + password to
  // hand back to them — balance, history, invites, level, country
  // lock, everything stays on the same user row. The account becomes
  // an email-login account (loginMethod "email", verified — the owner
  // himself set the address up, no code step), the password is stored
  // only as a scrypt hash, every live session for the user is revoked
  // (whoever was signed in on the old login is signed out at once),
  // and any pending email codes for the old/new address are deleted.
  // The new email must not belong to another account. Recorded in the
  // Admin Audit Log automatically (fix #40) — the password argument
  // is redacted there by name, only the user + new email show.
  adminResetUserLogin: defineAction({
    description:
      "Admin-only: resets one user's login — sets a new email + password on the SAME account (for a user who lost their Google/email access and contacted the owner). Balance, history and everything else stay untouched; the account becomes an email-login account, every live session is revoked, and pending email codes for the old/new address are deleted. The new email must not belong to another account.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      newEmail: z.string().trim().min(3).max(254),
      // No zod minimum here on purpose — the handler throws the clear
      // 8-character error, same as the sign-up/reset flows.
      newPassword: z.string().max(128),
    }),
    response: z.object({
      ok: z.literal(true),
      userId: z.number(),
      previousEmail: z.string(),
      email: z.string(),
      sessionsRevoked: z.number(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const email = normalizeEmail(args.newEmail);
      if (!email) throw new Error("Enter a valid email address.");
      if (args.newPassword.length < 8)
        throw new Error("New password must be at least 8 characters.");
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = rows[0];
      if (!user) throw new Error("User not found.");
      if (user.emailVerified === 0)
        throw new Error(
          "This account was never verified, so there is no login to reset.",
        );
      if (email !== user.email) {
        const clash = await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.email, email))
          .limit(1);
        if (clash[0])
          throw new Error("That email already belongs to another account.");
      }
      const liveSessions = await db
        .select({ token: schema.sessions.token })
        .from(schema.sessions)
        .where(eq(schema.sessions.userId, user.id));
      const passwordHash = await hashPassword(args.newPassword);
      try {
        await db.batch([
          db
            .update(schema.users)
            .set({
              email,
              passwordHash,
              loginMethod: "email",
              emailVerified: 1,
            })
            .where(eq(schema.users.id, user.id)),
          // Sessions revoke: the old login (lost Google/email, or
          // whoever holds it) is signed out everywhere at once.
          db
            .delete(schema.sessions)
            .where(eq(schema.sessions.userId, user.id)),
          // Pending signup/reset codes for either address die too, so
          // an old code can never be used after the reset.
          db
            .delete(schema.emailVerifications)
            .where(
              inArray(schema.emailVerifications.email, [user.email, email]),
            ),
        ]);
      } catch (e) {
        // Lost a race for the new email — the unique index refused.
        if (String(e).toLowerCase().includes("unique"))
          throw new Error("That email already belongs to another account.");
        throw e;
      }
      // A lockout earned on either address must not block the fresh
      // login the owner is about to hand over (fix #13: locks are
      // per email+IP, so clear every IP's pair for both addresses).
      clearLoginFailuresForIdentity(`email:${user.email}`);
      clearLoginFailuresForIdentity(`email:${email}`);
      ctx.invalidateQueries();
      return {
        ok: true as const,
        userId: user.id,
        previousEmail: user.email,
        email,
        sessionsRevoked: liveSessions.length,
      };
    },
  }),

  // ADMIN ADJUST — BALANCE + SECTION CHOICE (owner order 2026-11-29).
  // The balance guards are unchanged from before this patch: $0 is
  // rejected, and a debit can never take the balance below $0.00.
  // NEW: `countsIn` — when the admin ADDS balance he picks WHERE it
  // counts: "checkin" (Weekly Check-in), "daily" (Daily Contest),
  // "affiliate" (Affiliate earnings), or "none" (balance only, the
  // old behaviour). The added amount then counts in exactly that ONE
  // section and in NO other — each section reads only its own kind
  // of admin_adjustments row (see the ADMIN ADJUST block above, and
  // server/src/schema.ts):
  //   - "checkin": a "checkin_cents" row. The check-in replay reads
  //     it as an earning at this moment inside the user's currently
  //     OPEN 24h window — so the add can complete the day, and the
  //     day's bonus is then paid at once by syncWeeklyCheckin below.
  //     Refused while the user waits for the next window (that day is
  //     already complete and paid — the add would silently do
  //     nothing, so it errors instead). The replay keys on the row's
  //     created_at; period_key is the UTC day, audit only.
  //   - "daily": a "daily_cents" row for TODAY's UTC day. It counts
  //     in today's Daily Contest standings (and therefore in the
  //     automatic settlement) and nowhere else.
  //   - "affiliate": an "affiliate_cents" row. It counts in the
  //     user's total affiliate earnings (dashboard + Invite Friends)
  //     and nowhere else — it is NOT an affiliate_earning transaction,
  //     so it never counts toward the check-in goal or any contest.
  //   - "none": on an ADD, no adjustments row at all. The balance
  //     credit itself still counts in today's Daily Contest (owner
  //     order 2026-11-29 — every positive admin_adjust counts
  //     there). On a DEBIT, the cascade below writes negative rows
  //     for today's Daily Contest and the open check-in window
  //     instead (a Balance-only debit is the one case that touches
  //     more than one section).
  // On a DEBIT with a section chosen, that section ALONE is reduced
  // (owner order 2026-11-29, correcting the earlier idea of reducing
  // both — his example: removing from Daily Check-in comes out of
  // check-in only, NEVER out of the user's own balance): the
  // reduction is capped at what the section currently holds, so the
  // section never goes below $0.00, and the main balance is NOT
  // touched at all — no balance update and no admin_adjust
  // transaction in the user's History (the balance did not move —
  // exactly like the panel Reduce buttons). A section already at $0
  // errors clearly ("nothing to reduce") instead of silently doing
  // nothing.
  // On a BALANCE-ONLY DEBIT (countsIn "none") the removal CASCADES
  // (owner order 2026-11-29 — "agar main balance remove karun kisi
  // ka itna, agar usne usmein participate kiya ho itne balance
  // mein, to udhar se bhi wo remove ho jaye"): today's Daily Contest
  // total and the current OPEN check-in window's progress each fall
  // by the debit too, capped at what that section holds. A completed
  // check-in day is skipped entirely (bonus paid, never clawed
  // back); Affiliate is never touched. A debit with "Balance only"
  // reduces the main balance only (never below $0.00) PLUS this
  // cascade. Positive adds still move totalEarnedCents / levels
  // exactly as before (unchanged behaviour).
  adminAdjustBalance: defineAction({
    description: "Manually credits or debits a user's dollar balance with a note (recorded in the admin audit trail — Recent adjustments in Admin → Users — and never shown in the user's History). $0 is rejected and a debit can never take the balance below $0.00. Lifetime earnings follow every balance move in both directions (add raises it, balance debit lowers it, never below $0.00; the level never falls). On an ADD, countsIn picks where the amount also counts — Weekly Check-in (checkin), Daily Contest today (daily), Affiliate earnings (affiliate) — or balance only (none). Every add also counts toward today's Daily Contest standings, whatever countsIn is; a 'daily' add counts exactly once, through its daily adjustment rather than the balance row. On a DEBIT with a section chosen, that section ALONE is reduced (capped at what it holds, never below $0.00) and the balance is NOT touched. A 'Balance only' DEBIT also reduces today's Daily Contest total and the current open check-in progress by the same amount (each capped at what it holds; a completed check-in day is never touched; affiliate is never affected).",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      amountCents: z.number().int().min(-100_000_000).max(100_000_000),
      note: z.string().trim().max(200).default("Admin adjustment"),
      countsIn: z.enum(["none", "checkin", "daily", "affiliate"]).default("none"),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      if (args.amountCents === 0)
        throw new Error("Amount must not be $0.00.");
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = rows[0];
      if (!user) throw new Error("User not found.");
      // A debit with a section chosen touches that section ONLY —
      // the main balance is not moved at all (owner order
      // 2026-11-29: removing from a section comes out of that
      // section, never out of the user's own balance). Every other
      // case moves the balance by the full amount. The below-$0
      // guard therefore only bites when the balance actually moves.
      const balanceDelta =
        args.amountCents < 0 && args.countsIn !== "none"
          ? 0
          : args.amountCents;
      const newBalance = user.balanceCents + balanceDelta;
      if (newBalance < 0)
        throw new Error("That would take the balance below $0.00.");
      // Section choice: on an ADD the amount counts in the chosen
      // section (check-in only while a window is open — a completed
      // day is paid and can never be re-opened, so an add then would
      // silently do nothing and errors instead). On a DEBIT the
      // section ALONE is reduced by the same amount (owner order
      // 2026-11-29 — a debit with a section used to be rejected
      // outright): the reduction is capped at what the section
      // currently holds, so the section never goes below $0.00, and
      // the balance is NOT touched — no balance update, no
      // admin_adjust transaction. A section already at $0 errors
      // clearly instead of silently doing nothing.
      // One durable row per section touched. A normal add or a
      // section-only debit touches exactly one section; a
      // Balance-only debit can touch TWO (today's Daily Contest +
      // the open check-in window — the cascade, owner order
      // 2026-11-29). A section already at $0 simply gets no row.
      const adjustmentRows: Array<{
        kind: AdminAdjustmentKind;
        periodKey: string;
        deltaCents: number;
      }> = [];
      const pushRow = (
        kind: AdminAdjustmentKind,
        periodKey: string,
        deltaCents: number,
      ) => {
        adjustmentRows.push({ kind, periodKey, deltaCents });
      };
      let sectionSuffix = "";
      if (args.countsIn !== "none") {
        const now = new Date();
        if (args.amountCents > 0) {
          if (args.countsIn === "checkin") {
            const settings = await getSettings(db);
            const state = await loadRollingCheckinState(
              db,
              user.id,
              checkinGoalFrom(settings),
              now,
              user.createdAt.getTime(),
            );
            if (state.waiting)
              throw new Error(
                `This user's check-in day is already complete — the bonus is paid. The next 24-hour window opens ${state.windowOpenAt ? state.windowOpenAt.toISOString() : "soon"}; add then.`,
              );
            pushRow("checkin_cents", utcDayKeyOf(now), args.amountCents);
            sectionSuffix = " — counts toward Weekly Check-in";
          } else if (args.countsIn === "daily") {
            pushRow("daily_cents", utcDayKeyOf(now), args.amountCents);
            sectionSuffix = " — counts toward Daily Contest";
          } else {
            pushRow("affiliate_cents", utcWeekKeyOf(now), args.amountCents);
            sectionSuffix = " — counts toward Affiliate earnings";
          }
        } else {
          // DEBIT: reduce ONLY the chosen section, capped at what it
          // holds now — the balance is NOT touched (owner order
          // 2026-11-29). While the check-in day is complete (waiting)
          // its progress reads $0.00 — nothing to reduce. A section
          // already at $0 errors clearly, so the owner never taps a
          // button that silently does nothing. No admin_adjust
          // transaction is written: the balance did not move, so
          // there is nothing to show in the user's History — exactly
          // like the panel Reduce buttons.
          const debitCents = -args.amountCents;
          if (args.countsIn === "checkin") {
            const settings = await getSettings(db);
            const state = await loadRollingCheckinState(
              db,
              user.id,
              checkinGoalFrom(settings),
              now,
              user.createdAt.getTime(),
            );
            const reduction = state.waiting
              ? 0
              : Math.min(debitCents, state.windowEarnedCents);
            if (reduction <= 0)
              throw new Error(
                state.waiting
                  ? "This user's check-in day is already complete — the bonus is paid and can never be taken back."
                  : "Check-in progress is already $0.00 — nothing to reduce.",
              );
            pushRow("checkin_cents", utcDayKeyOf(now), -reduction);
          } else if (args.countsIn === "daily") {
            const before = await dailyContestEarnedFor(
              db,
              user.id,
              utcDayKeyOf(now),
            );
            const reduction = Math.min(debitCents, before.totalCents);
            if (reduction <= 0)
              throw new Error(
                "Today's Daily Contest earnings are already $0.00 — nothing to reduce.",
              );
            pushRow("daily_cents", utcDayKeyOf(now), -reduction);
          } else {
            const total = await affiliateEarnedTotalCents(db, user.id);
            const reduction = Math.min(debitCents, total);
            if (reduction <= 0)
              throw new Error(
                "Affiliate earnings are already $0.00 — nothing to reduce.",
              );
            pushRow("affiliate_cents", utcWeekKeyOf(now), -reduction);
          }
        }
      } else if (args.amountCents < 0) {
        // BALANCE-ONLY DEBIT — CASCADE (owner order 2026-11-29):
        // removing balance from a user who PARTICIPATED in Daily
        // Contest or Weekly Check-in with that balance must ALSO
        // come out of those sections — today's Daily Contest total
        // and the current OPEN check-in window's progress each fall
        // by the debit, capped at what that section currently holds
        // (never below $0.00). A completed check-in day is SKIPPED
        // entirely — its bonus is paid and can never be clawed back.
        // Affiliate is NOT touched ("affiliate ka to alag scene
        // hai"). The cascade writes negative daily_cents /
        // checkin_cents rows — the ONLY record of each reduction:
        // the negative admin_adjust transaction below is excluded
        // from the Daily Contest totals (they sum only positive
        // admin_adjust rows) and is never read by the check-in
        // replay, so each section is reduced exactly once. If a
        // section is already $0, no row is written for it and the
        // balance debit still goes through.
        const now = new Date();
        const debitCents = -args.amountCents;
        const dailyBefore = await dailyContestEarnedFor(
          db,
          user.id,
          utcDayKeyOf(now),
        );
        const dailyReduction = Math.min(debitCents, dailyBefore.totalCents);
        if (dailyReduction > 0)
          pushRow("daily_cents", utcDayKeyOf(now), -dailyReduction);
        const settings = await getSettings(db);
        const state = await loadRollingCheckinState(
          db,
          user.id,
          checkinGoalFrom(settings),
          now,
          user.createdAt.getTime(),
        );
        const checkinReduction = state.waiting
          ? 0
          : Math.min(debitCents, state.windowEarnedCents);
        if (checkinReduction > 0)
          pushRow("checkin_cents", utcDayKeyOf(now), -checkinReduction);
      }
      const txnNote = `${args.note || "Admin adjustment"}${sectionSuffix}`;
      // The balance moves only for adds (any section) and for a
      // "Balance only" debit. A debit with a section chosen writes
      // ONLY the section's adjustment row — no balance update, no
      // History transaction (the balance did not move).
      // Fresh audit #35: lifetime follows the balance move in BOTH
      // directions. Before, an add raised totalEarnedCents but a
      // later debit left it untouched, so add→debit cycles inflated
      // lifetime (level + Top Earners) with no real earning behind
      // it. Now a balance debit reduces lifetime by the same amount
      // (clamped at $0); the level itself never falls (checkLevelUps
      // still runs only on adds) and paid titles are never clawed
      // back. The debit update is also GUARDED on the live balance
      // (balance_cents >= debit) instead of trusting the pre-read
      // above: two concurrent debits can no longer both pass the
      // stale check and clamp at $0 while recording the full amount
      // twice — the loser updates 0 rows, every chained insert is
      // suppressed by changes()=1, and the action errors below.
      const statements: BatchItem<"sqlite">[] = [];
      const nowMs = Date.now();
      if (balanceDelta !== 0) {
        statements.push(
          db
            .update(schema.users)
            .set({
              balanceCents: sql`max(0, ${schema.users.balanceCents} + ${balanceDelta})`,
              totalEarnedCents: sql`max(0, ${schema.users.totalEarnedCents} + ${balanceDelta})`,
            })
            .where(
              balanceDelta < 0
                ? and(
                    eq(schema.users.id, user.id),
                    sql`${schema.users.balanceCents} >= ${-balanceDelta}`,
                  )
                : eq(schema.users.id, user.id),
            )
            .returning({ id: schema.users.id }),
          db.insert(schema.transactions).select(
            db
              .select({
                id: sql<number>`NULL`.as("id"),
                userId: sql<number>`${user.id}`.as("user_id"),
                kind: sql<"admin_adjust">`'admin_adjust'`.as("kind"),
                amountCents: sql<number>`${args.amountCents}`.as("amount_cents"),
                note: sql<string>`${txnNote}`.as("note"),
                refId: sql<number | null>`NULL`.as("ref_id"),
                createdAt: sql<Date>`${nowMs}`.as("created_at"),
              })
              .from(schema.users)
              .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
          ),
          // AUDIT (owner order 2026-11-30): every balance move
          // also leaves one durable admin_adjustments row (kind
          // "balance_cents") so the admin can still see it in
          // Users → "Check-in & contests" → Recent adjustments.
          // A balance-only add used to have NO admin-side row at
          // all — its only record was the History transaction,
          // which the user no longer sees (see getHistory).
          // Section-only debits move no balance, so they get no
          // balance row (their section row is the audit). No
          // replay or standings function reads this kind.
          db.insert(schema.adminAdjustments).select(
            db
              .select({
                id: sql<number>`NULL`.as("id"),
                userId: sql<number>`${user.id}`.as("user_id"),
                kind: sql<"balance_cents">`'balance_cents'`.as("kind"),
                periodKey: sql<string>`${utcDayKeyOf(new Date())}`.as("period_key"),
                deltaCents: sql<number>`${balanceDelta}`.as("delta_cents"),
                deltaCount: sql<number>`0`.as("delta_count"),
                note: sql<string>`${args.note || "Admin adjustment"}`.as("note"),
                createdAt: sql<Date>`${nowMs}`.as("created_at"),
              })
              .from(schema.users)
              .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
          ),
        );
      }
      if (adjustmentRows.length > 0) {
        for (const row of adjustmentRows) {
          // When the balance also moves, the section/cascade rows are
          // chained on the guarded balance update (changes()=1): if a
          // concurrent debit won and this debit is refused, no section
          // row is written either. Section-only debits (balanceDelta
          // 0) write their row unconditionally, as before.
          statements.push(
            balanceDelta !== 0
              ? db.insert(schema.adminAdjustments).select(
                  db
                    .select({
                      id: sql<number>`NULL`.as("id"),
                      userId: sql<number>`${user.id}`.as("user_id"),
                      kind: sql<AdminAdjustmentKind>`${row.kind}`.as("kind"),
                      periodKey: sql<string>`${row.periodKey}`.as("period_key"),
                      deltaCents: sql<number>`${row.deltaCents}`.as("delta_cents"),
                      deltaCount: sql<number>`0`.as("delta_count"),
                      note: sql<string>`${args.note || "Admin adjustment"}`.as("note"),
                      createdAt: sql<Date>`${nowMs}`.as("created_at"),
                    })
                    .from(schema.users)
                    .where(
                      and(eq(schema.users.id, user.id), sql`changes() = 1`),
                    ),
                )
              : db.insert(schema.adminAdjustments).values({
                  userId: user.id,
                  kind: row.kind,
                  periodKey: row.periodKey,
                  deltaCents: row.deltaCents,
                  note: args.note || "Admin adjustment",
                }),
          );
        }
      }
      const [first, ...rest] = statements;
      const results = first ? await db.batch([first, ...rest]) : [];
      if (
        balanceDelta < 0 &&
        !(results[0] as { id: number }[] | undefined)?.[0]
      )
        throw new Error("That would take the balance below $0.00.");
      if (args.amountCents > 0) await checkLevelUps(db, user.id);
      // A check-in add may have completed the day — pay its bonus now.
      if (args.countsIn === "checkin")
        await syncWeeklyCheckin(db, user.id);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ADMIN ADJUST — WEEKLY CHECK-IN PROGRESS (owner order 2026-11-29).
  // Adds to, reduces, or zeroes ONE user's progress toward the daily
  // goal in their CURRENTLY OPEN 24h check-in window. Exact semantics:
  //   - "add": progress grows by the amount. If it crosses the goal
  //     the day completes and its bonus is paid at once (same as a
  //     real earning crossing the goal). Any excess over the goal is
  //     ignored — exactly like a real earning over the goal: it does
  //     NOT carry into the next day, and the next window still opens
  //     24h after the completion moment. An ADD also credits the
  //     balance (owner order 2026-11-29): balanceCents and
  //     totalEarnedCents rise by the amount and an admin_adjust
  //     transaction records it — exactly like a real earning, so it
  //     also counts in today's Daily Contest. The balance credit is
  //     NOT a check-in event (the replay reads only checkin_cents
  //     rows), so the day cannot complete twice.
  //   - "reduce": progress falls by the amount, but never below
  //     $0.00 (a reduce larger than the progress zeroes it). A reduce
  //     only takes progress away — it never takes balance away.
  //   - "zero": progress becomes $0.00 in this window. Later real
  //     earnings in the SAME window still count from $0.00 — the
  //     window itself is not closed or broken, and the streak
  //     position does not change.
  //   - The streak NEVER changes here: position, completed days and
  //     the 24h clock are untouched. An adjustment can never re-pay
  //     or claw back an already-paid bonus — a completed day is out
  //     of reach: while the user waits for the next window (day
  //     complete, bonus paid) every mode is refused with an error.
  //   - The adjustment is one durable admin_adjustments row
  //     (kind "checkin_cents", delta +/-); the replay reads it as a
  //     timestamped event, so it is honoured by every later read and
  //     sync exactly like a real earning at that moment.
  adminAdjustCheckin: defineAction({
    description: "Admin: add to, reduce, or zero one user's Weekly Check-in progress in their currently open 24-hour window. An ADD also credits the same amount to the user's balance and history, like a real earning; a reduce or zero only takes progress away and never touches the balance. An add that crosses the goal completes the day and pays its bonus at once; excess over the goal is ignored like a real earning. Never touches the streak, never re-pays or claws back a paid bonus — while the user waits for the next window (day already complete) the action is refused.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      mode: z.enum(["add", "reduce", "zero"]),
      amountCents: z.number().int().min(0).max(100_000_000).default(0),
      note: z.string().trim().max(200).default("Admin adjustment"),
    }),
    response: z.object({
      ok: z.literal(true),
      position: z.number(),
      goalCents: z.number(),
      earnedCents: z.number(),
      waiting: z.boolean(),
      completedPosition: z.number().nullable(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = rows[0];
      if (!user) throw new Error("User not found.");
      const settings = await getSettings(db);
      const goalCents = checkinGoalFrom(settings);
      const state = await loadRollingCheckinState(
        db,
        user.id,
        goalCents,
        new Date(),
        user.createdAt.getTime(),
      );
      if (state.waiting)
        throw new Error(
          `This user's check-in day is already complete — the bonus is paid and can never be taken back. The next 24-hour window opens ${state.windowOpenAt ? state.windowOpenAt.toISOString() : "soon"}; adjust then.`,
        );
      const progress = state.windowEarnedCents;
      let delta = 0;
      if (args.mode === "add") {
        if (args.amountCents <= 0)
          throw new Error("Enter an amount above $0.00 to add.");
        delta = args.amountCents;
      } else if (args.mode === "reduce") {
        if (args.amountCents <= 0)
          throw new Error("Enter an amount above $0.00 to reduce.");
        if (progress <= 0)
          throw new Error("Check-in progress is already $0.00 — nothing to reduce.");
        delta = -Math.min(args.amountCents, progress);
      } else {
        if (progress <= 0)
          throw new Error("Check-in progress is already $0.00.");
        delta = -progress;
      }
      // An ADD also credits the user's balance, exactly like a real
      // earning (owner order 2026-11-29): balanceCents and
      // totalEarnedCents rise by the amount, an admin_adjust
      // transaction records it in the user's History, and
      // checkLevelUps runs. The balance credit is NOT a check-in
      // event — the replay reads only checkin_cents rows, so the
      // day cannot complete twice. The credit also counts in
      // today's Daily Contest (every positive admin_adjust does).
      // A REDUCE / ZERO only takes progress away — it never takes
      // balance away.
      const statements: BatchItem<"sqlite">[] = [
        db.insert(schema.adminAdjustments).values({
          userId: user.id,
          kind: "checkin_cents",
          periodKey: utcDayKeyOf(new Date()),
          deltaCents: delta,
          note: args.note || "Admin adjustment",
        }),
      ];
      if (args.mode === "add") {
        statements.push(
          db
            .update(schema.users)
            .set({
              balanceCents: sql`max(0, ${schema.users.balanceCents} + ${delta})`,
              totalEarnedCents: sql`max(0, ${schema.users.totalEarnedCents} + ${delta})`,
            })
            .where(eq(schema.users.id, user.id)),
          db.insert(schema.transactions).values({
            userId: user.id,
            kind: "admin_adjust",
            amountCents: delta,
            note: `${args.note || "Admin adjustment"} — counts toward Weekly Check-in`,
          }),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      // Pays the bonus at once if the add completed the day.
      await syncWeeklyCheckin(db, user.id);
      if (args.mode === "add") await checkLevelUps(db, user.id);
      const after = await loadRollingCheckinState(
        db,
        user.id,
        goalCents,
        new Date(),
        user.createdAt.getTime(),
      );
      ctx.invalidateQueries();
      return {
        ok: true as const,
        position: after.position,
        goalCents,
        earnedCents: after.windowEarnedCents,
        waiting: after.waiting,
        completedPosition: after.waiting
          ? (after.lastCompleted?.position ?? null)
          : null,
      };
    },
  }),

  // ADMIN ADJUST — DAILY CONTEST EARNINGS FOR TODAY (owner order
  // 2026-11-29). Adds to, reduces, or zeroes ONE user's Daily Contest
  // earnings for TODAY (the current UTC day). The total adjusted is
  // real earnings from every source for today PLUS manual adjustments
  // so far — so "zero" takes the user's whole shown daily earnings
  // to $0.00, and a later real earning today still adds up from
  // there. An ADD also credits the balance (owner order 2026-11-29):
  // the same amount lands in the user's balance and history as an
  // admin_adjust transaction, like a real earning — and it counts in
  // today's standings exactly once, through the daily_cents row (the
  // transaction carries the " — counts toward Daily Contest" note,
  // so the standings function excludes it). A REDUCE / ZERO only
  // takes standings away — never the balance. Because settlement
  // settles from the same standings, a boost counts toward today's
  // prizes. An adjustment cannot change a day that already settled.
  // One durable admin_adjustments row (kind "daily_cents",
  // period_key = today's UTC day) per action.
  adminAdjustDailyContest: defineAction({
    description: "Admin: add to, reduce, or zero one user's Daily Contest earnings for TODAY (current UTC day). The total adjusted is today's real earnings from every source plus manual adjustments so far; later real earnings today still add up from the new total. An ADD also credits the same amount to the user's balance and history, like a real earning; reducing/zeroing touches the contest standings only — not the user's balance. Counts toward today's automatic settlement.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      mode: z.enum(["add", "reduce", "zero"]),
      amountCents: z.number().int().min(0).max(100_000_000).default(0),
      note: z.string().trim().max(200).default("Admin adjustment"),
    }),
    response: z.object({
      ok: z.literal(true),
      dayKey: z.string(),
      realCents: z.number(),
      manualCents: z.number(),
      earnedCents: z.number(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = rows[0];
      if (!user) throw new Error("User not found.");
      const dayKey = utcDayKeyOf(new Date());
      const before = await dailyContestEarnedFor(db, user.id, dayKey);
      let delta = 0;
      if (args.mode === "add") {
        if (args.amountCents <= 0)
          throw new Error("Enter an amount above $0.00 to add.");
        delta = args.amountCents;
      } else if (args.mode === "reduce") {
        if (args.amountCents <= 0)
          throw new Error("Enter an amount above $0.00 to reduce.");
        if (before.totalCents <= 0)
          throw new Error("Daily earnings are already $0.00 — nothing to reduce.");
        delta = -Math.min(args.amountCents, before.totalCents);
      } else {
        if (before.totalCents <= 0)
          throw new Error("Daily earnings are already $0.00.");
        delta = -before.totalCents;
      }
      // An ADD also credits the user's balance, exactly like a real
      // earning (owner order 2026-11-29): balanceCents and
      // totalEarnedCents rise by the amount and an admin_adjust
      // transaction records it in the user's History. The transaction
      // carries the " — counts toward Daily Contest" note, so the
      // standings function excludes it and the add counts exactly
      // once, through the daily_cents row below. A REDUCE / ZERO
      // only takes standings away — never the balance.
      const statements: BatchItem<"sqlite">[] = [
        db.insert(schema.adminAdjustments).values({
          userId: user.id,
          kind: "daily_cents",
          periodKey: dayKey,
          deltaCents: delta,
          note: args.note || "Admin adjustment",
        }),
      ];
      if (args.mode === "add") {
        statements.push(
          db
            .update(schema.users)
            .set({
              balanceCents: sql`max(0, ${schema.users.balanceCents} + ${delta})`,
              totalEarnedCents: sql`max(0, ${schema.users.totalEarnedCents} + ${delta})`,
            })
            .where(eq(schema.users.id, user.id)),
          db.insert(schema.transactions).values({
            userId: user.id,
            kind: "admin_adjust",
            amountCents: delta,
            note: `${args.note || "Admin adjustment"} — counts toward Daily Contest`,
          }),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      if (args.mode === "add") await checkLevelUps(db, user.id);
      const after = await dailyContestEarnedFor(db, user.id, dayKey);
      ctx.invalidateQueries();
      return {
        ok: true as const,
        dayKey,
        realCents: after.realCents,
        manualCents: after.manualCents,
        earnedCents: after.totalCents,
      };
    },
  }),

  // ADMIN ADJUST — AFFILIATE CONTEST VALID INVITES, CURRENT WEEK
  // (owner order 2026-11-29). Adds, removes, or zeroes the valid
  // invites counted for ONE user in the CURRENT Affiliate Contest
  // week (Monday 00:00 UTC – Sunday 23:59 UTC). The total adjusted
  // is real valid invites this week PLUS manual adjustments so far —
  // so "zero" takes the user's shown count to 0 even if they have
  // real valid invites, and a real valid invite later this week
  // still adds up from there. NO fake invitee account and NO fake
  // withdrawal is ever created: the manual count lives only in
  // admin_adjustments (kind "affiliate_invites", period_key = this
  // week's Monday). The standings merge it in, so the manual count
  // shows on the leaderboard — and because settlement settles from
  // the same standings, a boost counts toward this week's prizes. An
  // adjustment cannot change a week that already settled.
  adminAdjustAffiliateInvites: defineAction({
    description: "Admin: add, remove, or zero the valid invites counted for one user in the CURRENT Affiliate Contest week. The total adjusted is this week's real valid invites plus manual adjustments so far. No fake invitee account or fake withdrawal is ever created — the manual count lives only in the adjustments table — and it shows in the week's standings and counts toward the automatic settlement.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      mode: z.enum(["add", "reduce", "zero"]),
      count: z.number().int().min(0).max(100_000).default(0),
      note: z.string().trim().max(200).default("Admin adjustment"),
    }),
    response: z.object({
      ok: z.literal(true),
      weekKey: z.string(),
      realInvites: z.number(),
      manualInvites: z.number(),
      validInvites: z.number(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = rows[0];
      if (!user) throw new Error("User not found.");
      const weekKey = utcWeekKeyOf(new Date());
      const before = await affiliateContestInvitesFor(db, user.id, weekKey);
      let delta = 0;
      if (args.mode === "add") {
        if (args.count < 1)
          throw new Error("Enter at least 1 invite to add.");
        delta = args.count;
      } else if (args.mode === "reduce") {
        if (args.count < 1)
          throw new Error("Enter at least 1 invite to remove.");
        if (before.validInvites <= 0)
          throw new Error("Valid invites are already 0 — nothing to remove.");
        delta = -Math.min(args.count, before.validInvites);
      } else {
        if (before.validInvites <= 0)
          throw new Error("Valid invites are already 0.");
        delta = -before.validInvites;
      }
      await db.insert(schema.adminAdjustments).values({
        userId: user.id,
        kind: "affiliate_invites",
        periodKey: weekKey,
        deltaCount: delta,
        note: args.note || "Admin adjustment",
      });
      const after = await affiliateContestInvitesFor(db, user.id, weekKey);
      ctx.invalidateQueries();
      return {
        ok: true as const,
        weekKey,
        realInvites: after.realInvites,
        manualInvites: after.manualInvites,
        validInvites: after.validInvites,
      };
    },
  }),

  // ADMIN ADJUST — LIFETIME EARNINGS / TOP 100 (owner order
  // 2026-11-30). Adds to, reduces, or zeroes ONE user's lifetime
  // earnings (users.totalEarnedCents) — the number the Top 100
  // Earners board ranks by and the $1 contest gate reads. Exact
  // semantics:
  //   - LIFETIME-ONLY: the balance is NEVER touched — no balance
  //     update, no History transaction. A lifetime add therefore
  //     does NOT count in today's Daily Contest standings (no
  //     admin_adjust transaction is written, and the audit row
  //     below is kind "lifetime_cents", which no standings or
  //     check-in replay reads) and never completes a check-in day.
  //   - "add": lifetime grows by the amount. checkLevelUps runs,
  //     so a level the add unlocks pays its title reward at once
  //     (like every other lifetime increase); the reward lands in
  //     the balance and the lifetime total, exactly like a real
  //     earning.
  //   - "reduce": lifetime falls by the amount, clamped at $0.00
  //     (a reduce larger than the lifetime zeroes it). The LEVEL
  //     NEVER falls: checkLevelUps is deliberately NOT called on
  //     a reduce or zero, so the user's level number and every
  //     title reward already paid stay exactly as they were. If
  //     the user later earns back up, checkLevelUps runs on the
  //     next real credit and the level returns — already-paid
  //     titles are ledger-guarded and never pay twice.
  //   - "zero": lifetime becomes $0.00. Balance, level and paid
  //     titles are untouched.
  //   - $1 GATE: the gate reads totalEarnedCents, so it follows
  //     the new lifetime at once — an add can unlock the contests,
  //     a reduce/zero below $1.00 locks them again until the user
  //     earns back up. That is a direct consequence of "lifetime
  //     is the gate", stated here, not hidden.
  //   - AUDIT: one durable admin_adjustments row (kind
  //     "lifetime_cents", period_key "lifetime", delta +/-) per
  //     action — visible to the admin in Users → "Check-in &
  //     contests" → Recent adjustments. Nothing is ever shown in
  //     the user's History (no transaction row exists for this).
  adminAdjustLifetimeEarned: defineAction({
    description: "Admin: add to, reduce, or zero one user's lifetime earnings (the Top 100 total). Balance is never touched and nothing is shown in the user's History; the change is recorded in the admin audit trail only. An add can unlock a level reward; a reduce or zero never lowers the level or takes back a paid title. The $1 contest gate follows the new lifetime automatically.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      mode: z.enum(["add", "reduce", "zero"]),
      amountCents: z.number().int().min(0).max(100_000_000).default(0),
      note: z.string().trim().max(200).default("Admin adjustment"),
    }),
    response: z.object({
      ok: z.literal(true),
      lifetimeEarnedCents: z.number(),
      balanceCents: z.number(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = rows[0];
      if (!user) throw new Error("User not found.");
      const before = user.totalEarnedCents;
      let delta = 0;
      if (args.mode === "add") {
        if (args.amountCents <= 0)
          throw new Error("Enter an amount above $0.00 to add.");
        delta = args.amountCents;
      } else if (args.mode === "reduce") {
        if (args.amountCents <= 0)
          throw new Error("Enter an amount above $0.00 to reduce.");
        if (before <= 0)
          throw new Error("Lifetime earnings are already $0.00 — nothing to reduce.");
        delta = -Math.min(args.amountCents, before);
      } else {
        if (before <= 0)
          throw new Error("Lifetime earnings are already $0.00.");
        delta = -before;
      }
      // Lifetime only: the balance is never in the update, and no
      // transaction row is written — so no Daily Contest standings,
      // no check-in replay and no History entry can ever see this.
      const statements: BatchItem<"sqlite">[] = [
        db
          .update(schema.users)
          .set({
            totalEarnedCents:
              args.mode === "zero"
                ? 0
                : sql`max(0, ${schema.users.totalEarnedCents} + ${delta})`,
          })
          .where(eq(schema.users.id, user.id)),
        db.insert(schema.adminAdjustments).values({
          userId: user.id,
          kind: "lifetime_cents",
          periodKey: "lifetime",
          deltaCents: delta,
          note: args.note || "Admin adjustment",
        }),
      ];
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      // A lifetime increase can unlock a level (and pay its title
      // reward); a reduce/zero deliberately never runs this, so
      // the level never falls and paid titles are never taken back.
      if (args.mode === "add") await checkLevelUps(db, user.id);
      const after = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, user.id))
        .limit(1);
      ctx.invalidateQueries();
      return {
        ok: true as const,
        lifetimeEarnedCents:
          after[0]?.totalEarnedCents ?? before + delta,
        balanceCents: after[0]?.balanceCents ?? user.balanceCents,
      };
    },
  }),

  // ADMIN ADJUST — CURRENT VALUES FOR ONE USER (owner order
  // 2026-11-29). The read behind the Admin → Users manual-adjustment
  // panel: the user's balance plus the live value of each adjustable
  // section — check-in position / goal / open-window progress /
  // waiting state, today's Daily Contest earnings split real vs
  // manual, and this week's Affiliate Contest invites split real vs
  // manual — so the owner sees what is real and what he already
  // added before adjusting again.
  adminGetUserAdjustState: defineAction({
    description: "Admin: the live adjustable values for one user — balance, lifetime earnings (Top 100 total), Weekly Check-in position/goal/open-window progress/waiting state, today's Daily Contest earnings (real vs manual), and this week's Affiliate Contest valid invites (real vs manual).",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
    }),
    response: z.object({
      userName: z.string(),
      balanceCents: z.number(),
      lifetime: z.object({
        totalEarnedCents: z.number(),
      }),
      checkin: z.object({
        position: z.number(),
        goalCents: z.number(),
        earnedCents: z.number(),
        waiting: z.boolean(),
        nextDayStartsAt: z.string().nullable(),
      }),
      daily: z.object({
        dayKey: z.string(),
        realCents: z.number(),
        manualCents: z.number(),
        earnedCents: z.number(),
      }),
      affiliate: z.object({
        weekKey: z.string(),
        realInvites: z.number(),
        manualInvites: z.number(),
        validInvites: z.number(),
      }),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = rows[0];
      if (!user) throw new Error("User not found.");
      const settings = await getSettings(db);
      const goalCents = checkinGoalFrom(settings);
      const state = await loadRollingCheckinState(
        db,
        user.id,
        goalCents,
        new Date(),
        user.createdAt.getTime(),
      );
      const dayKey = utcDayKeyOf(new Date());
      const daily = await dailyContestEarnedFor(db, user.id, dayKey);
      const weekKey = utcWeekKeyOf(new Date());
      const affiliate = await affiliateContestInvitesFor(db, user.id, weekKey);
      return {
        userName: user.name,
        balanceCents: user.balanceCents,
        lifetime: {
          totalEarnedCents: user.totalEarnedCents,
        },
        checkin: {
          position: state.position,
          goalCents,
          earnedCents: state.windowEarnedCents,
          waiting: state.waiting,
          nextDayStartsAt: state.windowOpenAt
            ? state.windowOpenAt.toISOString()
            : null,
        },
        daily: {
          dayKey,
          realCents: daily.realCents,
          manualCents: daily.manualCents,
          earnedCents: daily.totalCents,
        },
        affiliate: {
          weekKey,
          realInvites: affiliate.realInvites,
          manualInvites: affiliate.manualInvites,
          validInvites: affiliate.validInvites,
        },
      };
    },
  }),

  // ADMIN ADJUST — AUDIT TRAIL FOR ONE USER (owner order 2026-11-29).
  // The admin_adjustments rows for one user, newest first: what the
  // owner added / reduced / zeroed, in which section, for which day
  // or week, and when. Rows are never edited or deleted.
  adminListAdjustments: defineAction({
    description: "Admin: the manual-adjustment history for one user, newest first — section, day/week, delta, note, and time. Rows are never edited or deleted.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      limit: z.number().int().positive().max(100).default(20),
    }),
    response: z.object({
      adjustments: z.array(
        z.object({
          id: z.number(),
          kind: z.string(),
          periodKey: z.string(),
          deltaCents: z.number(),
          deltaCount: z.number(),
          note: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.adminAdjustments)
        .where(eq(schema.adminAdjustments.userId, args.userId))
        .orderBy(desc(schema.adminAdjustments.id))
        .limit(args.limit);
      return {
        adjustments: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          periodKey: r.periodKey,
          deltaCents: r.deltaCents,
          deltaCount: r.deltaCount,
          note: r.note,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  adminListWithdrawals: defineAction({
    description: "Admin withdrawal queue with the user's payout details, filterable by status.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      status: z.enum(["pending", "approved", "rejected", "awaiting_verification", "all"]).default("pending"),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      withdrawals: z.array(
        withdrawalShape.extend({
          userName: z.string(),
          userCode: z.string(),
          userEmail: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const phrase = adminFtsPhrase(args.search);
      const searchWhere = pattern
        ? and(
            phrase
              ? sql`${schema.withdrawals.id} IN (
                  SELECT id FROM withdrawals
                   WHERE user_id IN (SELECT rowid FROM users_fts WHERE users_fts MATCH ${phrase})
                  UNION
                  SELECT rowid FROM withdrawals_fts WHERE withdrawals_fts MATCH ${phrase}
                )`
              : undefined,
            or(
              likeEscaped(schema.users.name, pattern),
              likeEscaped(schema.users.email, pattern),
              likeEscaped(schema.users.userCode, pattern),
              likeEscaped(schema.withdrawals.method, pattern),
              likeEscaped(schema.withdrawals.detailsJson, pattern),
              likeEscaped(schema.withdrawals.status, pattern),
            ),
          )
        : undefined;
      const where =
        args.status === "all"
          ? searchWhere
          : searchWhere
            ? and(eq(schema.withdrawals.status, args.status), searchWhere)
            : eq(schema.withdrawals.status, args.status);
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.withdrawals)
        .innerJoin(schema.users, eq(schema.withdrawals.userId, schema.users.id))
        .where(where);
      const rows = await db
        .select({
          w: schema.withdrawals,
          name: schema.users.name,
          code: schema.users.userCode,
          email: schema.users.email,
        })
        .from(schema.withdrawals)
        .innerJoin(schema.users, eq(schema.withdrawals.userId, schema.users.id))
        .where(where)
        .orderBy(desc(schema.withdrawals.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, Number(totalRows?.n ?? 0)));
      const customLabels = await customMethodLabels(db);
      return {
        total: Number(totalRows?.n ?? 0),
        withdrawals: rows.map((r) => ({
          ...publicWithdrawal(r.w, customLabels),
          userName: r.name,
          userCode: r.code,
          userEmail: r.email,
        })),
      };
    },
  }),

  adminDecideWithdrawal: defineAction({
    description:
      "Approves a withdrawal (user sees Approved) or rejects it (amount refunded to the user's balance, user sees Rejected).",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      withdrawalId: z.number().int().positive(),
      decision: z.enum(["approved", "rejected"]),
      note: z.string().trim().max(300).default(""),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.withdrawals)
        .where(eq(schema.withdrawals.id, args.withdrawalId))
        .limit(1);
      const w = rows[0];
      if (!w) throw new Error("Withdrawal not found.");
      // Audit #9: a held (awaiting_verification) withdrawal can be
      // REJECTED directly by Admin (refund lands); approving it
      // still needs face verification first.
      const heldReject =
        w.status === "awaiting_verification" && args.decision === "rejected";
      if (w.status !== "pending" && !heldReject) {
        // #6 recovery: approve again after a crash between the
        // decision and the commission pays the commission exactly
        // once (idempotent marker); reject-after-approve refused.
        if (w.status === "approved" && args.decision === "approved") {
          await creditReferralWithdrawalCommission(db, w);
          ctx.invalidateQueries();
          return { ok: true as const };
        }
        throw new Error(
          w.status === "awaiting_verification"
            ? "This withdrawal is awaiting face verification — it can only be rejected, not approved, until the user is verified."
            : "This withdrawal was already decided.",
        );
      }
      const customLabels = await customMethodLabels(db);
      const methodLabel =
        METHODS[w.method]?.label ?? customLabels.get(w.method) ?? w.method;
      const amount = `$${(w.amountCents / 100).toFixed(2)}`;
      const noteSuffix = args.note ? ` Note from admin: ${args.note}` : "";
      const nowMs = Date.now();
      // Audit #9: flip + bell + refund + history in ONE batch — a
      // crash can no longer leave a rejected withdrawal without its
      // refund. Each later statement runs only when the previous
      // one changed a row (changes() chain): the guarded flip
      // changes 1 row for the winner and 0 for a concurrent loser,
      // so the loser inserts/refunds nothing.
      const statements = [
        db.run(
          sql`UPDATE withdrawals SET status = ${args.decision}, admin_note = ${args.note}, decided_at = ${nowMs} WHERE id = ${w.id} AND status IN ('pending', 'awaiting_verification') AND (${args.decision} = 'rejected' OR status = 'pending')`,
        ),
        db.run(
          sql`INSERT INTO announcements (kind, user_id, title, body, target, created_at, updated_at) SELECT 'withdrawal', ${w.userId}, ${args.decision === "approved" ? "Withdrawal approved" : "Withdrawal rejected"}, ${args.decision === "approved" ? `Your withdrawal of ${amount} via ${methodLabel} was approved.${noteSuffix}` : `Your withdrawal of ${amount} via ${methodLabel} was rejected. The amount has been returned to your balance.${noteSuffix}`}, 'withdraw', ${nowMs}, ${nowMs} WHERE changes() > 0`,
        ),
      ] as BatchItem<"sqlite">[];
      if (args.decision === "rejected") {
        statements.push(
          db.run(
            sql`UPDATE users SET balance_cents = balance_cents + ${w.amountCents} WHERE id = ${w.userId} AND changes() > 0`,
          ) as BatchItem<"sqlite">,
          db.run(
            sql`INSERT INTO transactions (user_id, kind, amount_cents, note, created_at) SELECT ${w.userId}, 'withdrawal_refund', ${w.amountCents}, 'Withdrawal rejected — amount returned to balance', ${nowMs} WHERE changes() > 0`,
          ) as BatchItem<"sqlite">,
          db.run(
            sql`INSERT INTO transactions (user_id, kind, amount_cents, note, created_at) SELECT ${w.userId}, 'withdrawal_rejected', 0, 'Withdrawal rejected', ${nowMs} WHERE changes() > 0`,
          ) as BatchItem<"sqlite">,
        );
      } else {
        statements.push(
          db.run(
            sql`INSERT INTO transactions (user_id, kind, amount_cents, note, created_at) SELECT ${w.userId}, 'withdrawal_approved', 0, ${`Withdrawal approved via ${methodLabel}`}, ${nowMs} WHERE changes() > 0`,
          ) as BatchItem<"sqlite">,
        );
      }
      const [first, ...rest] = statements;
      const results = first ? await db.batch([first, ...rest]) : [];
      const flip = results[0] as { changes?: number } | undefined;
      if (!flip || flip.changes === 0)
        throw new Error("This withdrawal was already decided.");
      // Approved withdrawals pay the inviter: 8% of the invitee's
      // FIRST approved withdrawal — calculated on at most $5.00
      // (owner order 2026-11-30, so at most $0.40) — and 5% of
      // every later one, for life (creditReferralWithdrawalCommission
      // — idempotent per withdrawal, so this can never double-pay).
      // Rejected withdrawals pay nothing.
      if (args.decision === "approved") {
        await creditReferralWithdrawalCommission(db, w);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),




  adminListWithdrawMethods: defineAction({
    description:
      "Every withdraw method in one place: the EFFECTIVE built-in per-country methods (Pakistan, USA, UK, India and the default set for all other countries — the owner's saved override applied where set), the full built-in catalogue the owner can pick from per country, plus all extra methods the owner has added per country.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      // #21: added (custom) methods page/search on the server;
      // built-ins + catalogue are fixed small sets.
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      builtIns: z.array(
        z.object({
          countryCode: z.string(),
          countryName: z.string(),
          // True when this group's set comes from the owner's saved
          // override (Admin → Withdraw Methods) rather than the
          // built-in table — the UI offers Reset only then.
          overridden: z.boolean(),
          methods: z.array(
            z.object({
              id: z.string(),
              label: z.string(),
              imageUrl: z.string().nullable(),
              fields: z.array(z.object({ key: z.string(), label: z.string() })),
            }),
          ),
        }),
      ),
      catalogue: z.array(
        z.object({
          id: z.string(),
          label: z.string(),
          imageUrl: z.string().nullable(),
          fields: z.array(z.object({ key: z.string(), label: z.string() })),
        }),
      ),
      methods: z.array(
        z.object({
          id: z.number(),
          countryCode: z.string(),
          countryName: z.string(),
          label: z.string(),
          imageUrl: z.string().nullable(),
          fields: z.array(z.object({ key: z.string(), label: z.string() })),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const override = builtinMethodsOverride(settings);
      const pattern = adminSearchPattern(args.search);
      const where = pattern
        ? and(
            eq(schema.withdrawMethods.active, 1),
            or(
              likeEscaped(schema.withdrawMethods.label, pattern),
              likeEscaped(schema.withdrawMethods.countryCode, pattern),
              likeEscaped(schema.withdrawMethods.countryName, pattern),
            ),
          )
        : eq(schema.withdrawMethods.active, 1);
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.withdrawMethods)
        .where(where);
      const total = Number(totalRows?.n ?? 0);
      const rows = await db
        .select()
        .from(schema.withdrawMethods)
        .where(where)
        .orderBy(schema.withdrawMethods.countryCode, schema.withdrawMethods.id)
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, total));
      const BUILT_IN_GROUP_NAMES: Record<string, string> = {
        PK: "Pakistan",
        US: "United States",
        GB: "United Kingdom",
        IN: "India",
      };
      const methodOut = (m: MethodDef) => ({
        id: m.id,
        label: m.label,
        imageUrl: m.imageUrl ?? null,
        fields: m.fields,
      });
      const builtIns = [
        ...Object.keys(METHODS_BY_COUNTRY).map((code) => ({
          countryCode: code,
          countryName: BUILT_IN_GROUP_NAMES[code] ?? code,
          overridden: override[code] !== undefined,
          methods: methodsForCountry(code, settings).map(methodOut),
        })),
        {
          countryCode: "DEFAULT",
          countryName: "All other countries (default)",
          overridden: override["DEFAULT"] !== undefined,
          methods: methodsForCountry(null, settings).map(methodOut),
        },
      ];
      return {
        total,
        builtIns,
        catalogue: Object.values(METHODS).map(methodOut),
        methods: rows.map((r) => {
          const def = customMethodDef(r);
          return {
            id: r.id,
            countryCode: r.countryCode,
            countryName: r.countryName,
            label: r.label,
            imageUrl: def.imageUrl ?? null,
            fields: def.fields,
          };
        }),
      };
    },
  }),

  adminSetBuiltinWithdrawMethods: defineAction({
    description:
      "Replaces the built-in withdraw method set for one or more country groups (ISO code, or DEFAULT for all other countries) with the owner's picked methods from the built-in catalogue. Saved in site settings and applied at once to every user whose locked country matches — no redeploy. A group named in resetGroups drops its override and returns to the built-in table.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      groups: z
        .array(
          z.object({
            countryCode: z
              .string()
              .trim()
              .regex(/^([A-Za-z]{2}|DEFAULT)$/),
            methodIds: z.array(z.string().trim().min(1).max(40)).min(1).max(20),
          }),
        )
        .max(10)
        .default([]),
      resetGroups: z
        .array(z.string().trim().regex(/^([A-Za-z]{2}|DEFAULT)$/))
        .max(10)
        .default([]),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const override = builtinMethodsOverride(settings);
      for (const group of args.groups) {
        const ids = group.methodIds.filter((id) => METHODS[id] != null);
        if (ids.length === 0)
          throw new Error(
            "Pick at least one known method for each country — a country must keep at least one built-in withdraw method.",
          );
        override[group.countryCode.toUpperCase()] = [...new Set(ids)];
      }
      for (const code of args.resetGroups)
        delete override[code.toUpperCase()];
      await db
        .insert(schema.settings)
        .values({
          key: "withdraw_methods_json",
          value: JSON.stringify(override),
        })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: JSON.stringify(override) },
        });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminAddWithdrawMethod: defineAction({
    description:
      "Adds a new withdraw payment method for one or more countries, with an optional logo image link shown next to its name on the Withdraw page. It appears for every user whose locked country matches, next to the built-in methods. Pass countryCodes to add it to several countries at once (one row per country); pass the single countryCode/countryName as before to add it to just one country. A country where the name already exists — as a built-in method or as an active custom method — is skipped and reported in `skipped` instead of failing the whole add. The fields are the details the user must fill in when withdrawing with it.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      countryCode: z.string().trim().regex(/^[A-Za-z]{2}$/).optional(),
      countryName: z.string().trim().min(1).max(80).optional(),
      countryCodes: z
        .array(z.string().trim().regex(/^[A-Za-z]{2}$/))
        .min(1)
        .max(300)
        .optional(),
      label: z.string().trim().min(1).max(60),
      imageUrl: z.string().trim().max(1000).optional(),
      fields: z
        .array(
          z.object({
            key: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,29}$/),
            label: z.string().trim().min(1).max(60),
          }),
        )
        .min(1)
        .max(5),
    }),
    response: z.object({
      ids: z.array(z.number()),
      skipped: z.array(
        z.object({
          countryCode: z.string(),
          countryName: z.string(),
          reason: z.string(),
        }),
      ),
      // First created id, kept so older callers reading `id` keep working.
      id: z.number().optional(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const label = args.label.trim();
      const imageUrl = args.imageUrl?.trim() ? args.imageUrl.trim() : null;
      // Target countries: multi mode (countryCodes — one row per country)
      // or the original single-country mode (countryCode + countryName).
      let display: Intl.DisplayNames | null = null;
      try {
        display = new Intl.DisplayNames(["en"], { type: "region" });
      } catch {
        display = null;
      }
      const targets: { code: string; name: string }[] = [];
      if (args.countryCodes && args.countryCodes.length > 0) {
        const seen = new Set<string>();
        for (const raw of args.countryCodes) {
          const code = raw.toUpperCase();
          if (seen.has(code)) continue;
          seen.add(code);
          targets.push({ code, name: display?.of(code) ?? code });
        }
      } else if (args.countryCode) {
        targets.push({
          code: args.countryCode.toUpperCase(),
          name: args.countryName?.trim() || args.countryCode.toUpperCase(),
        });
      } else {
        throw new Error("Pick at least one country.");
      }
      const multi = args.countryCodes != null;
      const settings = await getSettings(db);
      const ids: number[] = [];
      const skipped: {
        countryCode: string;
        countryName: string;
        reason: string;
      }[] = [];
      for (const target of targets) {
        // A custom method must not shadow a built-in method of that
        // country (same name would confuse users and the merge dedupes).
        const builtinLabels = new Set(
          methodsForCountry(target.code, settings).map((m) =>
            m.label.toLowerCase(),
          ),
        );
        if (builtinLabels.has(label.toLowerCase())) {
          const reason = `"${label}" is already a built-in method for ${target.name}.`;
          if (multi) {
            skipped.push({
              countryCode: target.code,
              countryName: target.name,
              reason,
            });
            continue;
          }
          throw new Error(`${reason} Pick a different name.`);
        }
        const existing = await db
          .select()
          .from(schema.withdrawMethods)
          .where(
            and(
              eq(schema.withdrawMethods.countryCode, target.code),
              eq(schema.withdrawMethods.active, 1),
            ),
          );
        if (
          existing.some(
            (r) => r.label.toLowerCase() === label.toLowerCase(),
          )
        ) {
          const reason = `"${label}" already exists for ${target.name}.`;
          if (multi) {
            skipped.push({
              countryCode: target.code,
              countryName: target.name,
              reason,
            });
            continue;
          }
          throw new Error(reason);
        }
        const inserted = await db
          .insert(schema.withdrawMethods)
          .values({
            countryCode: target.code,
            countryName: target.name,
            label,
            imageUrl,
            fieldsJson: JSON.stringify(args.fields),
            active: 1,
          })
          .returning({ id: schema.withdrawMethods.id });
        const row = inserted[0];
        if (!row) throw new Error("The method could not be saved.");
        ids.push(row.id);
      }
      ctx.invalidateQueries();
      return { ids, skipped, id: ids[0] };
    },
  }),

  adminUpdateWithdrawMethod: defineAction({
    description:
      "Edits an owner-added withdraw method: its name, logo image link and the detail fields users fill in. The change shows on the Withdraw page of every user in that country at once. The country itself does not change — remove and re-add to move a method.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
      label: z.string().trim().min(1).max(60),
      imageUrl: z.string().trim().max(1000).nullable().optional(),
      fields: z
        .array(
          z.object({
            key: z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,29}$/),
            label: z.string().trim().min(1).max(60),
          }),
        )
        .min(1)
        .max(5),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.withdrawMethods)
        .where(eq(schema.withdrawMethods.id, args.id))
        .limit(1);
      const row = rows[0];
      if (!row || row.active !== 1)
        throw new Error("That method no longer exists.");
      const builtinLabels = new Set(
        methodsForCountry(row.countryCode, await getSettings(db)).map((m) =>
          m.label.toLowerCase(),
        ),
      );
      if (builtinLabels.has(args.label.toLowerCase()))
        throw new Error(
          `"${args.label}" is already a built-in method for ${row.countryName}. Pick a different name.`,
        );
      const siblings = await db
        .select()
        .from(schema.withdrawMethods)
        .where(
          and(
            eq(schema.withdrawMethods.countryCode, row.countryCode),
            eq(schema.withdrawMethods.active, 1),
          ),
        );
      if (
        siblings.some(
          (r) => r.id !== args.id && r.label.toLowerCase() === args.label.toLowerCase(),
        )
      )
        throw new Error(`"${args.label}" already exists for ${row.countryName}.`);
      await db
        .update(schema.withdrawMethods)
        .set({
          label: args.label,
          imageUrl:
            args.imageUrl === undefined
              ? row.imageUrl
              : args.imageUrl?.trim()
                ? args.imageUrl.trim()
                : null,
          fieldsJson: JSON.stringify(args.fields),
        })
        .where(eq(schema.withdrawMethods.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminRemoveWithdrawMethod: defineAction({
    description:
      "Removes an owner-added withdraw method (soft delete: it disappears from users' Withdraw pages at once, while past withdrawals keep showing its name).",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const removed = await db
        .update(schema.withdrawMethods)
        .set({ active: 0 })
        .where(eq(schema.withdrawMethods.id, args.id))
        .returning({ id: schema.withdrawMethods.id });
      if (!removed[0]) throw new Error("That withdraw method no longer exists — refresh and try again.");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminListContent: defineAction({
    description:
      "Offerwalls, surveys and games (including inactive) for admin management, server-paged with kind filter + search (#21) so every item stays reachable however many partners are added.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
      kind: z.enum(["all", "offerwall", "survey", "game"]).default("all"),
    }),
    response: z.object({ total: z.number(), items: z.array(adminContentShape) }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const where = and(
        args.kind === "all" ? undefined : eq(schema.contentItems.kind, args.kind),
        pattern
          ? or(
              likeEscaped(schema.contentItems.title, pattern),
              likeEscaped(schema.contentItems.provider, pattern),
              likeEscaped(schema.contentItems.description, pattern),
              likeEscaped(schema.contentItems.countries, pattern),
            )
          : undefined,
      );
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.contentItems)
        .where(where);
      const total = Number(totalRows?.n ?? 0);
      const rows = await db
        .select()
        .from(schema.contentItems)
        .where(where)
        .orderBy(schema.contentItems.kind, schema.contentItems.sortOrder, desc(schema.contentItems.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, total));
      return { total, items: rows.map(adminContent) };
    },
  }),

  adminUpsertContent: defineAction({
    description:
      "Adds or edits an offerwall, survey or game. Saved rows are served to every user immediately. The wall's card shows where its Show in choice puts it (Offerwalls, Survey Partners, or both).",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive().optional(),
      kind: z.enum(["offerwall", "survey", "game"]),
      // Where this wall's card shows (owner order 2026-11-30). Unset
      // = the kind's default (offerwall → Offerwalls, survey →
      // Survey Partners); game rows always show in Games.
      showIn: z.enum(["offerwalls", "partners", "both", "games"]).optional(),
      title: z.string().trim().min(1).max(160),
      provider: z.string().trim().max(120).default(""),
      description: z.string().trim().max(600).default(""),
      rewardCents: z.number().int().nonnegative().max(100_000_000).nullable().default(null),
      url: z.string().trim().max(1000).default(""),
      feedUrl: z.string().trim().max(2000).nullable().default(null),
      // Generic feed controls: Bearer auth for the feed (the secret
      // is server-only; blank while editing keeps the stored one)
      // and the category filter for this row's items.
      feedAuthKind: z.enum(["none", "bearer"]).default("none"),
      feedSecret: z.string().trim().max(300).optional(),
      feedCategory: z.string().trim().max(60).default(""),
      feedCategoryMode: z.enum(["include", "exclude"]).default("include"),
      imageUrl: z.string().trim().max(1000).nullable().default(null),
      badge: z.string().trim().max(24).nullable().default(null),
      platform: z.enum(["android", "ios", "both"]).default("android"),
      milestones: z
        .array(
          z.object({
            event: z.string().trim().min(1).max(120),
            amountCents: z.number().int().nonnegative().max(100_000_000),
          }),
        )
        .max(50)
        .default([]),
      countries: z.string().trim().max(300).default("ALL"),
      featured: z.boolean().default(false),
      active: z.boolean().default(true),
      sortOrder: z.number().int().min(0).max(10000).default(0),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      // Audit #30: the Items feed URL is fetched BY THE SERVER, so
      // it must be a public https address — an internal/private
      // address saved here would make the server call it (SSRF).
      // Checked again at fetch time (DNS + redirects included).
      if (args.feedUrl && args.feedUrl.trim()) {
        try {
          assertPublicUrl(args.feedUrl.trim());
        } catch (e) {
          throw new Error(
            "Items feed URL refused: " +
              (e instanceof Error ? e.message : "not a public https URL."),
          );
        }
      }
      const db = ctx.db<typeof schema>();
      // Blank feed secret while editing keeps the stored one (same
      // rule as partner-callback secrets); a new row starts empty.
      let storedFeedSecret = "";
      if (args.id) {
        const existing = await db
          .select()
          .from(schema.contentItems)
          .where(eq(schema.contentItems.id, args.id))
          .limit(1);
        storedFeedSecret = existing[0]?.feedSecret ?? "";
      }
      const values = {
        kind: args.kind,
        showIn:
          args.kind === "game"
            ? "games"
            : (args.showIn ?? defaultShowIn(args.kind)),
        title: args.title,
        provider: args.provider,
        description: args.description,
        rewardCents: args.rewardCents,
        url: args.url,
        feedUrl: args.feedUrl,
        feedAuthKind: args.feedAuthKind,
        feedSecret:
          args.feedSecret !== undefined && args.feedSecret !== ""
            ? args.feedSecret
            : storedFeedSecret,
        feedCategory: args.feedCategory,
        feedCategoryMode: args.feedCategoryMode,
        imageUrl: args.imageUrl,
        badge: args.badge,
        platform: args.platform,
        milestonesJson: JSON.stringify(args.milestones),
        countries: args.countries || "ALL",
        featured: args.featured ? 1 : 0,
        active: args.active ? 1 : 0,
        sortOrder: args.sortOrder,
      };
      if (args.id) {
        const updated = await db
          .update(schema.contentItems)
          .set(values)
          .where(eq(schema.contentItems.id, args.id))
          .returning({ id: schema.contentItems.id });
        if (!updated[0]) throw new Error("That item no longer exists — refresh and try again.");
        ctx.invalidateQueries();
        return { id: args.id };
      }
      const inserted = await db
        .insert(schema.contentItems)
        .values(values)
        .returning({ id: schema.contentItems.id });
      const row = inserted[0];
      if (!row) throw new Error("Could not save the item.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  adminSetContentActive: defineAction({
    description:
      "Emergency ON/OFF for one offerwall/survey/game card: OFF hides it from every user immediately and stops its credit callbacks (held for Admin, never credited); ON shows it again and credits resume. Nothing is deleted.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
      active: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const switched = await db
        .update(schema.contentItems)
        .set({ active: args.active ? 1 : 0 })
        .where(eq(schema.contentItems.id, args.id))
        .returning({ id: schema.contentItems.id });
      if (!switched[0]) throw new Error("That item no longer exists — refresh and try again.");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminDeleteContent: defineAction({
    description: "Permanently removes an offerwall, survey or game for all users.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const deleted = await db
        .delete(schema.contentItems)
        .where(eq(schema.contentItems.id, args.id))
        .returning({ id: schema.contentItems.id });
      if (!deleted[0]) throw new Error("That item no longer exists — refresh and try again.");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminListSupportMessages: defineAction({
    description:
      "Admin Inbox → Public Support: every message from the public footer Support form (guests and signed-in senders), newest first, with sender country, email and unread flag. Server-paged with search (#21); unread is the global total.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      messages: z.array(
        z.object({
          id: z.number(),
          userId: z.number().nullable(),
          countryCode: z.string(),
          countryName: z.string(),
          email: z.string(),
          body: z.string(),
          readByAdmin: z.boolean(),
          createdAt: z.string(),
        }),
      ),
      unread: z.number(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const where = pattern
        ? or(
            likeEscaped(schema.supportMessages.email, pattern),
            likeEscaped(schema.supportMessages.body, pattern),
            likeEscaped(schema.supportMessages.countryName, pattern),
            likeEscaped(schema.supportMessages.countryCode, pattern),
          )
        : undefined;
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.supportMessages)
        .where(where);
      const total = Number(totalRows?.n ?? 0);
      const rows = await db
        .select()
        .from(schema.supportMessages)
        .where(where)
        .orderBy(desc(schema.supportMessages.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, total));
      // #28: unread badge counts ALL unread, not just the newest 300.
      const unreadRows = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.supportMessages)
        .where(eq(schema.supportMessages.readByAdmin, 0));
      return {
        total,
        messages: rows.map((m) => ({
          id: m.id,
          userId: m.userId ?? null,
          countryCode: m.countryCode,
          countryName: m.countryName,
          email: m.email,
          body: m.body,
          readByAdmin: m.readByAdmin === 1,
          createdAt: m.createdAt.toISOString(),
        })),
        unread: Number(unreadRows[0]?.n ?? 0),
      };
    },
  }),

  adminMarkSupportRead: defineAction({
    description: "Marks one Public Support message as read in Admin → Inbox.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.supportMessages)
        .set({ readByAdmin: 1 })
        .where(eq(schema.supportMessages.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminListThreads: defineAction({
    description:
      "Admin inbox: user help threads with unread counts, pending-appeal counts and the latest message, server-paged with search (#21) so older threads stay reachable at scale.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      threads: z.array(
        z.object({
          userId: z.number(),
          userName: z.string(),
          userCode: z.string(),
          userEmail: z.string(),
          unread: z.number(),
          pending: z.number(),
          lastBody: z.string(),
          lastAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      // #28 + #21: aggregate per user in SQL — latest message id,
      // unread and pending counts — then page the THREADS (50 at a
      // time, newest activity first) with search on the user's
      // name/email/code (FTS-narrowed, #22). Counts stay exact for
      // every thread on the page; older threads are one Next away.
      const pattern = adminSearchPattern(args.search);
      const phrase = adminFtsPhrase(args.search);
      const searchWhere = pattern
        ? and(
            phrase
              ? sql`${schema.users.id} IN (SELECT rowid FROM users_fts WHERE users_fts MATCH ${phrase})`
              : undefined,
            or(
              likeEscaped(schema.users.name, pattern),
              likeEscaped(schema.users.email, pattern),
              likeEscaped(schema.users.userCode, pattern),
            ),
          )
        : undefined;
      const [totalRows] = await db
        .select({ n: sql<number>`count(distinct ${schema.messages.userId})` })
        .from(schema.messages)
        .leftJoin(schema.users, eq(schema.messages.userId, schema.users.id))
        .where(searchWhere);
      const total = Number(totalRows?.n ?? 0);
      const agg = await db
        .select({
          userId: schema.messages.userId,
          userName: schema.users.name,
          userCode: schema.users.userCode,
          userEmail: schema.users.email,
          lastId: sql<number>`max(${schema.messages.id})`,
          unread: sql<number>`sum(case when ${schema.messages.sender} = 'user' and ${schema.messages.readByAdmin} = 0 then 1 else 0 end)`,
          pending: sql<number>`sum(case when ${schema.messages.sender} = 'user' and ${schema.messages.status} = 'pending' then 1 else 0 end)`,
        })
        .from(schema.messages)
        .leftJoin(schema.users, eq(schema.messages.userId, schema.users.id))
        .where(searchWhere)
        .groupBy(schema.messages.userId)
        .orderBy(desc(sql`max(${schema.messages.id})`))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, total));
      const lastIds = agg.map((a) => Number(a.lastId));
      const msgs = lastIds.length
        ? await db
            .select({
              id: schema.messages.id,
              userId: schema.messages.userId,
              body: schema.messages.body,
              createdAt: schema.messages.createdAt,
            })
            .from(schema.messages)
            .where(inArray(schema.messages.id, lastIds))
        : [];
      const lastByUser = new Map(msgs.map((m) => [m.userId, m]));
      const byId = new Map(
        agg.map((a) => [
          a.userId,
          { name: a.userName, userCode: a.userCode, email: a.userEmail },
        ]),
      );
      const seen = new Map(
        agg
          .filter((a) => lastByUser.has(a.userId))
          .map((a) => [a.userId, lastByUser.get(a.userId)!]),
      );
      const unread = new Map(agg.map((a) => [a.userId, Number(a.unread ?? 0)]));
      const pending = new Map(agg.map((a) => [a.userId, Number(a.pending ?? 0)]));
      return {
        total,
        threads: [...seen.entries()].map(([userId, m]) => ({
          userId,
          userName: byId.get(userId)?.name ?? "User",
          userCode: byId.get(userId)?.userCode ?? "",
          userEmail: byId.get(userId)?.email ?? "",
          unread: unread.get(userId) ?? 0,
          pending: pending.get(userId) ?? 0,
          lastBody: m.body.slice(0, 140),
          lastAt: m.createdAt.toISOString(),
        })),
      };
    },
  }),

  adminGetThread: defineAction({
    description:
      "One user's full help thread for the admin; marks user messages as read. Each user message carries the Offer Token the user typed into the Help form (null for appeals sent before the field existed, and for admin replies), and userOfferToken is the sender's real Offer Token from their account — the admin panel flags a typed token that does not match it.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
    }),
    response: z.object({
      userOfferToken: z.string().nullable(),
      messages: z.array(
        z.object({
          id: z.number(),
          sender: z.enum(["user", "admin"]),
          subject: z.string(),
          body: z.string(),
          imageUrl: z.string().nullable(),
          offerToken: z.string().nullable(),
          status: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const userRows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      // #28: newest 300 (shown oldest-first) — the old oldest-300
      // hid the latest messages of a long thread from Admin.
      const rows = (
        await db
          .select()
          .from(schema.messages)
          .where(eq(schema.messages.userId, args.userId))
          .orderBy(desc(schema.messages.id))
          .limit(300)
      ).reverse();
      await db
        .update(schema.messages)
        .set({ readByAdmin: 1 })
        .where(
          and(
            eq(schema.messages.userId, args.userId),
            eq(schema.messages.sender, "user"),
          ),
        );
      return {
        userOfferToken: userRows[0]?.offerToken ?? null,
        messages: rows.map((m) => ({
          id: m.id,
          sender: m.sender,
          subject: m.subject,
          body: m.body,
          imageUrl: m.imageUrl,
          offerToken: m.offerToken ?? null,
          status: m.status,
          createdAt: m.createdAt.toISOString(),
        })),
      };
    },
  }),

  adminReply: defineAction({
    description:
      "Sends a reply from the admin to a user: it is emailed straight to the user's email from TapOne <info@tapone.store>, and also saved in the admin Inbox thread. There is no in-site Mailbox any more — the user sees only the note in Help that their reply will be sent to their email.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      body: z.string().trim().min(1).max(2000),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const userRows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = userRows[0];
      if (!user) throw new Error("That user no longer exists.");
      // Subject line for the email: the subject of the user's latest
      // appeal in this thread, if any.
      const latest = await db
        .select()
        .from(schema.messages)
        .where(
          and(
            eq(schema.messages.userId, args.userId),
            eq(schema.messages.sender, "user"),
          ),
        )
        .orderBy(desc(schema.messages.id))
        .limit(1);
      await db.insert(schema.messages).values({
        userId: args.userId,
        sender: "admin",
        subject: "",
        body: args.body,
        imageUrl: null,
        status: "approved",
        readByAdmin: 1,
        // No in-site Mailbox any more, so there is no unread state to
        // carry for this reply — it is delivered by email instead.
        readByUser: 1,
      });
      // Email the reply directly to the user — best effort: a mail
      // failure must never lose the reply itself.
      await notifyHelpReplyByEmail({
        userName: user.name,
        userEmail: user.email,
        subject: latest[0]?.subject ?? "",
        body: args.body,
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ADMIN MESSAGE TO ONE USER (owner order 2026-12-01).
  //
  // The admin picks one user in Admin → Users and types any message.
  // It goes to THAT user only, in two places at once: a bell
  // notification (kind "message", title "Message from TapOne team")
  // AND an email to the user's own email address from
  // TapOne <info@tapone.store> (subject "Message from TapOne").
  // Nobody else gets either one. No "admin" / "owner" wording reaches
  // the user anywhere — the notification title says "TapOne team",
  // the email subject says "TapOne", and both bodies are the admin's
  // exact message text. The email is best effort like the help reply
  // (sendResendEmail): a mail failure never loses the message itself,
  // which is already in the user's bell.
  adminMessageUser: defineAction({
    description:
      "Sends a message from the admin to ONE user only: a bell notification (kind \"message\", title \"Message from TapOne team\") and an email to that user's email address from TapOne <info@tapone.store>. Nobody else receives either one.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      message: z.string().trim().min(1).max(2000),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const userRows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = userRows[0];
      if (!user) throw new Error("That user no longer exists.");
      await db.insert(schema.announcements).values({
        kind: "message",
        userId: args.userId,
        title: "Message from TapOne team",
        body: args.message,
        // No target: tapping only marks it read (same as a broadcast).
        target: null,
      });
      // Email the same text to this user only — best effort: a mail
      // failure must never lose the message itself. Branded like
      // every other user email (logo + Hi {first name} + Start
      // Earning Now button); the message text itself is unchanged.
      const esc = (s: string) =>
        s
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");
      const branded = brandUserEmail({
        firstName: firstNameOf(user.name),
        bodyText: args.message,
        bodyHtml: esc(args.message).replace(/\n/g, "<br>"),
      });
      await sendResendEmail({
        to: user.email,
        subject: "Message from TapOne",
        text: branded.text,
        html: branded.html,
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminApproveHelpMessage: defineAction({
    description:
      "Approves one user help appeal after the admin has read and solved it. The user gets a bell notification (kind \"help\", target Help) saying the request was accepted and a reply was sent to their email.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      messageId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.id, args.messageId))
        .limit(1);
      const msg = rows[0];
      if (!msg) throw new Error("That message no longer exists.");
      if (msg.sender !== "user")
        throw new Error("Only a user's own appeal can be approved.");
      // Already approved: approving twice must not send the user a
      // second bell notification (same guard as adminDecideWithdrawal).
      if (msg.status === "approved")
        throw new Error("This request was already approved.");
      // Per-user bell notification, created in the SAME batch as the
      // approval (owner order 2026-11-30) — the user is told their
      // help request was accepted and a reply was sent to their
      // email, and tapping it opens Help. Only this user ever sees
      // it (getAnnouncements filters by userId). The wording assumes
      // the normal flow — the admin replies by email (adminReply)
      // and then approves; Approve itself sends no email, so an
      // approval with no reply first would tell the user a reply was
      // sent when none was. Only Accept sends this — Help has no
      // Reject action, so there is no reject notice to build.
      await db.batch([
        db
          .update(schema.messages)
          .set({ status: "approved", readByAdmin: 1 })
          .where(eq(schema.messages.id, args.messageId)),
        db.insert(schema.announcements).values({
          kind: "help",
          userId: msg.userId,
          title: "Your request accepted",
          body: "Your help request has been accepted. The TapOne team has sent a reply to your email.",
          // Tap → Help ("help"), where the thread shows Approved.
          target: "help",
        }),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------------- live chat (admin)
  //
  // The owner's Live Chat moderation view: read every message, reply as
  // "Official TapOne", block / unblock users (permanent or 1 / 7 / 30
  // days) and appoint / remove chat managers. Only the owner can
  // appoint or remove a manager.

  adminGetLiveChat: defineAction({
    description:
      "Admin Live Chat view: the newest chat messages with each sender's name, picture and role, plus every person who has chatted (or is a manager, or is blocked) with their manager / block state.",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({
      messages: z.array(chatMessageShape),
      blocked: z.array(
        z.object({
          userId: z.number(),
          expiresAt: z.string().nullable(),
        }),
      ),
      people: z.array(
        z.object({
          userId: z.number(),
          name: z.string(),
          pictureUrl: z.string().nullable(),
          isManager: z.boolean(),
          blockedUntil: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const { messages, blocked } = await loadChatMessages(db, 100);
      const blockedByUser = new Map(
        blocked.map((b) => [b.userId, b.expiresAt]),
      );
      const chatterIds = new Set(
        messages.filter((m) => m.userId > 0).map((m) => m.userId),
      );
      // #37: managers + chatters + blocked only, needed columns.
      const peopleIds = [...new Set([...chatterIds, ...blockedByUser.keys()])];
      const users = await db
        .select({
          id: schema.users.id,
          name: schema.users.name,
          pictureUrl: schema.users.pictureUrl,
          isChatManager: schema.users.isChatManager,
        })
        .from(schema.users)
        .where(
          peopleIds.length
            ? or(eq(schema.users.isChatManager, 1), inArray(schema.users.id, peopleIds))
            : eq(schema.users.isChatManager, 1),
        );
      const people = users
        .map((u) => ({
          userId: u.id,
          name: u.name,
          pictureUrl: u.pictureUrl,
          isManager: u.isChatManager === 1,
          blockedUntil: blockedByUser.get(u.id) ?? null,
        }));
      return { messages, blocked, people };
    },
  }),

  adminMarkLiveChatRead: defineAction({
    description:
      "Admin section badges (owner order 2026-12-02): marks every Live Chat message up to now as seen by the owner. The Admin → Live Chat tab calls this when it opens, so the Live Chat nav badge clears — a user/manager message sent after this call counts as unread again. The owner's own replies never counted in the first place.",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({ ok: z.literal(true), lastReadId: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const newest = await db
        .select({ id: schema.chatMessages.id })
        .from(schema.chatMessages)
        .orderBy(desc(schema.chatMessages.id))
        .limit(1);
      const lastReadId = newest[0]?.id ?? 0;
      await db
        .insert(schema.settings)
        .values({ key: "admin_livechat_last_read_id", value: String(lastReadId) })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: String(lastReadId) },
        });
      ctx.invalidateQueries();
      return { ok: true as const, lastReadId };
    },
  }),

  adminSendChatMessage: defineAction({
    description:
      "The owner replies in Live Chat from the Admin panel. Every user sees it as Official TapOne with a verified tick.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      body: z.string().trim().min(1).max(1000),
    }),
    response: z.object({ ok: z.literal(true), id: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; id: number }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.chatMessages)
        .values({ userId: -1, role: "owner", body: args.body })
        .returning({ id: schema.chatMessages.id });
      ctx.invalidateQueries();
      return { ok: true, id: inserted[0]?.id ?? 0 };
    },
  }),

  adminBlockChatUser: defineAction({
    description:
      "The owner blocks a user from sending messages in Live Chat (the user can still read). days 1 / 7 / 30 = timed block; omitted = permanent.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      days: z.number().int().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await blockChatUser(db, args.userId, -1, args.days);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminUnblockChatUser: defineAction({
    description:
      "The owner unblocks a user in Live Chat so they can send messages again.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.chatBlocks)
        .where(eq(schema.chatBlocks.userId, args.userId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminDeleteChatMessage: defineAction({
    description:
      "The owner deletes one Live Chat message from the Admin panel. The message is removed for every user — nobody sees it afterwards.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      messageId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.chatMessages)
        .where(eq(schema.chatMessages.id, args.messageId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminSetChatManager: defineAction({
    description:
      "The owner appoints or removes a chat manager. A manager's messages carry a Manager tick and a manager can also block / unblock chat users. Only the owner can do this.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      isManager: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const target = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      if (!target[0]) throw new Error("That user no longer exists.");
      await db
        .update(schema.users)
        .set({ isChatManager: args.isManager ? 1 : 0 })
        .where(eq(schema.users.id, args.userId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminListPostbacks: defineAction({
    description: "Recent offerwall postback log: network, user, payout, credited amount and status.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      postbacks: z.array(
        z.object({
          id: z.number(),
          txnId: z.string(),
          network: z.string(),
          userCode: z.string().nullable(),
          userName: z.string().nullable(),
          payout: z.number(),
          creditedCents: z.number(),
          // What a manual credit would pay by default: the user
          // share of the payout, same maths as applyRewardCredit.
          suggestedCents: z.number(),
          status: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const where = pattern
        ? or(
            likeEscaped(schema.postbacks.network, pattern),
            likeEscaped(schema.postbacks.txnId, pattern),
            likeEscaped(schema.postbacks.status, pattern),
            likeEscaped(schema.users.name, pattern),
            likeEscaped(schema.users.email, pattern),
            likeEscaped(schema.users.userCode, pattern),
          )
        : undefined;
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.postbacks)
        .leftJoin(schema.users, eq(schema.postbacks.userId, schema.users.id))
        .where(where);
      const rows = await db
        .select({
          p: schema.postbacks,
          code: schema.users.userCode,
          name: schema.users.name,
        })
        .from(schema.postbacks)
        .leftJoin(schema.users, eq(schema.postbacks.userId, schema.users.id))
        .where(where)
        .orderBy(desc(schema.postbacks.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, Number(totalRows?.n ?? 0)));
      const settings = await getSettings(db);
      const sharePct = settingInt(settings, "user_share_pct") || 70;
      return {
        total: Number(totalRows?.n ?? 0),
        postbacks: rows.map((r) => ({
          id: r.p.id,
          txnId: r.p.txnId,
          network: r.p.network,
          userCode: r.code ?? null,
          userName: r.name ?? null,
          payout: r.p.payout,
          creditedCents: r.p.creditedCents,
          suggestedCents: Math.max(
            0,
            Math.round(r.p.payout * 100 * (sharePct / 100)),
          ),
          status: r.p.status,
          createdAt: r.p.createdAt.toISOString(),
        })),
      };
    },
  }),

  adminMarkPostbacksReviewed: defineAction({
    description:
      "Admin section badges (owner order 2026-12-02): marks every postback up to now as reviewed by the owner. The Admin → Postbacks tab calls this when it opens, so the Postbacks nav badge (unreviewed \"unknown_user\" postbacks — conversions that arrived but matched no user, so nothing was credited) clears — an \"unknown_user\" postback arriving after this call counts again.",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({ ok: z.literal(true), lastReviewedId: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const newest = await db
        .select({ id: schema.postbacks.id })
        .from(schema.postbacks)
        .orderBy(desc(schema.postbacks.id))
        .limit(1);
      const lastReviewedId = newest[0]?.id ?? 0;
      await db
        .insert(schema.settings)
        .values({ key: "admin_postbacks_last_reviewed_id", value: String(lastReviewedId) })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: String(lastReviewedId) },
        });
      ctx.invalidateQueries();
      return { ok: true as const, lastReviewedId };
    },
  }),

  adminGetManualCreditUser: defineAction({
    description:
      "Admin read-only lookup for the manual-credit confirm step (audit fix #19): resolves the typed user code / Offer Token / email to the actual account — name, user code and email — so the owner sees WHO will receive the money before confirming, instead of only the text he typed (a typo could land on another real user's email). Moves no money; not audit-logged (adminGet* read-only).",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userRef: z.string().trim().min(1).max(200),
    }),
    response: z.object({
      userId: z.number(),
      userName: z.string(),
      userCode: z.string(),
      email: z.string(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const user = await resolveManualCreditUser(db, args.userRef);
      if (!user)
        throw new Error("No user found with that code, Offer Token or email.");
      return {
        userId: user.id,
        userName: user.name,
        userCode: user.userCode,
        email: user.email,
      };
    },
  }),

  adminManualCreditPostback: defineAction({
    description:
      "Admin manually credits a postback that matched no user (status unknown_user — nothing was paid): the owner names the user (user code, Offer Token or email) and the amount, confirms in Admin → Postbacks, and the money lands like a normal offer credit — balance + lifetime, ledger row, level-ups and weekly check-in included. The row flips unknown_user → credited with a guarded update, so a double click / two Admin tabs can never credit it twice. Recorded in the Admin Audit Log like every Admin change.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      postbackId: z.number().int().positive(),
      userRef: z.string().trim().min(1).max(200),
      amountCents: z.number().int().positive().max(10_000_000),
      // Audit fix #19: the user the owner saw on the confirm step.
      // If the ref now resolves to anyone else, refuse — the money
      // must go to the person whose name/email was confirmed.
      expectedUserId: z.number().int().positive().optional(),
      reason: z.string().trim().max(200).default(""),
    }),
    response: z.object({
      ok: z.literal(true),
      creditedCents: z.number(),
      userCode: z.string(),
      userName: z.string(),
      balanceCents: z.number(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.postbacks)
        .where(eq(schema.postbacks.id, args.postbackId))
        .limit(1);
      const postback = rows[0];
      if (!postback) throw new Error("That postback no longer exists.");
      if (postback.status === "credited")
        throw new Error("This postback was already credited.");
      if (postback.status === "reversed")
        throw new Error("This postback was reversed — it cannot be credited again.");
      if (postback.status !== "unknown_user" && postback.status !== "held")
        throw new Error(`This postback cannot be credited (status: ${postback.status}).`);

      // The owner names the user by user code, Offer Token or email.
      const user = await resolveManualCreditUser(db, args.userRef);
      if (!user)
        throw new Error("No user found with that code, Offer Token or email.");
      if (args.expectedUserId !== undefined && user.id !== args.expectedUserId)
        throw new Error(
          "That code/email now belongs to a different user than the one shown on the confirm step. Nothing was credited — check the user and try again.",
        );
      // #48: held money stays held while the account is blocked or
      // unverified — unblock/verify first, then credit manually.
      if (!canReceiveMoney(user))
        throw new Error(
          user.blocked === 1
            ? "That user is blocked, so this cannot be credited yet. Unblock the user first, then credit it. Nothing was credited."
            : "That user has not verified their email yet, so this cannot be credited. Nothing was credited.",
        );
      // Audit fix #10 + fresh audit #36: the manual amount is bound
      // to what the partner actually paid for this postback — never
      // more than the full payout, however the Admin form is filled
      // in. A zero/negative payout means the partner paid nothing
      // (or sent no amount), so NO positive manual credit is allowed
      // on this row at all — before, the cap only applied when
      // payout > 0 and a $0-payout held row could be credited up to
      // the action maximum. If the owner deliberately wants to give
      // money unrelated to this postback, Admin → Users balance
      // adjustment is the tool for that, not manual credit.
      const payoutCents = Math.round(postback.payout * 100);
      if (payoutCents <= 0)
        throw new Error(
          "This postback paid $0.00, so it cannot be manually credited. Nothing was credited.",
        );
      if (args.amountCents > payoutCents)
        throw new Error(
          `That is more than this postback paid ($${(payoutCents / 100).toFixed(2)}). Credit at most the payout.`,
        );

      const note =
        `Manual credit by Admin (${postback.network || "Partner"} ${postback.txnId})` +
        (args.reason ? ` — ${args.reason}` : "");
      // Audit fix #10 (crash atomicity): the guarded claim, the
      // balance/lifetime credit and the History row commit in ONE
      // db.batch transaction, chained on changes()=1 so the money
      // only moves when THIS call won the claim. Before, the claim
      // committed first and a crash before the credit left the row
      // marked credited with no money paid — and no retry possible.
      const nowMs = Date.now();
      const results = await db.batch([
        db
          .update(schema.postbacks)
          .set({
            status: "credited",
            userId: user.id,
            creditedCents: args.amountCents,
          })
          .where(
            and(
              eq(schema.postbacks.id, postback.id),
              eq(schema.postbacks.status, postback.status),
            ),
          )
          .returning({ id: schema.postbacks.id }),
        db
          .update(schema.users)
          .set({
            balanceCents: sql`${schema.users.balanceCents} + ${args.amountCents}`,
            totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${args.amountCents}`,
          })
          .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
        db.insert(schema.transactions).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              userId: sql<number>`${user.id}`.as("user_id"),
              kind: sql<"offer_credit">`'offer_credit'`.as("kind"),
              amountCents: sql<number>`${args.amountCents}`.as("amount_cents"),
              note: sql<string>`${note}`.as("note"),
              refId: sql<number | null>`${postback.id}`.as("ref_id"),
              createdAt: sql<Date>`${nowMs}`.as("created_at"),
            })
            .from(schema.users)
            .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
        ),
      ]);
      if (!(results[0] as { id: number }[] | undefined)?.[0])
        throw new Error("This postback was already credited.");
      await checkLevelUps(db, user.id);
      await syncWeeklyCheckin(db, user.id);
      const fresh = await db
        .select({ balanceCents: schema.users.balanceCents })
        .from(schema.users)
        .where(eq(schema.users.id, user.id))
        .limit(1);
      ctx.invalidateQueries();
      return {
        ok: true as const,
        creditedCents: args.amountCents,
        userCode: user.userCode,
        userName: user.name,
        balanceCents: fresh[0]?.balanceCents ?? user.balanceCents + args.amountCents,
      };
    },
  }),

  adminReversePostback: defineAction({
    description:
      "Admin manually reverses a credited postback (Admin → Postbacks, confirm first): the credited amount is taken back from the user's balance and lifetime earnings, capped at what the user still holds — the balance never goes below $0.00 and any shortfall (already withdrawn) is reported back, not chased. The row flips credited → reversed with a guarded update, so a double click can never deduct twice; a negative ledger row records it for the user, and the Admin Audit Log records who did it. A reversed postback cannot be credited again.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      postbackId: z.number().int().positive(),
      reason: z.string().trim().max(200).default(""),
    }),
    response: z.object({
      ok: z.literal(true),
      deductedCents: z.number(),
      creditedCents: z.number(),
      shortfallCents: z.number(),
      userCode: z.string().nullable(),
      balanceCents: z.number(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.postbacks)
        .where(eq(schema.postbacks.id, args.postbackId))
        .limit(1);
      const postback = rows[0];
      if (!postback) throw new Error("That postback no longer exists.");
      if (postback.status === "reversed")
        throw new Error("This postback was already reversed.");
      if (postback.status !== "credited" || postback.creditedCents <= 0)
        throw new Error("Only a credited postback can be reversed.");
      if (postback.userId == null)
        throw new Error("This postback has no user to take the money back from.");
      const userRows = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, postback.userId))
        .limit(1);
      const user = userRows[0];
      if (!user) throw new Error("That user no longer exists.");

      const deductCents = Math.min(postback.creditedCents, user.balanceCents);
      const note =
        `Manual reversal by Admin (${postback.network || "Partner"} ${postback.txnId})` +
        (args.reason ? ` — ${args.reason}` : "");
      // Audit fix #10 (crash atomicity): claim flip, deduction and
      // History row in ONE batch, chained on changes()=1 — a crash
      // can no longer leave the row marked reversed with nothing
      // deducted (or deducted with no record).
      const nowMs = Date.now();
      const results = await db.batch([
        db
          .update(schema.postbacks)
          .set({ status: "reversed" })
          .where(
            and(
              eq(schema.postbacks.id, postback.id),
              eq(schema.postbacks.status, "credited"),
            ),
          )
          .returning({ id: schema.postbacks.id }),
        db
          .update(schema.users)
          .set({
            balanceCents: sql`max(0, ${schema.users.balanceCents} - ${deductCents})`,
            totalEarnedCents: sql`max(0, ${schema.users.totalEarnedCents} - ${deductCents})`,
          })
          .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
        db.insert(schema.transactions).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              userId: sql<number>`${user.id}`.as("user_id"),
              kind: sql<"admin_adjust">`'admin_adjust'`.as("kind"),
              amountCents: sql<number>`${-deductCents}`.as("amount_cents"),
              note: sql<string>`${note}`.as("note"),
              refId: sql<number | null>`${postback.id}`.as("ref_id"),
              createdAt: sql<Date>`${nowMs}`.as("created_at"),
            })
            .from(schema.users)
            .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
        ),
      ]);
      if (!(results[0] as { id: number }[] | undefined)?.[0])
        throw new Error("This postback was already reversed.");
      await checkLevelUps(db, user.id);
      const fresh = await db
        .select({ balanceCents: schema.users.balanceCents })
        .from(schema.users)
        .where(eq(schema.users.id, user.id))
        .limit(1);
      ctx.invalidateQueries();
      return {
        ok: true as const,
        deductedCents: deductCents,
        creditedCents: postback.creditedCents,
        shortfallCents: postback.creditedCents - deductCents,
        userCode: user.userCode,
        balanceCents: fresh[0]?.balanceCents ?? Math.max(0, user.balanceCents - deductCents),
      };
    },
  }),

  adminListPartnerCallbacks: defineAction({
    description:
      "All owner-configured partner callbacks (Admin → Partner Callbacks): each partner's callback key, the parameter names it sends for user ID / transaction ID / payout, and its authentication method. Secret values are never returned — only whether one is set.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      // #21: server-paged + search.
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      partners: z.array(partnerCallbackShape),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const where = pattern
        ? or(
            likeEscaped(schema.partnerCallbacks.name, pattern),
            likeEscaped(schema.partnerCallbacks.key, pattern),
          )
        : undefined;
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.partnerCallbacks)
        .where(where);
      const total = Number(totalRows?.n ?? 0);
      const rows = await db
        .select()
        .from(schema.partnerCallbacks)
        .where(where)
        .orderBy(schema.partnerCallbacks.id)
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, total));
      return { total, partners: rows.map(publicPartnerCallback) };
    },
  }),

  adminUpsertPartnerCallback: defineAction({
    description:
      "Adds or edits a partner callback config: partner name + callback key, which parameters carry the user ID, transaction ID and payout (and whether the payout is in cents, and how many payout units make $1), and how callbacks are authenticated — a shared secret parameter or an HMAC-SHA1 / HMAC-SHA256 signature (a secret check is always required) — with the secret value and, for HMAC partners, which signature format they use (sorted name=value pairs, the user:transaction:amount colon format, or a custom template). Saved configs take effect on the very next callback; no redeploy. Leaving the secret blank while editing keeps the stored one.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive().optional(),
      key: z
        .string()
        .trim()
        .toLowerCase()
        .regex(
          /^[a-z0-9][a-z0-9-]{1,39}$/,
          "Callback key must be 2–40 characters: lowercase letters, numbers and dashes.",
        ),
      name: z.string().trim().min(1).max(80),
      userParam: z.string().trim().min(1).max(60),
      txnParam: z.string().trim().min(1).max(60),
      payoutParam: z.string().trim().min(1).max(60),
      payoutInCents: z.boolean().default(false),
      // How many payout units make $1 (1 = the payout already arrives
      // in dollars; e.g. 1000 for a partner whose wall prices in 1000
      // units per $1). Applied after the cents conversion.
      payoutDivisor: z.number().min(1).max(1000000).default(1),
      // Which string an HMAC partner signs: the sorted name=value pairs
      // ("params") or "{user}:{txn}:{payout}" ("colon").
      // Only used for HMAC auth methods.
      sigFormat: z.enum(["params", "colon", "custom"]).default("params"),
      // Admin-typed template for sigFormat "custom" (see
      // resolveSigTemplate); ignored for every other format.
      sigTemplate: z.string().trim().max(200).default(""),
      // Status handling: the parameter carrying the conversion
      // status, and the one value that credits.
      statusParam: z.string().trim().max(60).default(""),
      statusCreditValue: z.string().trim().max(60).default("1"),
      // Strong auth (audit #7): "none" is no longer saveable — every
      // partner must prove its callbacks with a secret or signature.
      authMethod: z
        .enum(["secret", "hmac_sha1", "hmac_sha256"])
        .default("hmac_sha256"),
      secretParam: z.string().trim().max(60).default(""),
      // Blank while editing = keep the stored secret; on a new partner
      // with an auth method chosen, a secret is required.
      secret: z.string().trim().max(300).optional(),
      // Wall-link signing salt (blank while editing = keep the
      // stored salt, like the secret) and the query parameter its
      // signature is sent in.
      linkHashSalt: z.string().trim().max(300).optional(),
      linkHashParam: z.string().trim().max(60).default("hash"),
      active: z.boolean().default(true),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      if (args.key === "theoremreach")
        throw new Error(
          '"theoremreach" is reserved for the built-in TheoremReach callback. Pick a different key.',
        );
      if (
        args.userParam === args.txnParam ||
        args.userParam === args.payoutParam ||
        args.txnParam === args.payoutParam
      )
        throw new Error(
          "User ID, transaction ID and payout must be three different parameter names.",
        );
      if (!args.secretParam)
        throw new Error(
          "Name the parameter that will carry the secret / signature.",
        );
      if (
        args.secretParam === args.userParam ||
        args.secretParam === args.txnParam ||
        args.secretParam === args.payoutParam
      )
        throw new Error(
          "The secret / signature parameter must be its own parameter name.",
        );
      // Fresh audit #50: a plain secret travels in every callback
      // URL and is replayable if captured, so it must be long.
      // An HMAC secret never travels; 8+ stays the floor there.
      const minSecretLength = args.authMethod === "secret" ? 16 : 8;
      if (
        args.secret !== undefined &&
        args.secret !== "" &&
        args.secret.length < minSecretLength
      )
        throw new Error(
          `The partner's secret must be at least ${minSecretLength} characters${args.authMethod === "secret" ? " for the plain-secret method (it travels in the callback address — HMAC is stronger)" : ""}.`,
        );
      // A "custom" format needs a usable template, and the status
      // parameter — when one is named — must be its own parameter
      // name, like the secret parameter above.
      if (args.authMethod !== "secret" && args.sigFormat === "custom") {
        const templateError = sigTemplateError(
          args.sigTemplate,
          [args.userParam, args.txnParam, args.payoutParam, args.statusParam],
          {
            user: args.userParam,
            tx: args.txnParam,
            amount: args.payoutParam,
            status: args.statusParam || undefined,
          },
        );
        if (templateError) throw new Error(templateError);
      }
      if (
        args.authMethod !== "secret" &&
        args.sigFormat === "colon" &&
        args.statusParam
      )
        throw new Error(
          "The user:transaction:amount signature does not cover a status parameter — use the parameters or custom format for a partner that sends a status.",
        );
      if (
        args.statusParam &&
        (args.statusParam === args.userParam ||
          args.statusParam === args.txnParam ||
          args.statusParam === args.payoutParam ||
          args.statusParam === args.secretParam)
      )
        throw new Error(
          "The status parameter must be its own parameter name.",
        );
      // The key is the partner's callback address — it must be unique.
      const sameKey = await db
        .select()
        .from(schema.partnerCallbacks)
        .where(eq(schema.partnerCallbacks.key, args.key))
        .limit(1);
      if (sameKey[0] && sameKey[0].id !== args.id)
        throw new Error(
          `Another partner already uses the callback key "${args.key}". Pick a different one.`,
        );

      const base = {
        key: args.key,
        name: args.name,
        userParam: args.userParam,
        txnParam: args.txnParam,
        payoutParam: args.payoutParam,
        payoutInCents: args.payoutInCents ? 1 : 0,
        sigFormat: args.sigFormat,
        sigTemplate: args.sigTemplate,
        statusParam: args.statusParam,
        statusCreditValue: args.statusCreditValue || "1",
        linkHashParam: args.linkHashParam || "hash",
        payoutDivisor: args.payoutDivisor,
        authMethod: args.authMethod,
        secretParam: args.secretParam,
        active: args.active ? 1 : 0,
      };

      if (args.id) {
        const rows = await db
          .select()
          .from(schema.partnerCallbacks)
          .where(eq(schema.partnerCallbacks.id, args.id))
          .limit(1);
        const row = rows[0];
        if (!row) throw new Error("That partner no longer exists.");
        const secret =
          args.secret !== undefined && args.secret !== ""
            ? args.secret
            : row.secret;
        const linkHashSalt =
          args.linkHashSalt !== undefined && args.linkHashSalt !== ""
            ? args.linkHashSalt
            : row.linkHashSalt;
        if (!secret)
          throw new Error(
            "Type the partner's secret — this authentication method needs one.",
          );
        if (secret.length < minSecretLength)
          throw new Error(
            `Type a new secret of at least ${minSecretLength} characters — the saved one is too short.`,
          );
        await db
          .update(schema.partnerCallbacks)
          .set({
            ...base,
            secret,
            linkHashSalt,
          })
          .where(eq(schema.partnerCallbacks.id, args.id));
        ctx.invalidateQueries();
        return { id: args.id };
      }

      const secret = args.secret ?? "";
      if (!secret)
        throw new Error(
          "Type the partner's secret — this authentication method needs one.",
        );
      const inserted = await db
        .insert(schema.partnerCallbacks)
        .values({ ...base, secret, linkHashSalt: args.linkHashSalt ?? "" })
        .returning({ id: schema.partnerCallbacks.id });
      const row = inserted[0];
      if (!row) throw new Error("The partner could not be saved.");
      ctx.invalidateQueries();
      return { id: row.id };
    },
  }),

  adminSetPartnerCallbackActive: defineAction({
    description:
      "Switches a partner callback on or off. While off, that partner's callbacks are refused and nothing is credited; the config itself is kept.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
      active: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const switched = await db
        .update(schema.partnerCallbacks)
        .set({ active: args.active ? 1 : 0 })
        .where(eq(schema.partnerCallbacks.id, args.id))
        .returning({ id: schema.partnerCallbacks.id });
      if (!switched[0]) throw new Error("That partner callback no longer exists — refresh and try again.");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminRemovePartnerCallback: defineAction({
    description:
      "Removes a partner callback config for good. Past credits from that partner stay in the postback log and users' history — only the callback address stops working.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const deleted = await db
        .delete(schema.partnerCallbacks)
        .where(eq(schema.partnerCallbacks.id, args.id))
        .returning({ id: schema.partnerCallbacks.id });
      if (!deleted[0]) throw new Error("That partner callback no longer exists — refresh and try again.");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminGetUserStats: defineAction({
    description:
      "Admin Challenge stats per user: completed challenges, completed surveys (from credited postbacks), check-ins, referrals and total earnings for every user.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(100),
    }),
    response: z.object({
      totals: z.object({
        users: z.number(),
        challenges: z.number(),
        surveys: z.number(),
        checkins: z.number(),
        earnedCents: z.number(),
      }),
      users: z.array(
        z.object({
          userId: z.number(),
          userCode: z.string(),
          name: z.string(),
          email: z.string(),
          flagEmoji: z.string().nullable(),
          countryName: z.string().nullable(),
          challengesCompleted: z.number(),
          surveysCompleted: z.number(),
          offersCompleted: z.number(),
          checkins: z.number(),
          checkinCents: z.number(),
          referrals: z.number(),
          totalEarnedCents: z.number(),
          balanceCents: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const allUsers = await db
        .select()
        .from(schema.users)
        .orderBy(desc(schema.users.totalEarnedCents))
        .limit(args.limit);
      // #37: aggregates only for the listed top users — never
      // 10,000 postbacks/check-ins or the whole users table.
      const topIds = allUsers.map((u) => u.id);
      const offersByUser = new Map<number, number>();
      const surveysByUser = new Map<number, number>();
      const checkinsByUser = new Map<number, { count: number; cents: number }>();
      const referralCounts = new Map<number, number>();
      if (topIds.length > 0) {
        const pbAgg = await db
          .select({
            userId: schema.postbacks.userId,
            network: schema.postbacks.network,
            n: sql<number>`count(*)`,
          })
          .from(schema.postbacks)
          .where(
            and(
              eq(schema.postbacks.status, "credited"),
              inArray(schema.postbacks.userId, topIds),
            ),
          )
          .groupBy(schema.postbacks.userId, schema.postbacks.network);
        for (const pb of pbAgg) {
          if (pb.userId == null) continue;
          offersByUser.set(pb.userId, (offersByUser.get(pb.userId) ?? 0) + Number(pb.n ?? 0));
          if (isSurveyNetwork(pb.network))
            surveysByUser.set(pb.userId, (surveysByUser.get(pb.userId) ?? 0) + Number(pb.n ?? 0));
        }
        const ciAgg = await db
          .select({
            userId: schema.checkins.userId,
            count: sql<number>`count(*)`,
            cents: sql<number>`coalesce(sum(${schema.checkins.amountCents}), 0)`,
          })
          .from(schema.checkins)
          .where(inArray(schema.checkins.userId, topIds))
          .groupBy(schema.checkins.userId);
        for (const c of ciAgg)
          checkinsByUser.set(c.userId, { count: Number(c.count ?? 0), cents: Number(c.cents ?? 0) });
        const refAgg = await db
          .select({
            referredById: schema.users.referredById,
            n: sql<number>`count(*)`,
          })
          .from(schema.users)
          .where(inArray(schema.users.referredById, topIds))
          .groupBy(schema.users.referredById);
        for (const r of refAgg)
          if (r.referredById != null) referralCounts.set(r.referredById, Number(r.n ?? 0));
      }
      const users = allUsers.map((u) => {
        const offers = offersByUser.get(u.id) ?? 0;
        const surveys = surveysByUser.get(u.id) ?? 0;
        const ci = checkinsByUser.get(u.id) ?? { count: 0, cents: 0 };
        return {
          userId: u.id,
          userCode: u.userCode,
          name: u.name,
          email: u.email,
          flagEmoji: u.flagEmoji ?? null,
          countryName: u.countryName ?? null,
          challengesCompleted: offers - surveys,
          surveysCompleted: surveys,
          offersCompleted: offers,
          checkins: ci.count,
          checkinCents: ci.cents,
          referrals: referralCounts.get(u.id) ?? 0,
          totalEarnedCents: u.totalEarnedCents,
          balanceCents: u.balanceCents,
        };
      });
      return {
        totals: {
          users: users.length,
          challenges: users.reduce((s, u) => s + u.challengesCompleted, 0),
          surveys: users.reduce((s, u) => s + u.surveysCompleted, 0),
          checkins: users.reduce((s, u) => s + u.checkins, 0),
          earnedCents: users.reduce((s, u) => s + u.totalEarnedCents, 0),
        },
        users,
      };
    },
  }),

  adminListBannedCountries: defineAction({
    description:
      "Lists banned countries (no new accounts can be created from them) plus countries seen from existing users, so the owner can ban or unban any country. Both lists server-paged with one search (#21); per-country user counts are a SQL aggregate (#22), never a whole-users load. bannedCodes always carries every banned code so the quick-ban picker stays exact.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      bannedOffset: z.number().int().nonnegative().default(0),
      knownOffset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      bannedTotal: z.number(),
      knownTotal: z.number(),
      bannedCodes: z.array(z.string()),
      banned: z.array(
        z.object({
          id: z.number(),
          countryCode: z.string(),
          countryName: z.string(),
          flagEmoji: z.string().nullable(),
          createdAt: z.string(),
        }),
      ),
      knownCountries: z.array(
        z.object({
          countryCode: z.string(),
          countryName: z.string(),
          flagEmoji: z.string().nullable(),
          userCount: z.number(),
          banned: z.boolean(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const bannedWhere = pattern
        ? or(
            likeEscaped(schema.bannedCountries.countryName, pattern),
            likeEscaped(schema.bannedCountries.countryCode, pattern),
          )
        : undefined;
      const [bannedTotalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.bannedCountries)
        .where(bannedWhere);
      const bannedTotal = Number(bannedTotalRows?.n ?? 0);
      const bannedRows = await db
        .select()
        .from(schema.bannedCountries)
        .where(bannedWhere)
        .orderBy(schema.bannedCountries.countryName)
        .limit(args.limit)
        .offset(clampedAdminOffset(args.bannedOffset, args.limit, bannedTotal));
      // Every banned code (country count is naturally bounded) for
      // the picker + known-list flags, whichever page is showing.
      const allBanned = await db
        .select({
          countryCode: schema.bannedCountries.countryCode,
          countryName: schema.bannedCountries.countryName,
          flagEmoji: schema.bannedCountries.flagEmoji,
        })
        .from(schema.bannedCountries);
      const bannedSet = new Set(allBanned.map((b) => b.countryCode.toUpperCase()));
      // Verified-only per-country counts (owner order 2026-12-02) as
      // one SQL aggregate (#22): the old code loaded EVERY verified
      // user row into memory to count countries.
      const countryAgg = await db
        .select({
          code: sql<string>`upper(${schema.users.countryCode})`,
          name: sql<string | null>`max(${schema.users.countryName})`,
          flag: sql<string | null>`max(${schema.users.flagEmoji})`,
          n: sql<number>`count(*)`,
        })
        .from(schema.users)
        .where(
          and(
            eq(schema.users.emailVerified, 1),
            isNotNull(schema.users.countryCode),
            ne(schema.users.countryCode, ""),
            pattern
              ? or(
                  likeEscaped(schema.users.countryName, pattern),
                  likeEscaped(schema.users.countryCode, pattern),
                )
              : undefined,
          ),
        )
        .groupBy(sql`upper(${schema.users.countryCode})`);
      const map = new Map<
        string,
        { countryCode: string; countryName: string; flagEmoji: string | null; userCount: number }
      >();
      for (const r of countryAgg) {
        if (!r.code) continue;
        map.set(r.code, {
          countryCode: r.code,
          countryName: r.name ?? r.code,
          flagEmoji: r.flag ?? flagFromCountryCode(r.code),
          userCount: Number(r.n),
        });
      }
      // Also surface banned countries that have no users yet (search
      // applies to them too).
      const q = args.search.trim().toLowerCase();
      for (const b of allBanned) {
        const code = b.countryCode.toUpperCase();
        if (map.has(code)) continue;
        if (
          q &&
          !b.countryName.toLowerCase().includes(q) &&
          !code.toLowerCase().includes(q)
        )
          continue;
        map.set(code, {
          countryCode: code,
          countryName: b.countryName || code,
          flagEmoji: b.flagEmoji ?? flagFromCountryCode(code),
          userCount: 0,
        });
      }
      const knownAll = [...map.values()]
        .sort((a, b) => a.countryName.localeCompare(b.countryName))
        .map((k) => ({ ...k, banned: bannedSet.has(k.countryCode) }));
      const knownOffset = clampedAdminOffset(
        args.knownOffset,
        args.limit,
        knownAll.length,
      );
      return {
        bannedTotal,
        knownTotal: knownAll.length,
        bannedCodes: [...bannedSet],
        banned: bannedRows.map((b) => ({
          id: b.id,
          countryCode: b.countryCode,
          countryName: b.countryName,
          flagEmoji: b.flagEmoji ?? null,
          createdAt: b.createdAt.toISOString(),
        })),
        knownCountries: knownAll.slice(knownOffset, knownOffset + args.limit),
      };
    },
  }),

  adminBanCountry: defineAction({
    description:
      "Bans a country: stored on the server, so no new account can be created from that country until it is unbanned.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      countryCode: z.string().trim().min(2).max(2),
      countryName: z.string().trim().max(120).default(""),
      flagEmoji: z.string().trim().max(16).optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const code = args.countryCode.toUpperCase();
      const flag = args.flagEmoji?.trim() ? args.flagEmoji.trim() : flagFromCountryCode(code);
      const existing = await findBannedCountry(db, code);
      if (!existing) {
        await db.insert(schema.bannedCountries).values({
          countryCode: code,
          countryName: args.countryName.trim() || code,
          flagEmoji: flag,
        });
      } else if (args.countryName.trim()) {
        await db
          .update(schema.bannedCountries)
          .set({ countryName: args.countryName.trim(), flagEmoji: flag ?? existing.flagEmoji })
          .where(eq(schema.bannedCountries.id, existing.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminUnbanCountry: defineAction({
    description:
      "Unbans a country: signups from that country work again immediately.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      countryCode: z.string().trim().min(2).max(2),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.bannedCountries)
        .where(eq(schema.bannedCountries.countryCode, args.countryCode.toUpperCase()));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminListNotifications: defineAction({
    description:
      "Admin notifications inbox: every new registration with the user's name, email, country, flag and IP, newest first. Server-paged with search (audit #18) so older notifications stay reachable; unreadCount is always the global unread total.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(100),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      unreadCount: z.number(),
      total: z.number(),
      notifications: z.array(
        z.object({
          id: z.number(),
          type: z.string(),
          userId: z.number().nullable(),
          userName: z.string(),
          userEmail: z.string(),
          userCode: z.string(),
          countryCode: z.string().nullable(),
          countryName: z.string().nullable(),
          flagEmoji: z.string().nullable(),
          ip: z.string().nullable(),
          read: z.boolean(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const where = pattern
        ? or(
            likeEscaped(schema.adminNotifications.userName, pattern),
            likeEscaped(schema.adminNotifications.userEmail, pattern),
            likeEscaped(schema.adminNotifications.userCode, pattern),
            likeEscaped(schema.adminNotifications.countryName, pattern),
            likeEscaped(schema.adminNotifications.countryCode, pattern),
            likeEscaped(schema.adminNotifications.ip, pattern),
            likeEscaped(schema.adminNotifications.type, pattern),
          )
        : undefined;
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.adminNotifications)
        .where(where);
      const total = Number(totalRows?.n ?? 0);
      const rows = await db
        .select()
        .from(schema.adminNotifications)
        .where(where)
        .orderBy(desc(schema.adminNotifications.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, total));
      const [unreadAgg] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.adminNotifications)
        .where(eq(schema.adminNotifications.read, 0));
      return {
        unreadCount: Number(unreadAgg?.n ?? 0),
        total,
        notifications: rows.map((n) => ({
          id: n.id,
          type: n.type,
          userId: n.userId ?? null,
          userName: n.userName,
          userEmail: n.userEmail,
          userCode: n.userCode,
          countryCode: n.countryCode ?? null,
          countryName: n.countryName ?? null,
          flagEmoji: n.flagEmoji ?? null,
          ip: n.ip ?? null,
          read: n.read === 1,
          createdAt: n.createdAt.toISOString(),
        })),
      };
    },
  }),

  adminMarkNotificationsRead: defineAction({
    description: "Marks admin notifications as read — one notification, or all when no id is given.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      notificationId: z.number().int().positive().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      if (args.notificationId) {
        await db
          .update(schema.adminNotifications)
          .set({ read: 1 })
          .where(eq(schema.adminNotifications.id, args.notificationId));
      } else {
        await db.update(schema.adminNotifications).set({ read: 1 });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ------------------------------------------------- announcements (broadcast)
  //
  // Owner broadcasts: one row reaches EVERY user in the notification
  // bell — no code change or redeploy to post one. kind is
  // "announcement" (news) or "event" (an upcoming event). Read state is
  // per user (announcement_reads), so the bell badge counts only what
  // this user has not seen yet.

  getAnnouncements: defineAction({
    description:
      "All owner announcements/events for the signed-in user, newest first, with per-user read state and the unread count for the bell badge.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      announcements: z.array(
        z.object({
          id: z.number(),
          // "contest" added for auto-settle winner notices (kind
          // "contest", target "contest" / "affiliate-contest") — the
          // bell would otherwise fail response validation on a
          // contest prize row and show nothing at all. "help" added
          // the same way for help-request accepted notices (kind
          // "help", target "help") — without it the bell would fail
          // validation on a help row and show nothing at all.
          // "message" added the same way for admin-to-one-user
          // messages (kind "message", no target) — without it the
          // bell would fail validation on a message row and show
          // nothing at all.
          kind: z.enum(["announcement", "event", "withdrawal", "contest", "help", "message", "face_verification"]),
          title: z.string(),
          body: z.string(),
          // Deep-link target: the dashboard tab id the bell opens on
          // tap ("contact" = Redeem Code, "withdraw" = Withdraw), or
          // null when the notification has no destination.
          target: z.string().nullable(),
          createdAt: z.string(),
          read: z.boolean(),
        }),
      ),
      unreadCount: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      // Broadcasts (userId null) plus this user's own notifications.
      // Another user's withdraw notice never reaches this user.
      const rows = await db
        .select()
        .from(schema.announcements)
        .where(
          and(
            or(
              isNull(schema.announcements.userId),
              eq(schema.announcements.userId, user.id),
            ),
            // Optional expiry (owner order 2026-12-16): an expired
            // broadcast leaves every bell; NULL shows forever.
            or(
              isNull(schema.announcements.expiresAt),
              gt(schema.announcements.expiresAt, new Date()),
            ),
          ),
        )
        .orderBy(desc(schema.announcements.id))
        .limit(100);
      const reads = await db
        .select()
        .from(schema.announcementReads)
        .where(eq(schema.announcementReads.userId, user.id));
      const readIds = new Set(reads.map((r) => r.announcementId));
      return {
        announcements: rows.map((a) => ({
          id: a.id,
          kind: a.kind,
          title: a.title,
          body: a.body,
          target: a.target ?? null,
          createdAt: a.createdAt.toISOString(),
          read: readIds.has(a.id),
        })),
        unreadCount: rows.filter((a) => !readIds.has(a.id)).length,
      };
    },
  }),

  markAnnouncementsRead: defineAction({
    description:
      "Marks announcements as read for the signed-in user — one announcement, or all when no id is given; the bell badge drops accordingly.",
    request: z.object({
      token: z.string().min(1).max(200),
      announcementId: z.number().int().positive().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const targets = args.announcementId
        ? [args.announcementId]
        : (
            await db
              .select({ id: schema.announcements.id })
              .from(schema.announcements)
              .where(
                and(
                  or(
                    isNull(schema.announcements.userId),
                    eq(schema.announcements.userId, user.id),
                  ),
                  or(
                    isNull(schema.announcements.expiresAt),
                    gt(schema.announcements.expiresAt, new Date()),
                  ),
                ),
              )
          ).map((a) => a.id);
      for (const id of targets) {
        await db
          .insert(schema.announcementReads)
          .values({ userId: user.id, announcementId: id })
          .onConflictDoNothing();
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminListAnnouncements: defineAction({
    description:
      "Admin: every broadcast announcement/event, newest first. Server-paged with search (audit #18) so older posts stay reachable.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      announcements: z.array(
        z.object({
          id: z.number(),
          // "contest" added — per-user contest winner notices are
          // stored in the same table, so the Admin list must accept
          // the kind even though Admin never creates it. "help"
          // added the same way (help-request accepted notices are
          // per-user rows too, created server-side only). "message"
          // added the same way (admin-to-one-user messages are
          // per-user rows too, created server-side only).
          kind: z.enum(["announcement", "event", "withdrawal", "contest", "help", "message", "face_verification"]),
          title: z.string(),
          body: z.string(),
          // Optional expiry; null = shows forever.
          expiresAt: z.string().nullable(),
          createdAt: z.string(),
          updatedAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      // Broadcasts only — per-user withdraw notices are not admin
      // content and must never be listed, edited or deleted here.
      const pattern = adminSearchPattern(args.search);
      const where = pattern
        ? and(
            isNull(schema.announcements.userId),
            or(
              likeEscaped(schema.announcements.title, pattern),
              likeEscaped(schema.announcements.body, pattern),
              likeEscaped(schema.announcements.kind, pattern),
            ),
          )
        : isNull(schema.announcements.userId);
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.announcements)
        .where(where);
      const total = Number(totalRows?.n ?? 0);
      const rows = await db
        .select()
        .from(schema.announcements)
        .where(where)
        .orderBy(desc(schema.announcements.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, total));
      return {
        total,
        announcements: rows.map((a) => ({
          id: a.id,
          kind: a.kind,
          title: a.title,
          body: a.body,
          expiresAt: a.expiresAt ? a.expiresAt.toISOString() : null,
          createdAt: a.createdAt.toISOString(),
          updatedAt: a.updatedAt.toISOString(),
        })),
      };
    },
  }),

  adminCreateAnnouncement: defineAction({
    description:
      "Admin: posts a broadcast announcement/event — it appears in every user's notification bell immediately, no deploy needed.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      kind: z.enum(["announcement", "event"]),
      title: z.string().trim().min(1).max(120),
      body: z.string().trim().min(1).max(2000),
      // Optional: show for this many days, then it leaves every
      // bell by itself. Omitted/null = shows forever.
      expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
    }),
    response: z.object({ ok: z.literal(true), id: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const inserted = await db
        .insert(schema.announcements)
        .values({
          kind: args.kind,
          title: args.title,
          body: args.body,
          expiresAt: args.expiresInDays
            ? new Date(Date.now() + args.expiresInDays * 24 * 60 * 60 * 1000)
            : null,
        })
        .returning({ id: schema.announcements.id });
      ctx.invalidateQueries();
      return { ok: true as const, id: inserted[0]?.id ?? 0 };
    },
  }),

  adminUpdateAnnouncement: defineAction({
    description: "Admin: edits a broadcast announcement/event; every user sees the new text at once.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
      kind: z.enum(["announcement", "event"]),
      title: z.string().trim().min(1).max(120),
      body: z.string().trim().min(1).max(2000),
      // Optional expiry in days from now; null = shows forever,
      // omitted = keep the current expiry.
      expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const updated = await db
        .update(schema.announcements)
        .set({
          kind: args.kind,
          title: args.title,
          body: args.body,
          ...(args.expiresInDays !== undefined
            ? {
                expiresAt: args.expiresInDays
                  ? new Date(Date.now() + args.expiresInDays * 24 * 60 * 60 * 1000)
                  : null,
              }
            : {}),
          updatedAt: new Date(),
        })
        // Broadcasts only — a per-user withdraw notice can never be
        // edited from the admin panel.
        .where(
          and(
            eq(schema.announcements.id, args.id),
            isNull(schema.announcements.userId),
          ),
        )
        .returning({ id: schema.announcements.id });
      if (!updated[0]) throw new Error("That announcement no longer exists — refresh and try again.");
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminDeleteAnnouncement: defineAction({
    description: "Admin: deletes a broadcast announcement/event; it disappears from every user's bell.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const deleted = await db
        .delete(schema.announcements)
        // Broadcasts only — a per-user withdraw notice can never be
        // deleted from the admin panel.
        .where(
          and(
            eq(schema.announcements.id, args.id),
            isNull(schema.announcements.userId),
          ),
        )
        .returning({ id: schema.announcements.id });
      if (!deleted[0]) throw new Error("That announcement no longer exists — refresh and try again.");
      await db
        .delete(schema.announcementReads)
        .where(eq(schema.announcementReads.announcementId, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminUpdateSettings: defineAction({
    description:
      "Updates site settings: Google client ID, minimum withdrawal, revenue share, affiliate rates, postback secret, TheoremReach secret key, the weekly check-in goal + 7 day rewards, the level pace and title table, the Daily Contest total prize pool, the Affiliate Contest total prize pool, the contest unlock amount (lifetime earnings that unlock both contests), the Facebook follow and Trustpilot review proof rewards and their one-time invite message, the one-time welcome bonus amount and ON/OFF toggle for new users, the admin username/password (changing the password signs out every other Admin session), and the Site Controls layout (section visibility, names, custom links), the 7 picked games for the sign-in page games carousel, and the Click Ads gross value per completed click (millicents).",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      googleClientId: z.string().trim().max(300).optional(),
      minWithdrawCents: z.number().int().min(1).max(100_000_000).optional(),
      dailyContestTotalCents: z.number().int().min(0).max(100_000_000).optional(),
      affiliateContestTotalCents: z.number().int().min(0).max(100_000_000).optional(),
      // Contest unlock gate (owner order 2026-12-04): the lifetime
      // earnings that unlock the Daily + Affiliate contests. Must be
      // above $0 — the owner ordered no zero/disable for this gate
      // ("zero wala nahi karna scene"). One setting for both contests.
      contestUnlockCents: z.number().int().min(1).max(100_000_000).optional(),
      facebookProofAmountCents: z.number().int().min(0).max(100_000_000).optional(),
      trustpilotProofAmountCents: z.number().int().min(0).max(100_000_000).optional(),
      // Welcome bonus popup (owner order 2026-12-02, corrected
      // 2026-12-02: default $0.50 + separate Admin section with an
      // ON/OFF toggle): the one-time amount a NEW user gets for
      // clicking Continue on the welcome popup. The owner raises or
      // lowers it here and the popup + credit read it live. Must be
      // above $0 — a $0 "bonus" would show a $0.00 popup.
      // welcomeBonusEnabled is the toggle in the same Admin section:
      // ON (default) the popup works; OFF no new user sees the popup
      // at all and claimWelcomeBonus refuses.
      welcomeBonusAmountCents: z.number().int().min(1).max(100_000_000).optional(),
      welcomeBonusEnabled: z.boolean().optional(),
      // "Sign ups in the past 24 hours" line on the sign-in card
      // (owner order 2026-12-02): the Admin toggle — OFF (default)
      // the line shows nowhere; ON the card shows the real count.
      showSignupCount24h: z.boolean().optional(),
      // New signups emergency switch (owner fix #41): OFF stops new
      // Google/email accounts and unverified activations at once;
      // existing users keep signing in.
      signupsEnabled: z.boolean().optional(),
      // Sign-in page games carousel (owner order 2026-12-02): the
      // owner's 7 picked games, as snapshots (title, picture, price
      // from the feed at pick time — never typed by hand). Max 7;
      // the Admin picker enforces it too.
      manyWaysGames: z.array(manyWaysGameShape).max(7).optional(),
      // Top sign-in games (owner order 2026-12-13): separate 3 picks
      // for the top of the sign-in page, 1st pick in the centre.
      topSignInGames: z.array(manyWaysGameShape).max(3).optional(),
      // The English invite message for the one-time proof rewards
      // (sent once per user in their notification bell). Use
      // {facebook_amount} and {trustpilot_amount} in the text — they
      // are replaced with the current rewards when the message is
      // sent. Saving a CHANGED message bumps
      // proof_notification_version by 1, so users who still have a
      // task left get the new text once; saving the same text does
      // not bump it, so nobody gets a repeat.
      proofNotificationMessage: z.string().trim().max(2000).optional(),
      userSharePct: z.number().int().min(1).max(100).optional(),
      // Click Ads (owner order 2026-12-12): gross value of ONE
      // completed click, in millicents (thousandths of a cent).
      // Default 200 = $0.002 gross; the user keeps 50% ($0.001).
      // 0 = Click Ads rewards off (the section still opens, but
      // no click earns anything). Max 100,000 = $1.00 gross per
      // click.
      clickAdsGrossMillicents: z.number().int().min(0).max(100_000).optional(),
      affiliateEarningPct: z.number().int().min(0).max(100).optional(),
      affiliateSpendingPct: z.number().int().min(0).max(100).optional(),
      theoremReachSecret: z.string().max(200).optional(),
      pubscaleSecretKey: z.string().max(200).optional(),
      pubscalePubKey: z.string().max(200).optional(),
      gemiadSecretKey: z.string().max(200).optional(),
      checkinGoalCents: z.number().int().min(1).max(1_000_000).optional(),
      checkinRewardsCents: z
        .array(z.number().int().min(0).max(100_000))
        .length(7)
        .optional(),
      levelCentsPerLevel: z.number().int().min(1).max(1_000_000).optional(),
      levelTitles: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(30),
            level: z.number().int().min(1).max(1_000_000),
            standardPct: z.number().int().min(0).max(100),
            enhancedPct: z.number().int().min(0).max(100),
            // One-time Level Reward for reaching this title, in cents.
            // Optional so older admin clients keep saving; a missing
            // value is filled from the built-in table by name.
            rewardCents: z.number().int().min(0).max(100_000_000).optional(),
          }),
        )
        .min(1)
        .max(8)
        .optional(),
      socialDiscord: z.string().trim().max(500).optional(),
      socialYoutube: z.string().trim().max(500).optional(),
      socialTiktok: z.string().trim().max(500).optional(),
      socialTwitter: z.string().trim().max(500).optional(),
      socialFacebook: z.string().trim().max(500).optional(),
      socialInstagram: z.string().trim().max(500).optional(),
      socialTelegram: z.string().trim().max(500).optional(),
      // The whole admin-managed social links list as JSON
      // ([{ id, label, url, imageUrl, active }], max 50 links) — the
      // Settings editor sends this instead of the fixed per-platform
      // fields above. Validated and stored as `social_links_json`.
      socialLinksJson: z.string().max(20000).optional(),
      // The whole Site Controls config as JSON (see parseSiteControls):
      // per-section show/hide + names and the custom menu links.
      // Validated and stored as `site_controls_json`. An empty string
      // resets everything to the built-in layout.
      siteControlsJson: z.string().max(20000).optional(),
      adminUsername: z.string().trim().min(3).max(80).optional(),
      adminPassword: z.string().min(6).max(200).optional(),
      // Audit #15: changing the Admin username/password re-asks the
      // CURRENT password, so an open Admin session alone cannot lock
      // the owner out. Never stored; audit log redacts it.
      currentAdminPassword: z.string().min(1).max(200).optional(),
      faceVerificationEnabled: z.boolean().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      // Audit #15: an open session is not enough to change the Admin
      // login — the current password must be re-entered. Checked
      // BEFORE any setting is written, so a wrong/missing current
      // password refuses the whole save (nothing half-applies).
      // Saving other settings with the username unchanged needs no
      // current password.
      const currentSettings = await getSettings(db);
      const loginChange =
        args.adminPassword !== undefined ||
        (args.adminUsername !== undefined &&
          args.adminUsername !== (currentSettings["admin_username"] ?? ""));
      if (loginChange) {
        if (!args.currentAdminPassword)
          throw new Error(
            "Type your current admin password to change the admin username or password.",
          );
        const { ok } = await verifyAdminCredentials(
          currentSettings,
          currentSettings["admin_username"] ?? "",
          args.currentAdminPassword,
        );
        if (!ok) throw new Error("Current admin password is wrong.");
      }
      const updates: [string, string][] = [];
      if (args.proofNotificationMessage !== undefined) {
        // The proof-rewards invite message: saving a CHANGED message
        // bumps proof_notification_version by 1, so users who still
        // have a proof task left get the new text once in their bell;
        // saving the same text leaves the version alone, so nobody
        // gets a repeat. An EMPTY message is allowed (fix round 2,
        // 2026-11-29): it means the notification is the title alone
        // ("Two quick tasks — earn $0.20") with no description line.
        // The comparison uses the EFFECTIVE message and version, so
        // a stored v1 long text counts as empty — clearing it in
        // Admin does not bump the version for no reason.
        const message = args.proofNotificationMessage.trim();
        const current = await getSettings(db);
        updates.push(["proof_notification_message", message]);
        if (message !== effectiveProofInviteMessage(current)) {
          updates.push([
            "proof_notification_version",
            String(effectiveProofInviteVersion(current) + 1),
          ]);
        }
      }
      if (args.googleClientId !== undefined)
        updates.push(["google_client_id", args.googleClientId]);
      if (args.minWithdrawCents !== undefined)
        updates.push(["min_withdraw_cents", String(args.minWithdrawCents)]);
      if (args.dailyContestTotalCents !== undefined || args.affiliateContestTotalCents !== undefined) {
        // #68: record pool changes with their effective moment, so a
        // finished day/week settles from ITS pool. The pool already
        // in force is seeded from the epoch first, so today's change
        // never rewrites yesterday. Saving the same value (the Admin
        // form sends both totals on every save) records nothing.
        // Audit #15: seed missing pool history in memory and write
        // it inside the same atomic batch below — no setting is
        // written before the whole save validates.
        const current = { ...currentSettings };
        for (const [historyKey, pool] of [
          ["daily_contest_pool_history_json", dailyContestTotalFrom(current)],
          ["affiliate_contest_pool_history_json", affiliateContestTotalFrom(current)],
        ] as const) {
          if (contestPoolHistoryFrom(current, historyKey).length === 0) {
            current[historyKey] = JSON.stringify([
              { effectiveAt: 0, totalCents: pool },
            ]);
            updates.push([historyKey, current[historyKey] as string]);
          }
        }
        const nowMs = Date.now();
        if (args.dailyContestTotalCents !== undefined) {
          updates.push(["daily_contest_total_cents", String(args.dailyContestTotalCents)]);
          if (args.dailyContestTotalCents !== dailyContestTotalFrom(current)) {
            const history = contestPoolHistoryFrom(current, "daily_contest_pool_history_json");
            history.push({ effectiveAt: nowMs, totalCents: args.dailyContestTotalCents });
            updates.push(["daily_contest_pool_history_json", JSON.stringify(history)]);
          }
        }
        if (args.affiliateContestTotalCents !== undefined) {
          updates.push(["affiliate_contest_total_cents", String(args.affiliateContestTotalCents)]);
          if (args.affiliateContestTotalCents !== affiliateContestTotalFrom(current)) {
            const history = contestPoolHistoryFrom(current, "affiliate_contest_pool_history_json");
            history.push({ effectiveAt: nowMs, totalCents: args.affiliateContestTotalCents });
            updates.push(["affiliate_contest_pool_history_json", JSON.stringify(history)]);
          }
        }
      }
      if (args.contestUnlockCents !== undefined)
        updates.push(["contest_unlock_cents", String(args.contestUnlockCents)]);
      if (args.facebookProofAmountCents !== undefined)
        updates.push(["facebook_proof_amount_cents", String(args.facebookProofAmountCents)]);
      if (args.trustpilotProofAmountCents !== undefined)
        updates.push(["trustpilot_proof_amount_cents", String(args.trustpilotProofAmountCents)]);
      if (args.welcomeBonusAmountCents !== undefined)
        updates.push(["welcome_bonus_amount_cents", String(args.welcomeBonusAmountCents)]);
      if (args.welcomeBonusEnabled !== undefined)
        updates.push(["welcome_bonus_enabled", args.welcomeBonusEnabled ? "1" : "0"]);
      if (args.showSignupCount24h !== undefined)
        updates.push(["show_signup_count_24h", args.showSignupCount24h ? "1" : "0"]);
      if (args.signupsEnabled !== undefined)
        updates.push(["signups_enabled", args.signupsEnabled ? "1" : "0"]);
      if (args.manyWaysGames !== undefined)
        updates.push(["many_ways_games_json", JSON.stringify(args.manyWaysGames)]);
      if (args.topSignInGames !== undefined)
        updates.push(["top_signin_games_json", JSON.stringify(args.topSignInGames)]);
      if (args.userSharePct !== undefined)
        updates.push(["user_share_pct", String(args.userSharePct)]);
      if (args.clickAdsGrossMillicents !== undefined)
        updates.push(["click_ads_gross_millicents", String(args.clickAdsGrossMillicents)]);
      if (args.affiliateEarningPct !== undefined)
        updates.push(["affiliate_earning_pct", String(args.affiliateEarningPct)]);
      if (args.affiliateSpendingPct !== undefined)
        updates.push(["affiliate_spending_pct", String(args.affiliateSpendingPct)]);
      if (args.theoremReachSecret !== undefined)
        updates.push(["theoremreach_secret", args.theoremReachSecret]);
      if (args.pubscaleSecretKey !== undefined)
        updates.push(["pubscale_secret_key", args.pubscaleSecretKey]);
      if (args.pubscalePubKey !== undefined)
        updates.push(["pubscale_pub_key", args.pubscalePubKey]);
      if (args.gemiadSecretKey !== undefined)
        updates.push(["gemiad_secret_key", args.gemiadSecretKey]);
      if (args.checkinGoalCents !== undefined || args.checkinRewardsCents !== undefined) {
        // #38: record the rule change with its effective moment;
        // windows already open keep the old goal/ladder, only
        // windows opening from now use the new rule. Seed the rule
        // already in force from the epoch first. Saving the same
        // values (the form sends both on every save) records nothing.
        const oldGoal = checkinGoalFrom(currentSettings);
        const oldRewards = checkinRewardsFrom(currentSettings);
        const newGoal = args.checkinGoalCents ?? oldGoal;
        const newRewards = args.checkinRewardsCents ?? oldRewards;
        updates.push(["checkin_goal_cents", String(newGoal)]);
        updates.push(["checkin_rewards_cents", newRewards.join(",")]);
        if (newGoal !== oldGoal || newRewards.join(",") !== oldRewards.join(",")) {
          let history = checkinRulesHistoryFrom(currentSettings);
          if (history.length === 0)
            history = [{ effectiveAt: 0, goalCents: oldGoal, rewardsCents: oldRewards }];
          history.push({
            effectiveAt: Date.now(),
            goalCents: newGoal,
            rewardsCents: [...newRewards],
          });
          updates.push(["checkin_rules_history_json", JSON.stringify(history)]);
        }
      }
      if (args.levelCentsPerLevel !== undefined)
        updates.push(["level_cents_per_level", String(args.levelCentsPerLevel)]);
      if (args.levelTitles !== undefined) {
        // Title levels must strictly increase, or the table is
        // meaningless — refuse the save instead of storing a bad one.
        for (let i = 1; i < args.levelTitles.length; i++) {
          if ((args.levelTitles[i]?.level ?? 0) <= (args.levelTitles[i - 1]?.level ?? 0))
            throw new Error("Title levels must increase from one title to the next.");
        }
        updates.push([
          "level_titles_json",
          JSON.stringify(
            args.levelTitles.map((t) => ({
              ...t,
              rewardCents: t.rewardCents ?? defaultRewardForTitle(t.name),
            })),
          ),
        ]);
      }
      const socialArgs: [string | undefined, string][] = [
        [args.socialDiscord, "social_discord"],
        [args.socialYoutube, "social_youtube"],
        [args.socialTiktok, "social_tiktok"],
        [args.socialTwitter, "social_twitter"],
        [args.socialFacebook, "social_facebook"],
        [args.socialInstagram, "social_instagram"],
        [args.socialTelegram, "social_telegram"],
      ];
      for (const [value, key] of socialArgs) {
        if (value !== undefined) updates.push([key, value]);
      }
      if (args.socialLinksJson !== undefined) {
        // Validate the whole list before storing anything: bad JSON or
        // a bad entry refuses the save instead of breaking the footer
        // and the Redeem Code section for every user.
        let parsed: unknown;
        try {
          parsed = JSON.parse(args.socialLinksJson);
        } catch {
          throw new Error("Social links could not be saved — the list is not valid.");
        }
        if (!Array.isArray(parsed) || parsed.length > 50)
          throw new Error("Social links must be a list of at most 50 links.");
        const seen = new Set<string>();
        for (const entry of parsed) {
          const link = normalizeSocialLink(entry);
          if (!link) throw new Error("Each social link needs a name and a valid id.");
          if (seen.has(link.id))
            throw new Error(`Two social links use the id "${link.id}".`);
          seen.add(link.id);
          if (
            link.url !== "" &&
            !link.url.startsWith("http://") &&
            !link.url.startsWith("https://")
          )
            throw new Error(`"${link.label}": the link must start with https://.`);
          if (
            link.imageUrl !== "" &&
            !link.imageUrl.startsWith("http://") &&
            !link.imageUrl.startsWith("https://")
          )
            throw new Error(`"${link.label}": the image link must start with https://.`);
        }
        updates.push(["social_links_json", JSON.stringify(parsed)]);
      }
      if (args.siteControlsJson !== undefined) {
        // Validate the whole config before storing anything: a bad
        // save must never hide the whole dashboard for every user.
        // An empty string resets to the built-in layout.
        if (args.siteControlsJson.trim() === "") {
          updates.push(["site_controls_json", ""]);
        } else {
          let parsed: unknown;
          try {
            parsed = JSON.parse(args.siteControlsJson);
          } catch {
            throw new Error("Site Controls could not be saved — the layout is not valid.");
          }
          updates.push([
            "site_controls_json",
            JSON.stringify(normalizeSiteControlsConfig(parsed)),
          ]);
        }
      }
      if (args.adminUsername !== undefined)
        updates.push(["admin_username", args.adminUsername]);
      if (args.adminPassword !== undefined)
        updates.push(["admin_password", await hashPassword(args.adminPassword)]);
      if (args.faceVerificationEnabled !== undefined)
        updates.push(["face_verification_enabled", args.faceVerificationEnabled ? "1" : "0"]);
      // Audit #15: the whole save is ONE batch transaction — every
      // setting, the other-session sign-out (#76) and the face-held
      // release below commit together or not at all. Before, settings
      // saved one by one, so a crash mid-save left half the form
      // applied (e.g. new password saved, username not).
      const statements: any[] = updates.map(([key, value]) =>
        db
          .insert(schema.settings)
          .values({ key, value })
          .onConflictDoUpdate({
            target: schema.settings.key,
            set: { value },
          }),
      );
      // Fix #76: changing the Admin password signs out every OTHER
      // Admin session at once, so an old login (e.g. a session opened
      // before the change, or on another device) cannot keep being
      // used with the old password's session. The session making the
      // change stays signed in. Saving settings without a new
      // password touches no session.
      if (args.adminPassword !== undefined) {
        statements.push(
          db
            .delete(schema.sessions)
            .where(
              and(
                eq(schema.sessions.userId, -1),
                ne(schema.sessions.token, args.adminToken),
              ),
            ),
        );
      }
      // Turning the toggle OFF (owner order 2026-12-02) releases any
      // withdrawal held for a face scan: it goes back to "pending"
      // (the normal admin queue) and the owed scan is cleared, so
      // nobody is stuck waiting while the scene is off. Face scans
      // already submitted stay visible in the Face verification queue
      // for the owner to clear; they block nothing while OFF.
      if (args.faceVerificationEnabled === false) {
        const held = await db
          .select()
          .from(schema.withdrawals)
          .where(eq(schema.withdrawals.status, "awaiting_verification"));
        for (const w of held) {
          statements.push(
            db
              .update(schema.withdrawals)
              .set({ status: "pending" })
              .where(
                and(
                  eq(schema.withdrawals.id, w.id),
                  // Guarded (#5): never resurrect a held withdrawal a
                  // concurrent face-reject just refunded + rejected.
                  eq(schema.withdrawals.status, "awaiting_verification"),
                ),
              ),
            db
              .update(schema.users)
              .set({ faceVerificationStatus: "none" })
              .where(
                and(
                  eq(schema.users.id, w.userId),
                  ne(schema.users.faceVerificationStatus, "none"),
                ),
              ),
          );
        }
      }
      const [firstStatement, ...restStatements] = statements;
      if (firstStatement) await db.batch([firstStatement, ...restStatements]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---------------------------------------------------------- redeem codes
  //
  // The Redeem Code section (replaces Contact Us, owner order
  // 2026-11-27): the owner creates a code from the Admin panel — the
  // code text itself is typed by the owner (TAPONE10, EID2026, any
  // text), plus a dollar amount of any value and a max number of uses.
  // A user types the code in the Redeem Code section and the FULL
  // amount lands in their balance — no 70/30 split, no affiliate
  // commission, the owner pays it in full. Rules enforced here:
  //   - a code stops working when its max uses are reached, or when
  //     the owner deactivates it;
  //   - one user can redeem the same code only once, ever (enforced
  //     by the UNIQUE (code_id, user_id) index on redeem_redemptions
  //     as well as the check below);
  //   - invalid / inactive / used-up codes credit nothing and return
  //     a plain-English error the section shows to the user.
  // Every successful redemption is recorded (who, which code, amount,
  // when) and listed for the admin. Redeem earnings count like other
  // earnings: they can unlock level rewards and the daily check-in
  // goal, exactly as offer credits do.
  redeemCode: defineAction({
    description:
      "Redeems a code from the Redeem Code section: credits its full amount to the signed-in user's balance. Fails with a plain error for an invalid, inactive or used-up code, or one the user already used.",
    request: z.object({
      token: z.string().min(1).max(200),
      code: z.string().trim().min(1).max(40),
    }),
    response: z.object({
      ok: z.literal(true),
      code: z.string(),
      amountCents: z.number(),
    }),
    async handler(ctx, args) {
      const user = await requireUser(ctx, args.token);
      // Guessing brake (fix #71): 20 tries/hour per account is far
      // above real redeeming and makes code guessing pointless.
      checkRateLimit("redeem-user", String(user.id), 20, HOUR_MS, RATE_LIMIT_MESSAGE);
      const db = ctx.db<typeof schema>();
      const codeText = args.code.trim().toUpperCase();
      const rows = await db
        .select()
        .from(schema.redeemCodes)
        .where(eq(schema.redeemCodes.code, codeText))
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error("That code is not valid. Check it and try again.");
      if (row.active !== 1)
        throw new Error("This code is no longer active.");
      if (row.usedCount >= row.maxUses)
        throw new Error("This code has already been used up.");
      const already = await db
        .select()
        .from(schema.redeemRedemptions)
        .where(
          and(
            eq(schema.redeemRedemptions.codeId, row.id),
            eq(schema.redeemRedemptions.userId, user.id),
          ),
        )
        .limit(1);
      if (already.length > 0)
        throw new Error("You have already used this code.");
      // Atomic slot claim (#27): ONE guarded UPDATE takes a use only
      // while the code is still active and used_count < max_uses, and
      // increments in SQL — never the stale value read above. Two
      // users racing for the last use cannot both match: the loser
      // updates zero rows and credits nothing, so a maxUses=1 code
      // can never pay twice. (The checks above only give friendly
      // errors early; this claim is the real gate, and it also
      // re-checks active, so a code deactivated mid-race stops.)
      // Audit fix #10 (crash atomicity): slot claim, redemption row,
      // balance/lifetime credit and History row commit in ONE batch,
      // chained on changes()=1. Before, the claim committed first —
      // a crash before the credit ate a use with no money paid, and
      // the slot-back path itself could crash. Now any failure
      // (including the UNIQUE (code_id, user_id) double-tap) rolls
      // the claim back with everything else. The claim also pins the
      // code text + amount read above, so an Admin edit mid-race
      // cannot make the credit differ from the claim.
      const nowMs = Date.now();
      let results;
      try {
        results = await db.batch([
          db
            .update(schema.redeemCodes)
            .set({
              usedCount: sql`${schema.redeemCodes.usedCount} + 1`,
            })
            .where(
              and(
                eq(schema.redeemCodes.id, row.id),
                eq(schema.redeemCodes.active, 1),
                eq(schema.redeemCodes.code, row.code),
                eq(schema.redeemCodes.amountCents, row.amountCents),
                lt(schema.redeemCodes.usedCount, schema.redeemCodes.maxUses),
              ),
            )
            .returning({ id: schema.redeemCodes.id }),
          db.insert(schema.redeemRedemptions).select(
            db
              .select({
                id: sql<number>`NULL`.as("id"),
                codeId: sql<number>`${row.id}`.as("code_id"),
                code: sql<string>`${row.code}`.as("code"),
                userId: sql<number>`${user.id}`.as("user_id"),
                amountCents: sql<number>`${row.amountCents}`.as("amount_cents"),
                createdAt: sql<Date>`${nowMs}`.as("created_at"),
              })
              .from(schema.redeemCodes)
              .where(and(eq(schema.redeemCodes.id, row.id), sql`changes() = 1`)),
          ),
          db
            .update(schema.users)
            .set({
              balanceCents: sql`${schema.users.balanceCents} + ${row.amountCents}`,
              totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${row.amountCents}`,
            })
            .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
          db.insert(schema.transactions).select(
            db
              .select({
                id: sql<number>`NULL`.as("id"),
                userId: sql<number>`${user.id}`.as("user_id"),
                kind: sql<"redeem_code">`'redeem_code'`.as("kind"),
                amountCents: sql<number>`${row.amountCents}`.as("amount_cents"),
                note: sql<string>`${`Redeem code ${row.code}`}`.as("note"),
                refId: sql<number | null>`NULL`.as("ref_id"),
                createdAt: sql<Date>`${nowMs}`.as("created_at"),
              })
              .from(schema.users)
              .where(and(eq(schema.users.id, user.id), sql`changes() = 1`)),
          ),
        ]);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/unique|constraint/i.test(message))
          throw new Error("You have already used this code.");
        throw err;
      }
      if (!(results[0] as { id: number }[] | undefined)?.[0]) {
        // Lost the race for the last use, or the code was
        // deactivated/deleted/edited between the read and the claim.
        const fresh = await db
          .select()
          .from(schema.redeemCodes)
          .where(eq(schema.redeemCodes.id, row.id))
          .limit(1);
        if (!fresh[0]) throw new Error("That code is not valid. Check it and try again.");
        if (fresh[0].active !== 1)
          throw new Error("This code is no longer active.");
        throw new Error("This code has already been used up.");
      }
      await checkLevelUps(db, user.id);
      await syncWeeklyCheckin(db, user.id);
      return { ok: true as const, code: row.code, amountCents: row.amountCents };
    },
  }),

  // ------------------------------------------------------- welcome bonus
  //
  // One-time welcome bonus popup (owner order 2026-12-02, corrected
  // 2026-12-02: default $0.50, separate Admin section with an ON/OFF
  // toggle): every NEW user gets a centre popup right after signup +
  // login offering the Admin-configured amount (default $0.50) — but
  // ONLY while the Admin toggle is ON. When OFF, no new user sees
  // the popup at all (getMe hides the pending flag) and the claim
  // below refuses, so no credit path runs. The amount is added to
  // the user's balance AND total lifetime earnings when they click Continue (owner order
  // 2026-12-16: it counts in Top 100 Earners) — never to Daily Contest standings or Weekly Check-in progress:
  // checkLevelUps runs like other credits, syncWeeklyCheckin is NOT
  // run, and the
  // "welcome_bonus" transaction kind is in neither
  // CHECKIN_EARNING_KINDS nor DAILY_CONTEST_EARNING_KINDS. The
  // credit IS recorded as a "welcome_bonus" transaction so the user
  // sees it in History. IDEMPOTENT: the credit happens in a single
  // conditional UPDATE that only matches while
  // welcome_bonus_pending = 1, so a double-click, reload or replayed
  // request can never credit twice — a repeat call returns
  // alreadyClaimed with no credit. Old users (never pending) are
  // refused with an error and get nothing.
  claimWelcomeBonus: defineAction({
    description:
      "Claims the one-time welcome bonus: adds the Admin-configured amount (default $0.50) to the signed-in NEW user's balance and lifetime earnings, when they click Continue on the welcome popup. Refuses while the Admin welcome-bonus toggle is OFF. Idempotent — a repeat claim returns alreadyClaimed and credits nothing.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      ok: z.literal(true),
      amountCents: z.number(),
      alreadyClaimed: z.boolean(),
    }),
    async handler(ctx, args) {
      const user = await requireUser(ctx, args.token);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      // ON/OFF gate (owner order 2026-12-02): while the Admin toggle
      // is OFF, no credit path runs at all — not even for a user whose
      // row is still pending. The popup cannot be showing then either
      // (getMe hides the flag while OFF), so this only ever fires on
      // a replayed or hand-crafted request.
      if (!welcomeBonusEnabledFrom(settings))
        throw new Error("The welcome bonus is turned off.");
      const amountCents = welcomeBonusAmountFrom(settings);
      // Atomic claim: one UPDATE that only matches while the bonus is
      // still pending. Two racing claims cannot both match — the
      // second sees zero rows. The balance is raised with a SQL
      // increment (never a stale read-modify-write); balance and
      // lifetime earnings move together in the same UPDATE.
      // History row, exactly once (owner fix #53): the insert only
      // lands while NO welcome_bonus transaction exists for this
      // user yet, so the claim winner, a racing loser and a later
      // replay can never write it twice — and if a crash ever lost
      // the row after the credit, the next claim call repairs it
      // instead of crediting again.
      const ensureWelcomeHistory = () =>
        db.insert(schema.transactions).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              userId: sql<number>`${user.id}`.as("user_id"),
              kind: sql<"welcome_bonus">`'welcome_bonus'`.as("kind"),
              amountCents: sql<number>`${amountCents}`.as("amount_cents"),
              note: sql<string>`'Welcome bonus'`.as("note"),
              refId: sql<number | null>`NULL`.as("ref_id"),
              createdAt: sql<Date>`${Date.now()}`.as("created_at"),
            })
            .from(schema.users)
            .where(
              and(
                eq(schema.users.id, user.id),
                eq(schema.users.welcomeBonusClaimed, 1),
                sql`NOT EXISTS (SELECT 1 FROM transactions WHERE transactions.user_id = ${user.id} AND transactions.kind = 'welcome_bonus')`,
              ),
            ),
        );
      const claimed = await db
        .update(schema.users)
        .set({
          balanceCents: sql`${schema.users.balanceCents} + ${amountCents}`,
          totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${amountCents}`,
          welcomeBonusPending: 0,
          welcomeBonusClaimed: 1,
        })
        .where(
          and(
            eq(schema.users.id, user.id),
            eq(schema.users.welcomeBonusPending, 1),
            eq(schema.users.welcomeBonusClaimed, 0),
          ),
        )
        .returning({ id: schema.users.id });
      if (claimed.length === 0) {
        // No pending bonus. If this user already claimed it (a
        // double-click that lost the race, or a replayed request),
        // say so WITHOUT crediting again. Otherwise (old user, never
        // had one) refuse — there is nothing to claim.
        const fresh = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.id, user.id))
          .limit(1);
        if (fresh[0]?.welcomeBonusClaimed === 1) {
          await ensureWelcomeHistory();
          return { ok: true as const, amountCents: 0, alreadyClaimed: true };
        }
        throw new Error("There is no welcome bonus waiting for you.");
      }
      await ensureWelcomeHistory();
      await checkLevelUps(db, user.id);
      ctx.invalidateQueries();
      return { ok: true as const, amountCents, alreadyClaimed: false };
    },
  }),

  adminListRedeemCodes: defineAction({
    description:
      "Admin list of every redeem code with its used count, plus the latest redemptions (who redeemed which code, how much, when).",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      // Audit #18: codes and redemptions page separately (their
      // totals differ; one shared offset made the pagers fight).
      // Plain `offset` stays as a fallback for older clients.
      offset: z.number().int().min(0).default(0),
      codesOffset: z.number().int().min(0).optional(),
      redemptionsOffset: z.number().int().min(0).optional(),
      search: z.string().trim().max(200).default(""),
    }),
    response: z.object({
      codesTotal: z.number(),
      redemptionsTotal: z.number(),
      codes: z.array(
        z.object({
          id: z.number(),
          code: z.string(),
          amountCents: z.number(),
          maxUses: z.number(),
          usedCount: z.number(),
          active: z.number(),
          createdAt: z.string(),
        }),
      ),
      redemptions: z.array(
        z.object({
          id: z.number(),
          code: z.string(),
          userName: z.string(),
          amountCents: z.number(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const codeWhere = pattern ? likeEscaped(schema.redeemCodes.code, pattern) : undefined;
      const codesTotalRows = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.redeemCodes)
        .where(codeWhere);
      const codes = await db
        .select()
        .from(schema.redeemCodes)
        .where(codeWhere)
        .orderBy(desc(schema.redeemCodes.id))
        .limit(args.limit)
        .offset(
          clampedAdminOffset(
            args.codesOffset ?? args.offset,
            args.limit,
            Number(codesTotalRows[0]?.n ?? 0),
          ),
        );
      const redWhere = pattern
        ? or(
            likeEscaped(schema.redeemRedemptions.code, pattern),
            likeEscaped(schema.users.name, pattern),
            likeEscaped(schema.users.email, pattern),
            likeEscaped(schema.users.userCode, pattern),
          )
        : undefined;
      const redTotalRows = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.redeemRedemptions)
        .innerJoin(schema.users, eq(schema.redeemRedemptions.userId, schema.users.id))
        .where(redWhere);
      const redRows = await db
        .select({ r: schema.redeemRedemptions, userName: schema.users.name })
        .from(schema.redeemRedemptions)
        .innerJoin(schema.users, eq(schema.redeemRedemptions.userId, schema.users.id))
        .where(redWhere)
        .orderBy(desc(schema.redeemRedemptions.id))
        .limit(args.limit)
        .offset(
          clampedAdminOffset(
            args.redemptionsOffset ?? args.offset,
            args.limit,
            Number(redTotalRows[0]?.n ?? 0),
          ),
        );
      const reds = redRows.map((x) => x.r);
      const redNameById = new Map(redRows.map((x) => [x.r.id, x.userName]));
      const userIds = [...new Set(reds.map((r) => r.userId))];
      const users = userIds.length
        ? await db.select().from(schema.users).where(inArray(schema.users.id, userIds))
        : [];
      const byId = new Map(users.map((u) => [u.id, u]));
      return {
        codesTotal: codesTotalRows[0]?.n ?? 0,
        redemptionsTotal: redTotalRows[0]?.n ?? 0,
        codes: codes.map((c) => ({
          id: c.id,
          code: c.code,
          amountCents: c.amountCents,
          maxUses: c.maxUses,
          usedCount: c.usedCount,
          active: c.active,
          createdAt: c.createdAt.toISOString(),
        })),
        redemptions: reds.map((r) => ({
          id: r.id,
          code: r.code,
          userName: (redNameById.get(r.id) ?? byId.get(r.userId)?.name ?? "TapOne user").split(" ")[0] ?? "TapOne user",
          amountCents: r.amountCents,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  adminCreateRedeemCode: defineAction({
    description:
      "Admin creates a redeem code: the code text is typed by the owner (any text, e.g. TAPONE10), plus the dollar amount and the max number of uses. Leave the code blank and one is generated for you.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      code: z.string().trim().max(32).optional(),
      amountCents: z.number().int().min(1).max(1_000_000),
      maxUses: z.number().int().min(1).max(10000),
    }),
    response: z.object({ ok: z.literal(true), id: z.number(), code: z.string() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const codeText =
        args.code && args.code.trim() !== ""
          ? args.code.trim().toUpperCase()
          : randomCode(8);
      if (!/^[A-Z0-9][A-Z0-9-]{3,31}$/.test(codeText))
        throw new Error(
          "The code must be 4–32 letters, numbers or dashes (e.g. TAPONE10).",
        );
      const existing = await db
        .select()
        .from(schema.redeemCodes)
        .where(eq(schema.redeemCodes.code, codeText))
        .limit(1);
      if (existing.length > 0)
        throw new Error("A code with this text already exists.");
      const inserted = await db
        .insert(schema.redeemCodes)
        .values({
          code: codeText,
          amountCents: args.amountCents,
          maxUses: args.maxUses,
        })
        .returning({ id: schema.redeemCodes.id });
      const id = inserted[0]?.id;
      if (!id) throw new Error("The code could not be created. Try again.");
      return { ok: true as const, id, code: codeText };
    },
  }),

  adminSetRedeemCodeActive: defineAction({
    description:
      "Admin activates or deactivates a redeem code. A deactivated code stops working at once; its past redemptions stay recorded.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
      active: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.redeemCodes)
        .where(eq(schema.redeemCodes.id, args.id))
        .limit(1);
      if (!rows[0]) throw new Error("Code not found.");
      await db
        .update(schema.redeemCodes)
        .set({ active: args.active ? 1 : 0 })
        .where(eq(schema.redeemCodes.id, args.id));
      return { ok: true as const };
    },
  }),

  adminDeleteRedeemCode: defineAction({
    description:
      "Admin deletes a redeem code. Its past redemptions stay recorded (they carry the code text), so the history is not lost.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.redeemCodes)
        .where(eq(schema.redeemCodes.id, args.id))
        .limit(1);
      if (!rows[0]) throw new Error("Code not found.");
      await db.delete(schema.redeemCodes).where(eq(schema.redeemCodes.id, args.id));
      return { ok: true as const };
    },
  }),

  // ------------------------------------------------- one-time proof rewards
  //
  // Owner order 2026-11-28 — two one-time tasks in the Redeem Code
  // section, below the code box (the top Facebook social card and the
  // code box are untouched): (1) follow TapOne on Facebook — the user
  // sends their Facebook username + a screenshot; (2) review TapOne
  // on Trustpilot — the user sends a screenshot only, no username.
  // Each task is once per user: an Approved task disappears from that
  // user's Redeem Code section forever; a Pending task shows as
  // Pending and cannot be re-sent; a Rejected task shows again and
  // the user may send a new proof. The owner Approves/Rejects from
  // Admin → Proof Rewards; Approve credits the reward in full,
  // reading the amount fresh from Settings at that moment.
  // POLICY WARNING (see DEFAULT_SETTINGS): paying for a Facebook
  // follow and paying for a Trustpilot review both break those
  // platforms' rules. The screenshot proof only stops fake claims.

  // Fix round 1 (2026-11-28): the invite used to fire only on
  // sign-in, so a pre-existing user who stays logged in never got
  // it (live-verified: bell showed "No announcements yet" after a
  // reload). The Dashboard now also calls this once on load, so
  // every user gets the invite once — old or new — without waiting
  // for their next sign-in. The once-only rule is unchanged: the
  // same maybeSendProofInviteNotification runs, with its
  // per-user-per-version send rows, so repeated loads never spam.
  ensureProofInvite: defineAction({
    description:
      "One-time proof-rewards invite check for the signed-in user: sends the English invite to their bell once if they still have a proof task incomplete and have not received the current message version. Safe to call on every dashboard load — it never sends twice for the same version.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const user = await requireUser(ctx, args.token);
      const settings = await getSettings(db);
      try {
        await maybeSendProofInviteNotification(db, user.id, settings);
      } catch {
        // Best-effort: a failure here must never break the dashboard.
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getProofRewards: defineAction({
    description:
      "One-time proof rewards (Redeem Code section): the signed-in user's status for each task — approved, pending, rejected or never sent — plus the reward amounts currently set in Admin → Settings.",
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({
      facebook: z.enum(["approved", "pending", "rejected", "none"]),
      trustpilot: z.enum(["approved", "pending", "rejected", "none"]),
      facebookAmountCents: z.number(),
      trustpilotAmountCents: z.number(),
    }),
    async handler(ctx, args) {
      const user = await requireUser(ctx, args.token);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      const rows = await db
        .select()
        .from(schema.proofSubmissions)
        .where(eq(schema.proofSubmissions.userId, user.id))
        .orderBy(desc(schema.proofSubmissions.id));
      const statusFor = (
        kind: "facebook_follow" | "trustpilot_review",
      ): "approved" | "pending" | "rejected" | "none" => {
        const mine = rows.filter((r) => r.kind === kind);
        if (mine.some((r) => r.status === "approved")) return "approved";
        if (mine.some((r) => r.status === "pending")) return "pending";
        if (mine.some((r) => r.status === "rejected")) return "rejected";
        return "none";
      };
      return {
        facebook: statusFor("facebook_follow"),
        trustpilot: statusFor("trustpilot_review"),
        facebookAmountCents: settingInt(settings, "facebook_proof_amount_cents"),
        trustpilotAmountCents: settingInt(settings, "trustpilot_proof_amount_cents"),
      };
    },
  }),

  submitProofReward: defineAction({
    description:
      "Sends a proof for a one-time reward: Facebook follow needs the user's Facebook username + a screenshot; Trustpilot review needs a screenshot only. Fails if that task is already approved or already waiting for review. A rejected proof may be sent again.",
    request: z.object({
      token: z.string().min(1).max(200),
      kind: z.enum(["facebook_follow", "trustpilot_review"]),
      username: z.string().trim().max(120).optional(),
      imageDataBase64: z.string().min(1).max(3_000_000),
      imageMimeType: z.string().min(1).max(60),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      const user = await requireUser(ctx, args.token);
      checkRateLimit("upload-user", String(user.id), 30, HOUR_MS, RATE_LIMIT_MESSAGE);
      const db = ctx.db<typeof schema>();
      if (args.kind === "facebook_follow" && !args.username?.trim()) {
        throw new Error("Enter your Facebook username first.");
      }
      const { bytes, mimeType } = decodeImageUpload(
        args.imageDataBase64,
        args.imageMimeType,
      );
      if (bytes.length === 0 || bytes.length > 2_200_000) {
        throw new Error("That image is too large — please pick one under 2 MB.");
      }
      const existing = await db
        .select()
        .from(schema.proofSubmissions)
        .where(
          and(
            eq(schema.proofSubmissions.userId, user.id),
            eq(schema.proofSubmissions.kind, args.kind),
          ),
        );
      if (existing.some((r) => r.status === "approved")) {
        throw new Error("You have already completed this reward.");
      }
      if (existing.some((r) => r.status === "pending")) {
        throw new Error("Your proof is already waiting for review.");
      }
      await checkStoredUploadDailyQuota(db, user.id);
      const key = `proof/user-${user.id}-${args.kind}-${randomBytes(16).toString("hex")}`;
      // #29 orphan cleanup, same as Help: a failed insert deletes
      // the stored screenshot again.
      try {
        await ctx.blobs.put(key, bytes, { contentType: mimeType });
        const imageUrl = await ctx.blobs.getUrl(key);
        // Audit #42: the pending/approved check above is only a
        // fast path — two concurrent submissions could both pass
        // it and both insert. The insert itself is guarded, in
        // one statement, so exactly one pending row per
        // (user, kind) can ever land; the loser deletes its
        // screenshot (no orphan blob) and gets the same message
        // as the fast-path check.
        await db.run(sql`
          INSERT INTO proof_submissions (user_id, kind, username, image_url, status, created_at)
          SELECT ${user.id}, ${args.kind},
                 ${args.kind === "facebook_follow" ? (args.username?.trim() ?? null) : null},
                 ${imageUrl}, 'pending', ${Date.now()}
          WHERE NOT EXISTS (
            SELECT 1 FROM proof_submissions
            WHERE user_id = ${user.id} AND kind = ${args.kind}
              AND status IN ('pending', 'approved'))`);
        const landed = await db
          .select({ id: schema.proofSubmissions.id })
          .from(schema.proofSubmissions)
          .where(eq(schema.proofSubmissions.imageUrl, imageUrl))
          .limit(1);
        if (landed.length !== 1) {
          await ctx.blobs.delete(key).catch(() => {});
          const now = await db
            .select({ status: schema.proofSubmissions.status })
            .from(schema.proofSubmissions)
            .where(
              and(
                eq(schema.proofSubmissions.userId, user.id),
                eq(schema.proofSubmissions.kind, args.kind),
              ),
            );
          throw new Error(
            now.some((r) => r.status === "approved")
              ? "You have already completed this reward."
              : "Your proof is already waiting for review.",
          );
        }
      } catch (err) {
        await ctx.blobs.delete(key).catch(() => {});
        throw err;
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  adminListProofRewards: defineAction({
    description:
      "Admin list of every proof-reward submission (newest first): who sent it, which task, Facebook username (Facebook only), proof screenshot, status and amount paid on Approve.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().min(0).default(0),
      search: z.string().trim().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      submissions: z.array(
        z.object({
          id: z.number(),
          userName: z.string(),
          userEmail: z.string(),
          kind: z.enum(["facebook_follow", "trustpilot_review"]),
          username: z.string().nullable(),
          imageUrl: z.string(),
          status: z.enum(["pending", "approved", "rejected"]),
          amountCents: z.number().nullable(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const where = pattern
        ? or(
            likeEscaped(schema.users.name, pattern),
            likeEscaped(schema.users.email, pattern),
            likeEscaped(schema.users.userCode, pattern),
            likeEscaped(schema.proofSubmissions.username, pattern),
            likeEscaped(schema.proofSubmissions.kind, pattern),
            likeEscaped(schema.proofSubmissions.status, pattern),
          )
        : undefined;
      const totalRows = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.proofSubmissions)
        .innerJoin(schema.users, eq(schema.proofSubmissions.userId, schema.users.id))
        .where(where);
      const joined = await db
        .select({ s: schema.proofSubmissions })
        .from(schema.proofSubmissions)
        .innerJoin(schema.users, eq(schema.proofSubmissions.userId, schema.users.id))
        .where(where)
        .orderBy(desc(schema.proofSubmissions.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, Number(totalRows[0]?.n ?? 0)));
      const rows = joined.map((x) => x.s);
      const userIds = [...new Set(rows.map((r) => r.userId))];
      const users = userIds.length
        ? await db.select().from(schema.users).where(inArray(schema.users.id, userIds))
        : [];
      const byId = new Map(users.map((u) => [u.id, u]));
      return {
        total: totalRows[0]?.n ?? 0,
        submissions: rows.map((r) => ({
          id: r.id,
          userName: byId.get(r.userId)?.name ?? "TapOne user",
          userEmail: byId.get(r.userId)?.email ?? "",
          kind: r.kind,
          username: r.username,
          imageUrl: r.imageUrl,
          status: r.status,
          amountCents: r.amountCents,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    },
  }),

  adminDecideProofReward: defineAction({
    description:
      "Admin decides a proof-reward submission. Approve credits the reward in full — the amount is read fresh from Admin → Settings at this moment, not at submit time — and the task disappears from that user's Redeem Code section forever. Reject credits nothing and the user may send a new proof. Only a pending submission can be decided, so an Approve can never pay twice.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
      decision: z.enum(["approved", "rejected"]),
    }),
    response: z.object({ ok: z.literal(true), amountCents: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.proofSubmissions)
        .where(eq(schema.proofSubmissions.id, args.id))
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error("Submission not found.");
      if (row.status !== "pending") {
        throw new Error("This submission has already been decided.");
      }
      const now = new Date();
      if (args.decision === "rejected") {
        // Audit fix #10 (crash atomicity): claim flip + History row
        // in ONE batch chained on changes()=1 — a crash can no
        // longer leave the proof rejected with no History row.
        // History only: no bell, no email (same as before).
        const note = `Proof rejected — ${row.kind === "facebook_follow" ? "Facebook follow" : "Trustpilot review"}`;
        const results = await db.batch([
          db
            .update(schema.proofSubmissions)
            .set({ status: "rejected", decidedAt: now })
            .where(
              and(
                eq(schema.proofSubmissions.id, row.id),
                eq(schema.proofSubmissions.status, "pending"),
              ),
            )
            .returning({ id: schema.proofSubmissions.id }),
          db.insert(schema.transactions).select(
            db
              .select({
                id: sql<number>`NULL`.as("id"),
                userId: sql<number>`${row.userId}`.as("user_id"),
                kind: sql<"proof_rejected">`'proof_rejected'`.as("kind"),
                amountCents: sql<number>`0`.as("amount_cents"),
                note: sql<string>`${note}`.as("note"),
                refId: sql<number | null>`NULL`.as("ref_id"),
                createdAt: sql<Date>`${now.getTime()}`.as("created_at"),
              })
              .from(schema.proofSubmissions)
              .where(and(eq(schema.proofSubmissions.id, row.id), sql`changes() = 1`)),
          ),
        ]);
        if (!(results[0] as { id: number }[] | undefined)?.[0])
          throw new Error("This submission has already been decided.");
        ctx.invalidateQueries();
        return { ok: true as const, amountCents: 0 };
      }
      // Approve: refuse if this user already has an approved row for
      // this task (e.g. two pending proofs decided in a row) — one
      // reward per user per task, ever.
      const approved = await db
        .select()
        .from(schema.proofSubmissions)
        .where(
          and(
            eq(schema.proofSubmissions.userId, row.userId),
            eq(schema.proofSubmissions.kind, row.kind),
            eq(schema.proofSubmissions.status, "approved"),
          ),
        )
        .limit(1);
      if (approved.length > 0) {
        throw new Error("This user has already received this reward.");
      }
      const settings = await getSettings(db);
      const amountCents = settingInt(
        settings,
        row.kind === "facebook_follow"
          ? "facebook_proof_amount_cents"
          : "trustpilot_proof_amount_cents",
      );
      if (amountCents < 0) throw new Error("The reward amount is not valid.");
      const users = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, row.userId))
        .limit(1);
      const target = users[0];
      if (!target) throw new Error("That user no longer exists.");
      const label =
        row.kind === "facebook_follow"
          ? "Facebook follow"
          : "Trustpilot review";
      // Audit fix #10 (crash atomicity): claim, credit, History row
      // and bell commit in ONE batch chained on changes()=1. The
      // claim itself carries the one-reward-per-task gate (NOT
      // EXISTS another approved row for this user+kind), so two
      // different pending proofs decided at once cannot both pay —
      // and a crash can no longer leave a proof approved with the
      // reward unpaid.
      const nowMs = now.getTime();
      const bellBody = `Your ${label} task was approved — $${(amountCents / 100).toFixed(2)} was added to your balance.`;
      const results = await db.batch([
        db
          .update(schema.proofSubmissions)
          .set({ status: "approved", amountCents, decidedAt: now })
          .where(
            and(
              eq(schema.proofSubmissions.id, row.id),
              eq(schema.proofSubmissions.status, "pending"),
              sql`NOT EXISTS (SELECT 1 FROM proof_submissions p2 WHERE p2.user_id = ${row.userId} AND p2.kind = ${row.kind} AND p2.status = 'approved' AND p2.id <> ${row.id})`,
            ),
          )
          .returning({ id: schema.proofSubmissions.id }),
        db
          .update(schema.users)
          .set({
            balanceCents: sql`${schema.users.balanceCents} + ${amountCents}`,
            totalEarnedCents: sql`${schema.users.totalEarnedCents} + ${amountCents}`,
          })
          .where(and(eq(schema.users.id, target.id), sql`changes() = 1`)),
        db.insert(schema.transactions).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              userId: sql<number>`${target.id}`.as("user_id"),
              kind: sql<"proof_reward">`'proof_reward'`.as("kind"),
              amountCents: sql<number>`${amountCents}`.as("amount_cents"),
              note: sql<string>`${`Proof reward — ${label}`}`.as("note"),
              refId: sql<number | null>`NULL`.as("ref_id"),
              createdAt: sql<Date>`${nowMs}`.as("created_at"),
            })
            .from(schema.users)
            .where(and(eq(schema.users.id, target.id), sql`changes() = 1`)),
        ),
        // Bell for THAT user only, same batch as the credit; target
        // "contact" = gift icon + opens Redeem Code (as before).
        db.insert(schema.announcements).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              kind: sql<"announcement">`'announcement'`.as("kind"),
              userId: sql<number | null>`${target.id}`.as("user_id"),
              title: sql<string>`'Proof reward approved'`.as("title"),
              body: sql<string>`${bellBody}`.as("body"),
              target: sql<string | null>`'contact'`.as("target"),
              expiresAt: sql<Date | null>`NULL`.as("expires_at"),
              createdAt: sql<Date>`${nowMs}`.as("created_at"),
              updatedAt: sql<Date>`${nowMs}`.as("updated_at"),
            })
            .from(schema.users)
            .where(and(eq(schema.users.id, target.id), sql`changes() = 1`)),
        ),
      ]);
      if (!(results[0] as { id: number }[] | undefined)?.[0]) {
        const fresh = await db
          .select({ status: schema.proofSubmissions.status })
          .from(schema.proofSubmissions)
          .where(eq(schema.proofSubmissions.id, row.id))
          .limit(1);
        if (fresh[0]?.status === "pending")
          throw new Error("This user has already received this reward.");
        throw new Error("This submission has already been decided.");
      }
      await checkLevelUps(db, target.id);
      await syncWeeklyCheckin(db, target.id);
      ctx.invalidateQueries();
      return { ok: true as const, amountCents };
    },
  }),

  // ------------------------------------------------ face verification
  //
  // Face verification at withdrawal (owner order 2026-12-02, scope
  // corrected the same day; DEFAULT changed 2026-12-02 ~01:45 PST —
  // the toggle is ON when it goes live, the owner turns it OFF from
  // Admin any time): when ON, EVERY unverified user — old or new,
  // first withdrawal or any later one — must complete a face scan
  // before their withdrawal can go through. The trigger is ONLY the
  // Continue click in Withdraw (see requestWithdrawal): nothing about
  // verification exists anywhere before it. The scan is TapOne's own
  // camera capture — NO third-party face-scan service and NO automatic
  // face-match verdict: the owner reviews each picture in Admin and
  // decides. Approve = verified forever; reject = the user can send a
  // new scan. The duplicate-picture check below catches the EXACT
  // same picture file sent from another account (SHA-256 of the file);
  // the same face in a different photo is NOT auto-detected — that
  // stays the owner's visual check in Admin.
  //
  // Four photos per submission (owner order 2026-12-02 ~02:32 PST):
  // one photo per direction step (left, right, up, down). The
  // "bring face closer" step takes no photo. The legacy image_url /
  // image_hash / duplicate_of_* columns always mirror the FIRST
  // photo (left), so rows written before migration 0041 keep
  // working.
  submitFaceVerification: defineAction({
    description:
      "Sends the user's face scan for the withdrawal check: FOUR camera photos — one for each direction step (left, right, up, down) — taken at the end of each verified movement. Only when the Admin toggle is ON and this user currently owes a scan. Each picture is hashed (SHA-256) and compared with every earlier scan — an exact match from another account on ANY of the four is flagged for the owner in Admin. The scan auto-submits from the guided capture screen; the verdict is the owner's manual review in Admin.",
    request: z.object({
      token: z.string().min(1).max(200),
      photos: z
        .array(
          z.object({
            direction: z.enum(["left", "right", "up", "down"]),
            imageDataBase64: z.string().min(1).max(3_000_000),
            imageMimeType: z.string().min(1).max(60),
          }),
        )
        .length(4),
    }),
    response: z.object({ ok: z.literal(true), duplicate: z.boolean() }),
    async handler(ctx, args) {
      const user = await requireUser(ctx, args.token);
      checkRateLimit("upload-user", String(user.id), 30, HOUR_MS, RATE_LIMIT_MESSAGE);
      const db = ctx.db<typeof schema>();
      const settings = await getSettings(db);
      if (!faceVerificationEnabledFrom(settings))
        throw new Error("Face verification is currently off.");
      if (user.faceVerified === 1)
        throw new Error("You are already verified.");
      if (user.faceVerificationStatus !== "required")
        throw new Error("No face verification is needed right now.");
      // The four photos must be exactly one per direction step.
      const directions = args.photos.map((p) => p.direction).sort();
      if (directions.join(",") !== "down,left,right,up")
        throw new Error("Four photos are needed — left, right, up and down.");
      const ordered = [...args.photos].sort(
        (a, b) => FACE_PHOTO_DIRECTIONS.indexOf(a.direction) - FACE_PHOTO_DIRECTIONS.indexOf(b.direction),
      );
      // Decode + validate every photo first, so a bad 4th photo fails
      // before anything is stored.
      const decoded: { direction: string; bytes: Buffer; mimeType: string; imageHash: string }[] = [];
      for (const photo of ordered) {
        const { bytes, mimeType } = decodeImageUpload(
          photo.imageDataBase64,
          photo.imageMimeType,
        );
        if (bytes.length === 0 || bytes.length > 2_200_000)
          throw new Error("That image is too large — please pick one under 2 MB.");
        decoded.push({
          direction: photo.direction,
          bytes,
          mimeType,
          imageHash: createHash("sha256").update(bytes).digest("hex"),
        });
      }
      // Duplicate-picture check (owner order 2026-12-02 ~01:43 PST,
      // extended 2026-12-02 ~02:32 PST to ALL FOUR photos): the
      // SHA-256 of each photo's exact bytes, compared with every scan
      // submitted before from ANOTHER account (pending, approved or
      // rejected — all of them). A photo matches when its hash equals
      // an earlier row's image_hash OR any hash in that row's
      // photos_json. The earliest match wins, per photo. The SAME
      // account re-sending its own pictures after a reject is NOT a
      // duplicate: it is the same account, and the owner expects the
      // user to be able to try again. (The queue is small — a full
      // scan of earlier rows is cheap and keeps the check correct for
      // photos stored only inside photos_json.)
      const prior = await db
        .select({
          userId: schema.faceVerifications.userId,
          userName: schema.users.name,
          email: schema.users.email,
          imageUrl: schema.faceVerifications.imageUrl,
          imageHash: schema.faceVerifications.imageHash,
          photosJson: schema.faceVerifications.photosJson,
        })
        .from(schema.faceVerifications)
        .innerJoin(schema.users, eq(schema.users.id, schema.faceVerifications.userId))
        .where(ne(schema.faceVerifications.userId, user.id))
        .orderBy(asc(schema.faceVerifications.createdAt), asc(schema.faceVerifications.id));
      const findDuplicate = (hash: string) => {
        for (const row of prior) {
          if (row.imageHash === hash)
            return { userId: row.userId, userName: row.userName, email: row.email, imageUrl: row.imageUrl };
          const hit = parseFacePhotosJson(row.photosJson).find((p) => p.imageHash === hash);
          if (hit)
            return { userId: row.userId, userName: row.userName, email: row.email, imageUrl: hit.imageUrl };
        }
        return null;
      };
      const [held] = await db
        .select()
        .from(schema.withdrawals)
        .where(
          and(
            eq(schema.withdrawals.userId, user.id),
            eq(schema.withdrawals.status, "awaiting_verification"),
          ),
        )
        .orderBy(desc(schema.withdrawals.id))
        .limit(1);
      // Store all four photos; the direction in the key keeps the
      // four uploads distinct even in the same millisecond.
      // #29 orphan cleanup: every key written is tracked, and any
      // failure before the batch commits deletes them all again.
      const stored: FacePhotoEntry[] = [];
      const storedKeys: string[] = [];
      try {
      for (const photo of decoded) {
        const dup = findDuplicate(photo.imageHash);
        const key = `face-verification/user-${user.id}-${randomBytes(16).toString("hex")}-${photo.direction}`;
        storedKeys.push(key);
        await ctx.blobs.put(key, photo.bytes, { contentType: photo.mimeType });
        const imageUrl = await ctx.blobs.getUrl(key);
        stored.push({
          direction: photo.direction,
          imageUrl,
          imageHash: photo.imageHash,
          duplicateOfUserId: dup?.userId ?? null,
          duplicateOfUsername: dup?.userName ?? null,
          duplicateOfEmail: dup?.email ?? null,
          duplicateOfImageUrl: dup?.imageUrl ?? null,
        });
      }
      // Legacy columns mirror the FIRST photo (left) so old readers
      // and old rows keep working; the first duplicate found (if any)
      // is mirrored the same way.
      const firstDup = stored.find((p) => p.duplicateOfUserId !== null);
      // Audit #42: guarded insert — two concurrent scans could
      // both pass the "required" check above and both land as
      // pending. The row lands only while the user still owes a
      // scan and has no pending scan; the status flip and the
      // Admin notification chain on changes()=1, and the loser
      // deletes its four photos below (no orphan blobs, no
      // second pending row, no duplicate notification).
      const statements: BatchItem<"sqlite">[] = [
        db.run(sql`
          INSERT INTO face_verifications
            (user_id, withdrawal_id, image_url, image_hash, photos_json, status,
             duplicate_of_user_id, duplicate_of_username, duplicate_of_email,
             duplicate_of_image_url, created_at)
          SELECT ${user.id}, ${held?.id ?? null}, ${stored[0]!.imageUrl},
                 ${stored[0]!.imageHash}, ${JSON.stringify(stored)}, 'pending',
                 ${firstDup?.duplicateOfUserId ?? null},
                 ${firstDup?.duplicateOfUsername ?? null},
                 ${firstDup?.duplicateOfEmail ?? null},
                 ${firstDup?.duplicateOfImageUrl ?? null}, ${Date.now()}
          WHERE EXISTS (
                  SELECT 1 FROM users
                  WHERE id = ${user.id}
                    AND face_verification_status = 'required'
                    AND face_verified = 0)
            AND NOT EXISTS (
                  SELECT 1 FROM face_verifications
                  WHERE user_id = ${user.id} AND status = 'pending')`) as never,
        db.run(sql`
          UPDATE users SET face_verification_status = 'pending'
          WHERE id = ${user.id} AND changes() = 1`) as never,
        // Admin notification for the owner (owner order 2026-12-02):
        // every face submission lands in Admin → Notifications at
        // once, with the user's name and email, so he sees it without
        // opening the Face verification tab. A duplicate picture is
        // called out in the queue itself (the tab shows the warning +
        // both pictures).
        db.run(sql`
          INSERT INTO admin_notifications
            (type, user_id, user_name, user_email, user_code, country_code,
             country_name, flag_emoji, ip, read, created_at)
          SELECT 'face_verification', ${user.id}, ${user.name}, ${user.email},
                 ${user.userCode}, ${user.countryCode}, ${user.countryName},
                 ${user.flagEmoji ?? flagFromCountryCode(user.countryCode)},
                 ${user.ip}, 0, ${Date.now()}
          WHERE changes() = 1`) as never,
      ];
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      const landed = await db
        .select({ id: schema.faceVerifications.id })
        .from(schema.faceVerifications)
        .where(eq(schema.faceVerifications.imageUrl, stored[0]!.imageUrl))
        .limit(1);
      if (landed.length !== 1)
        throw new Error("Your face verification is already waiting for review.");
      } catch (err) {
        for (const key of storedKeys)
          await ctx.blobs.delete(key).catch(() => {});
        throw err;
      }
      ctx.invalidateQueries();
      return { ok: true as const, duplicate: stored.some((p) => p.duplicateOfUserId !== null) };
    },
  }),

  adminListFaceVerifications: defineAction({
    description:
      "Admin face-verification queue: every scan submitted, pending first then newest, with the user's name, picture and withdrawal amount, plus the duplicate-picture flag (the earlier account's name, email and picture) when the exact same picture was sent from another account.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      // #70 Admin filter: pending / approved / rejected / all,
      // plus search by user name or email.
      status: z.enum(["pending", "approved", "rejected", "all"]).default("all"),
      search: z.string().max(200).default(""),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
    }),
    response: z.object({
      total: z.number(),
      items: z.array(
        z.object({
          id: z.number(),
          userId: z.number(),
          userName: z.string(),
          userEmail: z.string(),
          userPictureUrl: z.string().nullable(),
          imageUrl: z.string(),
          imageHash: z.string().nullable(),
          status: z.enum(["pending", "approved", "rejected"]),
          duplicateOfUserId: z.number().nullable(),
          duplicateOfUsername: z.string().nullable(),
          duplicateOfEmail: z.string().nullable(),
          duplicateOfImageUrl: z.string().nullable(),
          // The four direction photos (migration 0041). Old
          // single-photo rows carry one entry with direction "photo"
          // built from the legacy columns (see the handler).
          photos: z.array(
            z.object({
              direction: z.string(),
              imageUrl: z.string(),
              imageHash: z.string().nullable(),
              duplicateOfUserId: z.number().nullable(),
              duplicateOfUsername: z.string().nullable(),
              duplicateOfEmail: z.string().nullable(),
              duplicateOfImageUrl: z.string().nullable(),
            }),
          ),
          withdrawalAmountCents: z.number().nullable(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      // #37: pending first in SQL + server page + total — this
      // list refetches every 5s, so it must stay one page.
      // #70: status filter + name/email search, in SQL.
      const pattern = adminSearchPattern(args.search);
      const faceWhere = and(
        args.status === "all" ? undefined : eq(schema.faceVerifications.status, args.status),
        pattern ? or(likeEscaped(schema.users.name, pattern), likeEscaped(schema.users.email, pattern)) : undefined,
      );
      const [faceTotal] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.faceVerifications)
        .innerJoin(schema.users, eq(schema.faceVerifications.userId, schema.users.id))
        .where(faceWhere);
      const faceRows = await db
        .select({ face: schema.faceVerifications })
        .from(schema.faceVerifications)
        .innerJoin(schema.users, eq(schema.faceVerifications.userId, schema.users.id))
        .where(faceWhere)
        .orderBy(
          sql`case when ${schema.faceVerifications.status} = 'pending' then 0 else 1 end`,
          desc(schema.faceVerifications.id),
        )
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, Number(faceTotal?.n ?? 0)));
      const rows = faceRows.map((r) => r.face);
      const userIds = [...new Set(rows.map((r) => r.userId))];
      const usersArr = userIds.length
        ? await db
            .select({
              id: schema.users.id,
              name: schema.users.name,
              email: schema.users.email,
              pictureUrl: schema.users.pictureUrl,
            })
            .from(schema.users)
            .where(inArray(schema.users.id, userIds))
        : [];
      const byId = new Map(usersArr.map((u) => [u.id, u]));
      const withdrawalIds = rows
        .map((r) => r.withdrawalId)
        .filter((id): id is number => id != null);
      const wRows = withdrawalIds.length
        ? await db
            .select({
              id: schema.withdrawals.id,
              amountCents: schema.withdrawals.amountCents,
            })
            .from(schema.withdrawals)
            .where(inArray(schema.withdrawals.id, withdrawalIds))
        : [];
      const wById = new Map(wRows.map((w) => [w.id, w]));
      return {
        total: Number(faceTotal?.n ?? 0),
        items: rows.map((r) => {
          const u = byId.get(r.userId);
          // Four direction photos; old single-photo rows fall back to
          // the one legacy picture (direction "photo").
          const storedPhotos = parseFacePhotosJson(r.photosJson);
          const photos: FacePhotoEntry[] =
            storedPhotos.length > 0
              ? storedPhotos
              : [
                  {
                    direction: "photo",
                    imageUrl: r.imageUrl,
                    imageHash: r.imageHash ?? null,
                    duplicateOfUserId: r.duplicateOfUserId ?? null,
                    duplicateOfUsername: r.duplicateOfUsername ?? null,
                    duplicateOfEmail: r.duplicateOfEmail ?? null,
                    duplicateOfImageUrl: r.duplicateOfImageUrl ?? null,
                  },
                ];
          return {
            id: r.id,
            userId: r.userId,
            userName: u?.name ?? "TapOne user",
            userEmail: u?.email ?? "",
            userPictureUrl: u?.pictureUrl ?? null,
            imageUrl: r.imageUrl,
            imageHash: r.imageHash ?? null,
            status: r.status as "pending" | "approved" | "rejected",
            duplicateOfUserId: r.duplicateOfUserId ?? null,
            duplicateOfUsername: r.duplicateOfUsername ?? null,
            duplicateOfEmail: r.duplicateOfEmail ?? null,
            duplicateOfImageUrl: r.duplicateOfImageUrl ?? null,
            photos,
            withdrawalAmountCents:
              r.withdrawalId != null
                ? (wById.get(r.withdrawalId)?.amountCents ?? null)
                : null,
            createdAt: r.createdAt.toISOString(),
          };
        }),
      };
    },
  }),

  adminDecideFaceVerification: defineAction({
    description:
      "Admin decision on a face scan: Approve = the user is verified forever and their held withdrawal moves to the normal pending queue; Reject = the held withdrawal is refunded to the balance and the user can send a new scan. The user is told by bell notification AND email either way. The duplicate-face check is the owner's own review in Admin — there is no automatic face-match verdict.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
      decision: z.enum(["approved", "rejected"]),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.faceVerifications)
        .where(eq(schema.faceVerifications.id, args.id))
        .limit(1);
      if (!row) throw new Error("That verification was not found.");
      if (row.status !== "pending")
        throw new Error("That verification was already decided.");
      const [target] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, row.userId))
        .limit(1);
      if (!target) throw new Error("That user was not found.");
      const [held] =
        row.withdrawalId != null
          ? await db
              .select()
              .from(schema.withdrawals)
              .where(eq(schema.withdrawals.id, row.withdrawalId))
              .limit(1)
          : [];
      const now = new Date();
      const nowMs = now.getTime();
      const approved = args.decision === "approved";
      // Audit fix #10 (crash atomicity): the face claim, the held
      // withdrawal flip, the user flag, History rows, the refund and
      // the bell ALL commit in one db.batch, chained on changes()=1
      // so every step only runs when this call won the claim.
      // Before, the claims committed first and a crash before the
      // batch left a scan decided with no refund/history/bell and
      // no way to decide again. Every chained statement matches
      // exactly one row for the winner (the held flip is a CASE
      // no-op when the withdrawal is no longer awaiting, and the
      // refund amount is CASEd on the flip's marker note), so the
      // chain never breaks mid-batch; the conditional refund
      // History insert goes last.
      const statements: BatchItem<"sqlite">[] = [
        db
          .update(schema.faceVerifications)
          .set({ status: args.decision, decidedAt: now })
          .where(
            and(
              eq(schema.faceVerifications.id, row.id),
              eq(schema.faceVerifications.status, "pending"),
            ),
          )
          .returning({ id: schema.faceVerifications.id }),
      ];
      if (held) {
        statements.push(
          approved
            ? db
                .update(schema.withdrawals)
                .set({
                  status: sql`CASE WHEN ${schema.withdrawals.status} = 'awaiting_verification' THEN 'pending' ELSE ${schema.withdrawals.status} END`,
                })
                .where(and(eq(schema.withdrawals.id, held.id), sql`changes() = 1`))
            : db
                .update(schema.withdrawals)
                .set({
                  status: sql`CASE WHEN ${schema.withdrawals.status} = 'awaiting_verification' THEN 'rejected' ELSE ${schema.withdrawals.status} END`,
                  decidedAt: sql`CASE WHEN ${schema.withdrawals.status} = 'awaiting_verification' THEN ${nowMs} ELSE ${schema.withdrawals.decidedAt} END`,
                  adminNote: sql`CASE WHEN ${schema.withdrawals.status} = 'awaiting_verification' THEN 'Face verification rejected — please verify again.' ELSE ${schema.withdrawals.adminNote} END`,
                })
                .where(and(eq(schema.withdrawals.id, held.id), sql`changes() = 1`)),
        );
      }
      statements.push(
        db
          .update(schema.users)
          .set(
            approved
              ? { faceVerified: 1, faceVerificationStatus: "none" as const }
              : { faceVerificationStatus: "none" as const },
          )
          .where(and(eq(schema.users.id, target.id), sql`changes() = 1`)),
        // History row (amount 0 on purpose, as before).
        db.insert(schema.transactions).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              userId: sql<number>`${target.id}`.as("user_id"),
              kind: sql<"face_verification" | "face_verification_rejected">`${approved ? "face_verification" : "face_verification_rejected"}`.as("kind"),
              amountCents: sql<number>`0`.as("amount_cents"),
              note: sql<string>`${approved ? "Identity verified" : "Identity verification rejected"}`.as("note"),
              refId: sql<number | null>`NULL`.as("ref_id"),
              createdAt: sql<Date>`${nowMs}`.as("created_at"),
            })
            .from(schema.users)
            .where(and(eq(schema.users.id, target.id), sql`changes() = 1`)),
        ),
        // Bell for THAT user only, same batch as the decision.
        db.insert(schema.announcements).select(
          db
            .select({
              id: sql<number>`NULL`.as("id"),
              kind: sql<"face_verification">`'face_verification'`.as("kind"),
              userId: sql<number | null>`${target.id}`.as("user_id"),
              title: sql<string>`${approved ? "Identity verified" : "Verification rejected"}`.as("title"),
              body: sql<string>`${approved ? "Your face verification was approved — you can withdraw anytime now. Your withdrawal is now in the queue." : "Your face verification was rejected. The withdrawal amount has been returned to your balance — please verify again and request your withdrawal."}`.as("body"),
              target: sql<string | null>`'withdraw'`.as("target"),
              expiresAt: sql<Date | null>`NULL`.as("expires_at"),
              createdAt: sql<Date>`${nowMs}`.as("created_at"),
              updatedAt: sql<Date>`${nowMs}`.as("updated_at"),
            })
            .from(schema.users)
            .where(and(eq(schema.users.id, target.id), sql`changes() = 1`)),
        ),
      );
      if (!approved && held) {
        // Refund only when THIS batch flipped the held withdrawal
        // (its marker note proves it); otherwise +0 and no History
        // row — the held amount can never be refunded twice.
        const refunded = sql`EXISTS (SELECT 1 FROM withdrawals WHERE withdrawals.id = ${held.id} AND withdrawals.status = 'rejected' AND withdrawals.admin_note = 'Face verification rejected — please verify again.')`;
        statements.push(
          db
            .update(schema.users)
            .set({
              balanceCents: sql`${schema.users.balanceCents} + CASE WHEN ${refunded} THEN ${held.amountCents} ELSE 0 END`,
            })
            .where(and(eq(schema.users.id, target.id), sql`changes() = 1`)),
          db.insert(schema.transactions).select(
            db
              .select({
                id: sql<number>`NULL`.as("id"),
                userId: sql<number>`${target.id}`.as("user_id"),
                kind: sql<"withdrawal_refund">`'withdrawal_refund'`.as("kind"),
                amountCents: sql<number>`${held.amountCents}`.as("amount_cents"),
                note: sql<string>`${`Withdrawal refunded — face verification rejected (${held.id})`}`.as("note"),
                refId: sql<number | null>`NULL`.as("ref_id"),
                createdAt: sql<Date>`${nowMs}`.as("created_at"),
              })
              .from(schema.users)
              .where(
                and(
                  eq(schema.users.id, target.id),
                  sql`changes() = 1`,
                  refunded,
                ),
              ),
          ),
        );
      }
      const [first, ...rest] = statements;
      const results = first ? await db.batch([first, ...rest]) : [];
      if (!(results[0] as { id: number }[] | undefined)?.[0])
        throw new Error("That verification was already decided.");
      await sendFaceVerificationEmail(target, args.decision);
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  adminDeleteFaceVerification: defineAction({
    description:
      "Admin-only: permanently deletes one face verification's photo files and its record (and any duplicate-picture pointers to those photos in other records) — nothing else. The user's verified status never changes: an approved user stays verified and never has to verify again. Deleting a pending scan leaves that unverified user able to send a new scan (a withdrawal still held for verification stays held). Nothing of it stays in the Admin face-verification list.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true), deletedPhotos: z.number() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .select()
        .from(schema.faceVerifications)
        .where(eq(schema.faceVerifications.id, args.id))
        .limit(1);
      if (!row) throw new Error("That verification was not found.");
      const [target] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, row.userId))
        .limit(1);

      // This record's OWN photos only (legacy column + photos_json).
      // duplicateOfImageUrl points at another account's photo and is
      // never deleted here.
      const ownUrls = [
        ...new Set(
          [row.imageUrl, ...parseFacePhotosJson(row.photosJson).map((p) => p.imageUrl)].filter(
            (u) => u !== "",
          ),
        ),
      ];
      const blobKeyOf = (url: string): string | null => {
        const at = url.indexOf("/blobs/");
        if (at < 0) return null;
        try {
          const key = decodeURIComponent(url.slice(at + "/blobs/".length).split(/[?#]/)[0] ?? "");
          return key.startsWith("face-verification/") ? key : null;
        } catch {
          return null;
        }
      };
      const keys = [...new Set(ownUrls.map(blobKeyOf).filter((k): k is string => k !== null))];
      // Photos first: if the record delete then fails, the admin can
      // simply press Delete again (blob delete is idempotent) — a
      // deleted record must never leave its photos behind.
      for (const key of keys) await ctx.blobs.delete(key);

      const others = await db
        .select()
        .from(schema.faceVerifications)
        .where(ne(schema.faceVerifications.id, row.id));
      const mine = others.filter((r) => r.userId === row.userId);
      const remainingApproved = mine.some((r) => r.status === "approved");
      const remainingPending = mine.some((r) => r.status === "pending");
      const [held] = await db
        .select()
        .from(schema.withdrawals)
        .where(
          and(
            eq(schema.withdrawals.userId, row.userId),
            eq(schema.withdrawals.status, "awaiting_verification"),
          ),
        )
        .limit(1);

      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.faceVerifications).where(eq(schema.faceVerifications.id, row.id)),
      ];
      // Scrub duplicate-picture pointers to the deleted photos in
      // other records, so no Admin card links to a deleted photo.
      const gone = new Set(ownUrls);
      for (const other of others) {
        const photos = parseFacePhotosJson(other.photosJson);
        const scrubbed = photos.map((p) =>
          p.duplicateOfImageUrl !== null && gone.has(p.duplicateOfImageUrl)
            ? { ...p, duplicateOfUserId: null, duplicateOfUsername: null, duplicateOfEmail: null, duplicateOfImageUrl: null }
            : p,
        );
        const legacyGone =
          other.duplicateOfImageUrl !== null && gone.has(other.duplicateOfImageUrl);
        if (legacyGone || JSON.stringify(scrubbed) !== JSON.stringify(photos)) {
          statements.push(
            db
              .update(schema.faceVerifications)
              .set({
                ...(other.photosJson ? { photosJson: JSON.stringify(scrubbed) } : {}),
                ...(legacyGone
                  ? {
                      duplicateOfUserId: null,
                      duplicateOfUsername: null,
                      duplicateOfEmail: null,
                      duplicateOfImageUrl: null,
                    }
                  : {}),
              })
              .where(eq(schema.faceVerifications.id, other.id)),
          );
        }
      }
      // No record left for this user: their face-scan alerts go too,
      // so nothing of the deleted verification shows in Admin.
      if (mine.length === 0) {
        statements.push(
          db
            .delete(schema.adminNotifications)
            .where(
              and(
                eq(schema.adminNotifications.userId, row.userId),
                eq(schema.adminNotifications.type, "face_verification"),
              ),
            ),
        );
      }
      // Delete removes ONLY the photos and this card (owner order
      // 2026-12-15): faceVerified is NEVER touched, so an approved
      // user stays verified forever and is never asked to verify
      // again. Only the scan-owed status is kept consistent so an
      // unverified user is never stuck: another pending scan still
      // standing stays "pending"; a verified user owes nothing
      // ("none"); an unverified user whose withdrawal is still held
      // owes a new scan ("required") and can send one; otherwise
      // "none". Same for pending, approved and rejected cards.
      if (target) {
        statements.push(
          db
            .update(schema.users)
            .set({
              faceVerificationStatus: remainingPending
                ? "pending"
                : target.faceVerified === 1 || remainingApproved
                  ? "none"
                  : held
                    ? "required"
                    : "none",
            })
            .where(eq(schema.users.id, target.id)),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true as const, deletedPhotos: keys.length };
    },
  }),

  // ----------------------------------------------------- route words
  checkRouteWord: defineAction({
    description:
      "Public route check: given the hash word a visitor typed, says only whether it opens the Admin panel, the promoter panel, or nothing. The current route words themselves are never returned. Wrong guesses are rate limited per connection.",
    request: z.object({ word: z.string().max(60) }),
    response: z.object({
      kind: z.enum(["admin", "panel", "none"]),
    }),
    async handler(ctx, args) {
      const ip = (ctx as { clientIp?: unknown }).clientIp;
      const key = typeof ip === "string" && ip ? ip : "unknown";
      // Fix #32: over-limit connections wait in queue (see
      // routeWordGate) instead of being refused outright — the
      // correct word always opens, guessing stays slow.
      await routeWordGate(key);
      const db = ctx.db<typeof schema>();
      const { adminRouteWord, panelRouteWord } = await ensureRouteWords(
        db,
        await getSettings(db),
      );
      if (args.word === adminRouteWord) return { kind: "admin" as const };
      if (args.word === panelRouteWord) return { kind: "panel" as const };
      recordRouteWordMiss(key);
      return { kind: "none" as const };
    },
  }),

  adminGetRouteWords: defineAction({
    description:
      "Admin-only: returns the current Admin route word and promoter panel route word for Admin → Settings → Route words and the promoter panel link shown in Admin.",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({
      adminRouteWord: z.string(),
      panelRouteWord: z.string(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      return ensureRouteWords(db, await getSettings(db));
    },
  }),

  adminUpdateRouteWords: defineAction({
    description:
      "Admin-only: changes the Admin route word and/or the promoter panel route word. Words must be 3-30 characters of lowercase letters, numbers and hyphens (not starting/ending with a hyphen), must not collide with existing site routes (app, terms, privacy) or with each other. The old word stops working as soon as the new one is saved.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      adminRouteWord: z.string().trim().min(1).max(60),
      panelRouteWord: z.string().trim().min(1).max(60),
    }),
    response: z.object({
      adminRouteWord: z.string(),
      panelRouteWord: z.string(),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const adminRouteWord = validRouteWord(args.adminRouteWord);
      if (!adminRouteWord)
        throw new Error(
          "Admin route word must be 3-30 characters: lowercase letters, numbers and hyphens only, not starting or ending with a hyphen, and not app, terms or privacy.",
        );
      const panelRouteWord = validRouteWord(args.panelRouteWord);
      if (!panelRouteWord)
        throw new Error(
          "Panel route word must be 3-30 characters: lowercase letters, numbers and hyphens only, not starting or ending with a hyphen, and not app, terms or privacy.",
        );
      if (adminRouteWord === panelRouteWord)
        throw new Error(
          "The Admin word and the panel word cannot be the same. Choose two different words.",
        );
      const db = ctx.db<typeof schema>();
      // Keep every owner link word distinct (fix #58): a route word
      // may not reuse the health link word, or the links confuse.
      const healthWord = await ensureHealthWord(db, await getSettings(db));
      if (adminRouteWord === healthWord || panelRouteWord === healthWord)
        throw new Error(
          "That word is already your health link word. Choose a different word.",
        );
      await saveSetting(db, "admin_route_word", adminRouteWord);
      await saveSetting(db, "panel_route_word", panelRouteWord);
      ctx.invalidateQueries();
      return { adminRouteWord, panelRouteWord };
    },
  }),

  adminGetHealthWord: defineAction({
    description:
      "Admin-only: returns the current health link word for Admin → Settings → Health link. The health page answers at /<word>; the word is generated once (never a guessable default) and shown only here.",
    request: z.object({ adminToken: z.string().min(1).max(200) }),
    response: z.object({ healthWord: z.string() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      return { healthWord: await ensureHealthWord(db, await getSettings(db)) };
    },
  }),

  adminUpdateHealthWord: defineAction({
    description:
      "Admin-only: changes the health link end word (fix #58). The word must be 3-30 characters of lowercase letters, numbers and hyphens (not starting/ending with a hyphen), must not be a word the server already owns (actions, blobs, assets, callbacks, …) and must differ from the Admin/panel route words. The old health link stops answering as soon as the new word is saved.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      healthWord: z.string().trim().min(1).max(60),
    }),
    response: z.object({ healthWord: z.string() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const healthWord = validHealthWord(args.healthWord);
      if (!healthWord)
        throw new Error(
          "Health link word must be 3-30 characters: lowercase letters, numbers and hyphens only, not starting or ending with a hyphen, and not a word the website already uses (like actions or blobs).",
        );
      const db = ctx.db<typeof schema>();
      const { adminRouteWord, panelRouteWord } = routeWordsFrom(
        await getSettings(db),
      );
      if (healthWord === adminRouteWord || healthWord === panelRouteWord)
        throw new Error(
          "That word is already your Admin or panel link word. Choose a different word.",
        );
      await saveSetting(db, "health_link_word", healthWord);
      ctx.invalidateQueries();
      return { healthWord };
    },
  }),

  // ------------------------------------------------- promoter panels
  adminSearchPromoterUsers: defineAction({
    description:
      "Admin-only user search for creating a promoter panel: matches email, username or user code (contains, case-insensitive), verified accounts only, newest first, max 20. Each result says whether that user already has a panel.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      query: z.string().trim().min(1).max(120),
    }),
    response: z.object({
      users: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          email: z.string(),
          userCode: z.string(),
          countryName: z.string().nullable(),
          flagEmoji: z.string().nullable(),
          hasPanel: z.boolean(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern =
        "%" +
        args.query.toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c) +
        "%";
      const phrase = adminFtsPhrase(args.query);
      const rows = await db
        .select()
        .from(schema.users)
        .where(
          and(
            eq(schema.users.emailVerified, 1),
            phrase
              ? sql`${schema.users.id} IN (SELECT rowid FROM users_fts WHERE users_fts MATCH ${phrase})`
              : undefined,
            or(
              sql`lower(${schema.users.email}) like ${pattern} escape '\\'`,
              sql`lower(${schema.users.name}) like ${pattern} escape '\\'`,
              sql`lower(${schema.users.userCode}) like ${pattern} escape '\\'`,
            ),
          ),
        )
        .orderBy(desc(schema.users.id))
        .limit(20);
      // #22: panel check only for the found users, not every panel.
      const panels = rows.length
        ? await db
            .select({ userId: schema.promoterPanels.userId })
            .from(schema.promoterPanels)
            .where(
              inArray(
                schema.promoterPanels.userId,
                rows.map((u) => u.id),
              ),
            )
        : [];
      const withPanel = new Set(panels.map((p) => p.userId));
      return {
        users: rows.map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          userCode: u.userCode,
          countryName: u.countryName ?? null,
          flagEmoji: u.flagEmoji ?? null,
          hasPanel: withPanel.has(u.id),
        })),
      };
    },
  }),

  adminListPromoterPanels: defineAction({
    description:
      "Admin-only promoter panels, server-paged with search (#21): panel ID, owner user (name + email), created date, and an invite summary (total invites, valid invites, total commission). Stats are batched SQL aggregates for the page (#22), never per-panel queries. Passwords are never returned.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      limit: z.number().int().positive().max(200).default(50),
      offset: z.number().int().nonnegative().default(0),
      search: z.string().max(200).default(""),
    }),
    response: z.object({
      total: z.number(),
      panels: z.array(
        z.object({
          id: z.number(),
          loginId: z.string(),
          userId: z.number(),
          userName: z.string(),
          userEmail: z.string(),
          createdAt: z.string(),
          suspended: z.boolean(),
          totalInvites: z.number(),
          validInvites: z.number(),
          totalCommissionCents: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const pattern = adminSearchPattern(args.search);
      const phrase = adminFtsPhrase(args.search);
      const where = pattern
        ? and(
            or(
              likeEscaped(schema.promoterPanels.loginId, pattern),
              phrase
                ? sql`${schema.users.id} IN (SELECT rowid FROM users_fts WHERE users_fts MATCH ${phrase})`
                : undefined,
            ),
            or(
              likeEscaped(schema.promoterPanels.loginId, pattern),
              likeEscaped(schema.users.name, pattern),
              likeEscaped(schema.users.email, pattern),
              likeEscaped(schema.users.userCode, pattern),
            ),
          )
        : undefined;
      const [totalRows] = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.promoterPanels)
        .leftJoin(schema.users, eq(schema.promoterPanels.userId, schema.users.id))
        .where(where);
      const total = Number(totalRows?.n ?? 0);
      const panels = await db
        .select({
          id: schema.promoterPanels.id,
          loginId: schema.promoterPanels.loginId,
          userId: schema.promoterPanels.userId,
          createdAt: schema.promoterPanels.createdAt,
          suspended: schema.promoterPanels.suspended,
          userName: schema.users.name,
          userEmail: schema.users.email,
        })
        .from(schema.promoterPanels)
        .leftJoin(schema.users, eq(schema.promoterPanels.userId, schema.users.id))
        .where(where)
        .orderBy(desc(schema.promoterPanels.id))
        .limit(args.limit)
        .offset(clampedAdminOffset(args.offset, args.limit, total));
      const ownerIds = panels.map((panel) => panel.userId);
      const inviteCounts = new Map<number, number>();
      const validCounts = new Map<number, number>();
      const commission = new Map<number, number>();
      if (ownerIds.length) {
        for (const r of await db
          .select({
            referrerId: schema.users.referredById,
            n: sql<number>`count(*)`,
          })
          .from(schema.users)
          .where(inArray(schema.users.referredById, ownerIds))
          .groupBy(schema.users.referredById))
          if (r.referrerId != null)
            inviteCounts.set(r.referrerId, Number(r.n));
        for (const r of await db
          .select({
            referrerId: schema.users.referredById,
            n: sql<number>`count(distinct ${schema.users.id})`,
          })
          .from(schema.users)
          .innerJoin(
            schema.withdrawals,
            and(
              eq(schema.withdrawals.userId, schema.users.id),
              eq(schema.withdrawals.status, "approved"),
            ),
          )
          .where(inArray(schema.users.referredById, ownerIds))
          .groupBy(schema.users.referredById))
          if (r.referrerId != null)
            validCounts.set(r.referrerId, Number(r.n));
        for (const r of await db
          .select({
            userId: schema.transactions.userId,
            total: sql<number>`coalesce(sum(${schema.transactions.amountCents}), 0)`,
          })
          .from(schema.transactions)
          .where(
            and(
              inArray(schema.transactions.userId, ownerIds),
              eq(schema.transactions.kind, "affiliate_earning"),
            ),
          )
          .groupBy(schema.transactions.userId))
          commission.set(r.userId, Number(r.total));
        for (const r of await db
          .select({
            userId: schema.adminAdjustments.userId,
            total: sql<number>`coalesce(sum(${schema.adminAdjustments.deltaCents}), 0)`,
          })
          .from(schema.adminAdjustments)
          .where(
            and(
              inArray(schema.adminAdjustments.userId, ownerIds),
              eq(schema.adminAdjustments.kind, "affiliate_cents"),
            ),
          )
          .groupBy(schema.adminAdjustments.userId))
          commission.set(
            r.userId,
            (commission.get(r.userId) ?? 0) + Number(r.total),
          );
      }
      return {
        total,
        panels: panels.map((panel) => ({
          id: panel.id,
          loginId: panel.loginId,
          userId: panel.userId,
          userName: panel.userName ?? "(deleted user)",
          userEmail: panel.userEmail ?? "",
          createdAt: panel.createdAt.toISOString(),
          suspended: panel.suspended === 1,
          totalInvites: inviteCounts.get(panel.userId) ?? 0,
          validInvites: validCounts.get(panel.userId) ?? 0,
          totalCommissionCents: Math.max(
            0,
            commission.get(panel.userId) ?? 0,
          ),
        })),
      };
    },
  }),

  adminCreatePromoterPanel: defineAction({
    description:
      "Admin-only: creates a promoter panel for an existing verified user with the owner-chosen panel login ID and password (stored only as a scrypt hash). One panel per user; panel IDs are unique case-insensitively.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      userId: z.number().int().positive(),
      loginId: z
        .string()
        .trim()
        .regex(
          /^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/,
          "Panel ID must be 3-40 characters: letters, numbers, dot, underscore or hyphen.",
        ),
      password: z.string().min(6).max(200),
    }),
    response: z.object({ id: z.number(), loginId: z.string() }),
    async handler(ctx, args) {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const users = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, args.userId))
        .limit(1);
      const user = users[0];
      if (!user || user.emailVerified !== 1)
        throw new Error("User not found. Search again and pick the user.");
      const existing = await db
        .select()
        .from(schema.promoterPanels)
        .where(eq(schema.promoterPanels.userId, args.userId))
        .limit(1);
      if (existing[0])
        throw new Error(
          `This user already has a promoter panel (ID: ${existing[0].loginId}). Delete that panel first if you want to make a new one.`,
        );
      const clash = await db
        .select()
        .from(schema.promoterPanels)
        .where(
          sql`lower(${schema.promoterPanels.loginId}) = ${args.loginId.toLowerCase()}`,
        )
        .limit(1);
      if (clash[0])
        throw new Error("That panel ID is already taken. Choose another ID.");
      try {
        const inserted = await db
          .insert(schema.promoterPanels)
          .values({
            userId: args.userId,
            loginId: args.loginId,
            passwordHash: await hashPassword(args.password),
          })
          .returning({ id: schema.promoterPanels.id });
        ctx.invalidateQueries();
        return { id: inserted[0]?.id ?? 0, loginId: args.loginId };
      } catch {
        throw new Error(
          "That panel ID is already taken, or this user already has a panel. Refresh and check the list.",
        );
      }
    },
  }),

  adminChangePromoterPanelPassword: defineAction({
    description:
      "Admin-only: sets a new password for a promoter panel (stored only as a scrypt hash) and signs out every existing panel session, so the old password and old sign-ins stop working at once.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      panelId: z.number().int().positive(),
      password: z.string().min(6).max(200),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const panels = await db
        .select()
        .from(schema.promoterPanels)
        .where(eq(schema.promoterPanels.id, args.panelId))
        .limit(1);
      if (!panels[0]) throw new Error("Panel not found. Refresh the list.");
      const passwordHash = await hashPassword(args.password);
      // One batch (#43): new password + session revoke together;
      // panel sign-in's guarded insert refuses a login that
      // verified the old password but lands after this batch.
      await db.batch([
        db
          .update(schema.promoterPanels)
          .set({ passwordHash, updatedAt: new Date() })
          .where(eq(schema.promoterPanels.id, args.panelId)),
        db
          .delete(schema.promoterPanelSessions)
          .where(eq(schema.promoterPanelSessions.panelId, args.panelId)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  adminSetPromoterPanelSuspended: defineAction({
    description:
      "Admin-only emergency ON/OFF for one promoter panel (owner fix #42): suspending signs the promoter out everywhere at once and blocks panel sign-in until the owner turns it back ON. The promoter's TapOne account, invites and commission are untouched either way.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      panelId: z.number().int().positive(),
      suspended: z.boolean(),
    }),
    response: z.object({ ok: z.literal(true), suspended: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; suspended: boolean }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const panels = await db
        .select({ id: schema.promoterPanels.id })
        .from(schema.promoterPanels)
        .where(eq(schema.promoterPanels.id, args.panelId))
        .limit(1);
      if (!panels[0]) throw new Error("Panel not found. Refresh the list.");
      // One batch (#43): suspend + sign-out-everywhere together;
      // panel sign-in's guarded insert refuses a login that
      // verified before the suspend but lands after it.
      const statements: unknown[] = [
        db
          .update(schema.promoterPanels)
          .set({ suspended: args.suspended ? 1 : 0, updatedAt: new Date() })
          .where(eq(schema.promoterPanels.id, args.panelId)),
      ];
      if (args.suspended)
        statements.push(
          db
            .delete(schema.promoterPanelSessions)
            .where(eq(schema.promoterPanelSessions.panelId, args.panelId)),
        );
      const [first, ...rest] = statements;
      await db.batch([first, ...rest] as never);
      ctx.invalidateQueries();
      return { ok: true, suspended: args.suspended };
    },
  }),

  adminDeletePromoterPanel: defineAction({
    description:
      "Admin-only: deletes a promoter panel and all its sign-in sessions. The promoter's TapOne account, invites and commission are untouched — only the panel login goes away.",
    request: z.object({
      adminToken: z.string().min(1).max(200),
      panelId: z.number().int().positive(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      await requireAdmin(ctx, args.adminToken);
      const db = ctx.db<typeof schema>();
      const existingPanel = await db
        .select({ id: schema.promoterPanels.id })
        .from(schema.promoterPanels)
        .where(eq(schema.promoterPanels.id, args.panelId))
        .limit(1);
      if (!existingPanel[0]) throw new Error("That promoter panel no longer exists — refresh and try again.");
      await db.batch([
        db
          .delete(schema.promoterPanelSessions)
          .where(eq(schema.promoterPanelSessions.panelId, args.panelId)),
        db
          .delete(schema.promoterPanels)
          .where(eq(schema.promoterPanels.id, args.panelId)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  promoterPanelLogin: defineAction({
    description:
      "Promoter panel sign-in with the owner-set panel ID + password. Wrong ID and wrong password give the same generic error; 5 wrong attempts lock that connection for that panel ID for 15 minutes (same lockout as user/admin logins). Returns a panel session token (separate from user sessions) plus the full panel dashboard.",
    request: z.object({
      loginId: z.string().trim().min(1).max(60),
      password: z.string().min(1).max(200),
    }),
    response: z.object({
      panelToken: z.string(),
      dashboard: promoterDashboardShape,
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Fix #13: per panel-ID+IP lock, like the other logins — a
      // stranger cannot lock the real promoter out of their panel.
      const lockKey = `panel:${args.loginId.toLowerCase()}`;
      const loginIp = clientIpFromCtx(ctx);
      await loginAttemptGate(lockKey);
      checkLoginLockout(lockKey, loginIp);
      const panels = await db
        .select()
        .from(schema.promoterPanels)
        .where(
          sql`lower(${schema.promoterPanels.loginId}) = ${args.loginId.toLowerCase()}`,
        )
        .limit(1);
      const panel = panels[0];
      const ok = await verifyPassword(
        args.password,
        panel?.passwordHash ?? PROMOTER_DUMMY_HASH,
      );
      if (!panel || !ok) {
        recordLoginFailure(lockKey, loginIp);
        throw new Error("Wrong panel ID or password.");
      }
      clearLoginFailures(lockKey, loginIp);
      // Suspended panel (owner fix #42): checked only AFTER the
      // password proves correct, so a stranger cannot probe which
      // panels are suspended. No session is issued.
      if (panel.suspended === 1)
        throw new Error("This promoter panel is suspended.");
      const owners = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, panel.userId))
        .limit(1);
      const owner = owners[0];
      if (!owner) throw new Error("Wrong panel ID or password.");
      const panelToken = randomBytes(32).toString("hex");
      // Guarded insert (#43): still unsuspended and still on the
      // password hash just verified, at insert time.
      if (
        !(await insertPanelSessionIfCurrent(
          db,
          panelToken,
          panel.id,
          panel.passwordHash,
        ))
      )
        throw new Error("This promoter panel is suspended.");
      return {
        panelToken,
        dashboard: await promoterPanelDashboard(db, panel, owner),
      };
    },
  }),

  promoterPanelDashboard: defineAction({
    description:
      "The signed-in promoter's panel data (statistics + direct invitees with valid scene + their invitees shown but never counted). Names, countries, earnings and withdrawals only — no emails, no Offer Tokens.",
    request: z.object({ panelToken: z.string().min(1).max(200) }),
    response: z.object({ dashboard: promoterDashboardShape }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { panel, owner } = await requirePromoterPanel(db, args.panelToken);
      return { dashboard: await promoterPanelDashboard(db, panel, owner) };
    },
  }),

  promoterPanelLogout: defineAction({
    description: "Signs out of a promoter panel (deletes the panel session).",
    request: z.object({ panelToken: z.string().min(1).max(200) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.promoterPanelSessions)
        .where(eq(schema.promoterPanelSessions.token, args.panelToken));
      return { ok: true };
    },
  }),

} satisfies ActionsModule;
