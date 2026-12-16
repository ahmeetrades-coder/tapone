// TapOne standalone server — runs the SAME actions module (./actions.ts)
// outside the Muse artifact runtime, on any Bun host (FadeHost, a VPS, …).
//
//   bun install
//   bun run build            # client -> client/dist/
//   bun run start            # this file
//
// Environment:
//   PORT           listen port (default 3000; FadeHost injects its own)
//   HOST           listen host (default 0.0.0.0)
//   DATABASE_PATH  SQLite file (default ./app.db; on FadeHost use
//                  /data/app.db so the database survives redeploys on the
//                  persistent disk — the app directory there is read-only)
//   CLIENT_DIR     static client build to serve (default ./client/dist)
//
// Behaviour:
//   POST /actions { action, args }  — the exact envelope the built client
//     sends (see @hatch/space-sdk/client): 200 { data } on success,
//     non-2xx { error: { message, issues? } } on failure.
//   GET  /blobs/<key>               — files stored through ctx.blobs
//     (profile pictures), kept next to the database file.
//   GET  /theoremreach-callback?…   — TheoremReach's server-to-server
//     reward callback; dispatched to the theoremReachCallback action
//     with the raw signed URL so the action can verify the signature.
//   GET  /pubscale-callback?…      — PubScale's server-to-server reward
//     callback; dispatched to the pubscaleCallback action.
//   GET  /pubscale-chargeback?…    — PubScale's chargeback/reversal
//     callback; dispatched to the pubscaleChargeback action, which
//     deducts only what the matching reward callback credited.
//   GET  /partner-callback/gemiad?… — GemiAd (GemiWall) server-to-server
//     reward + reversal callback; dispatched to the gemiadCallback
//     action, which verifies the plain SHA256(userId + offerId + txId
//     + secretKey) signature. Must stay above the generic
//     /partner-callback/<key> branch below.
//   GET|POST /partner-callback/<key>?… — reward callback for any
//     partner the owner configured in Admin → Partner Callbacks;
//     dispatched to the partnerCallback action with every query
//     parameter verbatim (the saved config says which ones mean user
//     ID, transaction ID, payout and signature).
//   GET  /<health word>             — real health check (fix #58):
//     200 JSON only when the database is readable and the website
//     files are present, 503 otherwise. The end word defaults to
//     "health" and the owner can change it in Admin → Settings.
//   GET  /*                         — static files from CLIENT_DIR with an
//     index.html fallback (the app is a hash-routed single page).
//   in-process — the same job space.json schedules inside Muse.
//
// The ctx handed to the actions mirrors the runtime contract: ctx.db is a
// Drizzle accessor over bun:sqlite (the actions only use the portable
// select/insert/update/delete/run/all/get/batch surface), ctx.blobs is a
// directory on disk, ctx.invalidateQueries is a no-op (a standalone page
// refetches on its own), and agent/inference/tool calls throw — TapOne's
// actions never use them.

import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { z, type BlobClient, type Ctx } from "@hatch/space-sdk";
import { Actions, backfillContestPrizeLifetime } from "./actions";
import { applyPendingRestore, buildBackupZip, stageRestore } from "./backup";
import {
  ensureAuditTable,
  isAuditedAdminAction,
  listAdminAudit,
  recordAdminAudit,
} from "./auditLog";
import * as schema from "./schema";

// ------------------------------------------------------------------ config

const PORT = Number.parseInt(process.env.PORT ?? "3000", 10) || 3000;
const HOST = process.env.HOST ?? "0.0.0.0";
const DB_PATH = resolve(process.env.DATABASE_PATH ?? "app.db");
const CLIENT_DIR = resolve(process.env.CLIENT_DIR ?? "client/dist");
const BLOBS_DIR = `${DB_PATH}.blobs`;
const MIGRATIONS_DIR = resolve("drizzle");

// ------------------------------------------------------- database + migrate

mkdir(dirname(DB_PATH), { recursive: true });
// Restore safety (fix #12): a backup staged from Admin is applied
// here, before the database opens — never under a live handle.
applyPendingRestore(DB_PATH, BLOBS_DIR);
const sqlite = new Database(DB_PATH, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec("PRAGMA foreign_keys = ON;");

// Apply any drizzle/*.sql migration that has not run yet, in filename
// order. Applied files are tracked by name in a bookkeeping table the
// standalone server owns (the Muse runtime keeps its own journal in
// __drizzle_migrations; both record the same files, so a database copied
// from the live artifact is recognised as fully migrated by name).
function applyMigrations(): string[] {
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS __standalone_migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );
  const done = new Set(
    sqlite
      .query("SELECT name FROM __standalone_migrations")
      .all()
      .map((r) => (r as { name: string }).name),
  );
  // A database copied from the Muse runtime already ran every migration
  // that existed then; its journal stores hashes, not names, so seed the
  // bookkeeping from the file list position: if __drizzle_migrations has
  // N rows, the first N migration files (in order) are already applied.
  const journal = sqlite
    .query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    .get();
  const files = existsSync(MIGRATIONS_DIR)
    ? readdirSync(MIGRATIONS_DIR)
        .filter((f: string) => f.endsWith(".sql"))
        .sort()
    : [];
  if (journal) {
    const rows = sqlite.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get() as {
      n: number;
    };
    files.slice(0, rows.n).forEach((f: string) => done.add(f));
  }
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sqlText = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const stmt of sqlText.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) sqlite.exec(trimmed);
    }
    sqlite
      .query("INSERT INTO __standalone_migrations (name, applied_at) VALUES (?, ?)")
      .run(file, Date.now());
    applied.push(file);
  }
  return applied;
}

const newlyApplied = applyMigrations();
if (newlyApplied.length > 0) {
  console.log(`[tapone] applied migrations: ${newlyApplied.join(", ")}`);
}

// Admin audit log table (fix #40): migration 0055 creates it; this
// IF NOT EXISTS keeps recording working even if a restored/older
// database predates the migration.
ensureAuditTable(sqlite);

const rawDb = drizzle(sqlite, { schema });

// The portable SpaceDb surface also includes `batch`, which the
// bun-sqlite driver does not implement: run the statements one by one
// inside a real SQLite transaction so a batch stays atomic.
async function batchImpl(statements: readonly unknown[]): Promise<unknown[]> {
  sqlite.exec("BEGIN");
  try {
    const results: unknown[] = [];
    for (const stmt of statements) results.push(await stmt);
    sqlite.exec("COMMIT");
    return results;
  } catch (err) {
    sqlite.exec("ROLLBACK");
    throw err;
  }
}

const db = new Proxy(rawDb, {
  get(target, prop) {
    if (prop === "batch") return batchImpl;
    const value = Reflect.get(target, prop, target);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

// ------------------------------------------------------------------- blobs

function blobFile(key: string): string {
  // Keys are server-generated (avatar_<userId>_<rand>.<ext>); hash anyway
  // so no key can ever escape the blobs directory.
  const digest = createHash("sha256").update(key).digest("hex");
  return join(BLOBS_DIR, digest);
}

const blobs: BlobClient = {
  async put(key, data, options) {
    await mkdir(BLOBS_DIR, { recursive: true });
    let bytes: Uint8Array;
    if (typeof data === "string") bytes = new TextEncoder().encode(data);
    else if (data instanceof Blob) bytes = new Uint8Array(await data.arrayBuffer());
    else if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
    else bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    await writeFile(blobFile(key), bytes);
    await writeFile(
      `${blobFile(key)}.meta.json`,
      JSON.stringify({
        key,
        contentType: options?.contentType ?? "application/octet-stream",
        public: options?.public ?? false,
      }),
    );
  },
  async getUrl(key) {
    return `/blobs/${encodeURIComponent(key)}`;
  },
  async delete(key) {
    await unlink(blobFile(key)).catch(() => {});
    await unlink(`${blobFile(key)}.meta.json`).catch(() => {});
  },
  async head(key) {
    try {
      const st = await stat(blobFile(key));
      const meta = JSON.parse(
        await readFile(`${blobFile(key)}.meta.json`, "utf8").catch(() => "{}"),
      ) as { contentType?: string; public?: boolean };
      return {
        key,
        contentType: meta.contentType ?? "application/octet-stream",
        size: st.size,
        sizeBytes: st.size,
        etag: createHash("sha256").update(key).digest("hex").slice(0, 16),
        visibility: meta.public ? "public" : "private",
        createdAtMs: Math.floor(st.birthtimeMs),
        updatedAtMs: Math.floor(st.mtimeMs),
        public: meta.public ?? false,
      };
    } catch {
      return null;
    }
  },
  async list(prefix) {
    if (!existsSync(BLOBS_DIR)) return [];
    const out = [];
    for (const name of await readdir(BLOBS_DIR)) {
      if (!name.endsWith(".meta.json")) continue;
      const meta = JSON.parse(await readFile(join(BLOBS_DIR, name), "utf8")) as {
        key: string;
      };
      if (prefix && !meta.key.startsWith(prefix)) continue;
      const m = await this.head(meta.key);
      if (m) out.push(m);
    }
    return out;
  },
};

// --------------------------------------------------------------------- ctx

function makeCtx(clientIp: string | null = null): Ctx {
  const unavailable = (what: string) => () => {
    throw new Error(`${what} is not available on the standalone server.`);
  };
  return {
    slug: "tapone-3",
    // Click Ads records the request IP on each click (audit):
    // it rides on ctx for the actions.
    clientIp,
    invocationId: globalThis.crypto.randomUUID(),
    spaceDir: process.cwd(),
    // The bun-sqlite Drizzle instance (plus the batch shim above) exposes
    // the same portable surface the SDK types.
    db: (() => db) as unknown as Ctx["db"],
    blobs,
    viewer: undefined,
    executePrivileged: unavailable("Privileged functions"),
    agent: {
      spawnTask: unavailable("Agent tasks"),
      send: unavailable("Agent tasks"),
      status: unavailable("Agent tasks"),
    } as Ctx["agent"],
    inference: { complete: unavailable("Inference") } as Ctx["inference"],
    tool: new Proxy(
      {},
      { get: () => unavailable("Tools") },
    ) as Ctx["tool"],
    emit: () => {},
    invalidateQueries: () => {},
  } as Ctx;
}

// ---------------------------------------------------------------- dispatch

type AnyAction = {
  request: z.ZodType;
  handler: (ctx: Ctx, args: never) => Promise<unknown>;
};
const actionTable = Actions as unknown as Record<string, AnyAction>;

async function dispatch(
  actionName: string,
  rawArgs: unknown,
  clientIp: string | null = null,
): Promise<unknown> {
  const def = actionTable[actionName];
  if (!def) throw Object.assign(new Error("Unknown action."), { status: 404 });
  const parsed = def.request.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    throw Object.assign(new Error("Request did not match the action's fields."), {
      status: 400,
      issues: parsed.error.issues.map(
        (i: { path: PropertyKey[]; code: string; message: string }) => ({
          path: i.path,
          code: i.code,
          message: i.message,
        }),
      ),
    });
  }
  return await def.handler(makeCtx(clientIp), parsed.data as never);
}

// Error-message leak guard (fix #56): messages written for the user
// (a plain Error thrown by an action, one short line) are shown as
// before. Anything else — database/SQL errors, file-system errors
// with paths, TypeErrors, library errors — is an internal fault:
// the visitor gets one generic line, the real error goes to the
// server log only. An explicit status under 500 (unknown action,
// bad fields) keeps its message; 500+ never leaks its own.
const INTERNAL_ERROR_PATTERNS = [
  /sqlite/i,
  /no such (table|column|index)/i,
  /\b(select|insert into|update|delete from|create table|alter table)\b/i,
  /constraint (failed|violation)/i,
  /foreign key/i,
  /\b(ENOENT|EACCES|EPERM|ENOTDIR|EISDIR|ENOSPC|ECONNREFUSED|ETIMEDOUT)\b/,
  /(^|\s)\/(home|data|usr|var|etc|tmp|root)\//,
  /[A-Za-z]:\\/,
  /cannot read propert/i,
  /is not a function/i,
  /is not defined/i,
  /\bundefined\b/,
  /standalone server/i,
  /fetch failed/i,
  /drizzle/i,
  /\bat [\w$.]+ \(/,
];
function isUserFacingMessage(err: unknown): err is Error {
  if (!(err instanceof Error) || err.constructor !== Error) return false;
  if ("code" in err && (err as { code?: unknown }).code) return false;
  const m = err.message;
  if (!m || m.length > 300 || /[\r\n]/.test(m)) return false;
  return !INTERNAL_ERROR_PATTERNS.some((re) => re.test(m));
}
function errorResponse(err: unknown): Response {
  const explicitStatus =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status: unknown }).status) || 0
      : 0;
  const issues =
    typeof err === "object" && err !== null && "issues" in err
      ? (err as { issues: unknown }).issues
      : undefined;
  if (explicitStatus > 0 && explicitStatus < 500) {
    const message = isUserFacingMessage(err)
      ? err.message
      : "That request could not be completed.";
    return Response.json(
      { error: { message, ...(issues ? { issues } : {}) } },
      { status: explicitStatus },
    );
  }
  if (isUserFacingMessage(err)) {
    // An action's own plain-language refusal (wrong code, too large,
    // already used, …): shown exactly as written, as a 400.
    return Response.json({ error: { message: err.message } }, { status: 400 });
  }
  console.error("[tapone] internal error:", err);
  return Response.json(
    { error: { message: "Something went wrong. Please try again." } },
    { status: 500 },
  );
}

// ------------------------------------------------------------- static files

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",  
  ".xml": "application/xml; charset=utf-8",
};

// Website-verify code from Admin -> Click Ads (owner 2026-12-14):
// only <meta>/<link> tags are served, injected into <head> so a
// network can verify the site without a code change/redeploy.
function verifyHeadTags(): string {
  try {
    const row = sqlite.query("SELECT value FROM settings WHERE key = 'click_ads_verify_code'").get() as { value: string } | null;
    const code = row?.value ?? "";
    return (code.match(/<(meta|link)\b[^>]*>/gi) ?? []).join("\n");
  } catch { return ""; }
}
// Click Ads script isolation (fix #13): a pop-under script set in
// Admin must never run in the TapOne page itself — same-origin
// script can read the user/admin session tokens from localStorage
// and the session cookie mirror. Instead the script runs inside
// this frame document, which the dashboard embeds with
// sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
// and deliberately WITHOUT allow-same-origin: the frame gets an
// opaque origin, so the ad script cannot read the parent DOM,
// localStorage, or cookies, while its document URL still carries
// the site hostname for networks that check the domain. The frame
// is sized exactly over the Click Ad button, so the tap lands
// inside it (the script's own handlers / overlay anchor receive
// the real trusted tap and open the ad); the wrapper below only
// reports tap/pop/ready to the parent via postMessage. Smartlink
// mode never loads this frame. The script is injected by the
// wrapper only when framed, so opening this URL directly runs
// nothing, and frame-ancestors 'self' keeps other sites from
// embedding it.
function clickAdsFrameHtml(): string {
  let code = "";
  try {
    const row = sqlite
      .query("SELECT value FROM settings WHERE key = 'click_ads_ad_code'")
      .get() as { value: string } | null;
    code = (row?.value ?? "").trim();
  } catch { /* no settings yet: empty frame */ }
  // Same legacy-default swap as getSettings in actions.ts.
  if (
    code ===
    '<script src="https://al5sm.com/tag.min.js" data-zone="12486464" data-cfasync="false" async></script>'
  )
    code = "";
  const m = code.match(/<script\b([^>]*)>/i);
  let config: { src: string; attrs: Record<string, string> } | null = null;
  if (m) {
    const attrs: Record<string, string> = {};
    for (const a of (m[1] ?? "").matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)) {
      const key = (a[1] ?? "").toLowerCase();
      if (key && a[2] !== undefined) attrs[key] = a[2];
    }
    let src = attrs.src ?? "";
    if (src.startsWith("//")) src = `https:${src}`;
    try {
      const url = new URL(src);
      if (url.protocol === "http:" || url.protocol === "https:") {
        const safeAttrs: Record<string, string> = {};
        for (const [k, v] of Object.entries(attrs))
          if (k !== "src" && k !== "async" && /^[a-z][\w-]*$/.test(k) && !k.startsWith("on"))
            safeAttrs[k] = v;
        if (!safeAttrs["data-cfasync"]) safeAttrs["data-cfasync"] = "false";
        config = { src: url.href, attrs: safeAttrs };
      }
    } catch { /* unusable src: empty frame */ }
  }
  const configJson = JSON.stringify(config).replace(/</g, "\\u003c");
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden;cursor:pointer}</style>
</head><body>
<script>
(function () {
  var config = ${configJson};
  if (!config || window.top === window.self) return;
  var lastTapAt = 0;
  function send(kind) {
    try { window.parent.postMessage({ taponeClickAds: kind }, "*"); } catch (e) {}
  }
  // Tap reporting, registered before the ad script loads so the
  // parent countdown starts with the same tap the script sees.
  ["pointerdown", "touchstart", "mousedown", "click"].forEach(function (type) {
    document.addEventListener(type, function () {
      lastTapAt = Date.now();
      send("tap");
    }, true);
  });
  // Pop-opened signals, mirroring what the parent used to watch:
  // a window.open that returned a window, a click on an advertiser
  // anchor (overlay path), or a transient iframe injected right
  // after the tap (Monetag's pop path).
  var originalOpen = window.open.bind(window);
  window.open = function () {
    var result = originalOpen.apply(null, arguments);
    if (result) send("pop");
    return result;
  };
  document.addEventListener("click", function (event) {
    var node = event.target;
    while (node && node.tagName !== "A") node = node.parentElement;
    if (node && node.href) send("pop");
  }, true);
  new MutationObserver(function (mutations) {
    if (Date.now() - lastTapAt > 3000) return;
    for (var i = 0; i < mutations.length; i++) {
      var added = mutations[i].addedNodes;
      for (var j = 0; j < added.length; j++)
        if (added[j].tagName === "IFRAME") { send("pop"); return; }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  var script = document.createElement("script");
  Object.keys(config.attrs).forEach(function (k) {
    script.setAttribute(k, config.attrs[k]);
  });
  script.src = config.src;
  script.async = true;
  script.onload = function () { send("ready"); };
  script.onerror = function () { send("failed"); };
  document.body.appendChild(script);
})();
</script>
</body></html>`;
}
function serveClickAdsFrame(req: Request): Response {
  // Only ever an iframe document: a direct/top-level visit (or a
  // fetch) gets an empty page, so the ad script can never run in
  // a same-origin top-level context where tokens are readable.
  const dest = req.headers.get("sec-fetch-dest");
  const html =
    dest === null || dest === "iframe"
      ? clickAdsFrameHtml()
      : "<!doctype html><html><body></body></html>";
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": "frame-ancestors 'self'",
      "x-frame-options": "SAMEORIGIN",
    },
  });
}
// Real health check (fix #58, owner order 2026-12-16): /<word>
// (default /health, end word changeable in Admin → Settings →
// Health link) answers from an actual check — the database must
// answer a read of the settings and users tables and the built
// website files must be present. Healthy = 200 JSON, anything
// broken = 503 JSON, never the SPA shell (which used to make
// /health look fine even with a dead database). No counts, paths
// or versions are exposed, and the answer is never cached, so a
// monitor or the owner opening the link always sees the truth now.
const HEALTH_WORD_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
const RESERVED_HEALTH_WORDS = new Set([
  "app", "terms", "privacy", "actions", "assets", "blobs",
  "click-ads-frame", "admin-backup", "admin-restore",
  "admin-audit-log", "partner-callback", "theoremreach-callback",
  "pubscale-callback", "pubscale-chargeback", "index", "sitemap",
  "robots", "favicon",
]);
function healthLinkWord(): string {
  try {
    const row = sqlite
      .query("SELECT value FROM settings WHERE key = 'health_link_word'")
      .get() as { value: string } | null;
    const word = (row?.value ?? "").trim().toLowerCase();
    if (HEALTH_WORD_RE.test(word) && !RESERVED_HEALTH_WORDS.has(word))
      return word;
  } catch { /* settings unreadable: default word, check will 503 */ }
  return "health";
}
function serveHealth(req: Request): Response {
  let databaseOk = false;
  try {
    sqlite.query("SELECT key FROM settings LIMIT 1").get();
    sqlite.query("SELECT id FROM users LIMIT 1").get();
    databaseOk = true;
  } catch { /* broken database: reported below, detail stays in logs */ }
  const websiteOk = existsSync(join(CLIENT_DIR, "index.html"));
  const ok = databaseOk && websiteOk;
  const body = JSON.stringify({
    status: ok ? "ok" : "error",
    database: databaseOk ? "ok" : "error",
    website: websiteOk ? "ok" : "error",
    time: new Date().toISOString(),
  });
  return new Response(req.method === "HEAD" ? null : body, {
    status: ok ? 200 : 503,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}
async function serveIndexHtml(indexPath: string): Promise<Response> {
  let html = await readFile(indexPath, "utf8");
  const tags = verifyHeadTags();
  if (tags) html = html.replace(/<\/head>/i, `${tags}\n</head>`);
  return new Response(html, { headers: { "content-type": MIME[".html"] ?? "text/html; charset=utf-8", "cache-control": "no-cache" } });
}
async function serveStatic(pathname: string): Promise<Response> {
  const rel = pathname.replace(/^\/+/, "");
  const filePath = resolve(CLIENT_DIR, rel === "" ? "index.html" : rel);
  if (filePath.startsWith(CLIENT_DIR) && existsSync(filePath)) {
    const st = await stat(filePath);
    if (st.isFile()) {
      const ext = filePath.slice(filePath.lastIndexOf("."));
      // SPEED (owner order 2026-12-09): files under /assets/ carry a
      // content hash in their name, so they never change — the browser
      // may cache them for a year and never re-download the bundle on
      // repeat visits. index.html itself must stay fresh (no-cache)
      // so a new deploy is picked up immediately.
      const cacheControl =
        rel.startsWith("assets/")
          ? "public, max-age=31536000, immutable"
          : "no-cache";
      if (rel === "" || rel === "index.html") return serveIndexHtml(filePath);
      return new Response(Bun.file(filePath), {
        headers: {
          "content-type": MIME[ext] ?? "application/octet-stream",
          "cache-control": cacheControl,
        },
      });
    }
  }
  /* SEO files: serve the real sitemap.xml / robots.txt / favicon.png / favicon.ico, never the SPA fallback. */ if (rel === "sitemap.xml" || rel === "robots.txt" || rel === "favicon.png" || rel === "favicon.ico") { const sourcePath = join(process.cwd(), "client", rel); if (existsSync(sourcePath)) { const ext = sourcePath.slice(sourcePath.lastIndexOf(".")); return new Response(Bun.file(sourcePath), { headers: { "content-type": MIME[ext] ?? "application/octet-stream" } }); } return new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } }); } // SPA fallback: every unknown path returns the app shell (hash routing).
  const indexPath = join(CLIENT_DIR, "index.html");
  if (existsSync(indexPath)) return serveIndexHtml(indexPath);
  return new Response(
    "TapOne client is not built yet. Run `bun run build` first.",
    { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } },
  );
}

// ------------------------------------------- one-time contest prize backfill
// CONTEST PRIZE BACKFILL (owner order 2026-11-30): past Daily /
// Affiliate Contest prizes were paid balance-only, so they never
// reached lifetime earnings / Top 100. The forward fix (commit
// 978c086) counts prizes from new settlements onward; this one-time
// boot job adds the OLD prizes to totalEarnedCents, once, from the
// prize ledger (transactions kind contest_prize /
// affiliate_contest_prize). It runs BEFORE the server starts
// listening, so no dashboard read (lazy settle) and no startup
// catch-up settle (10 s timer, armed below) can pay a new prize
// before it — a new prize can never be counted twice. It never
// touches balances (prizes were already paid in full) and it never
// crashes the boot: a failure is logged and the next boot retries
// (users already done are skipped via their audit rows).
try {
  const r = await backfillContestPrizeLifetime(makeCtx().db<typeof schema>());
  console.log(
    `[tapone] contest prize backfill (${r.status}) — ${r.users} users, $${(r.totalCents / 100).toFixed(2)} lifetime added`,
  );
} catch (err) {
  console.error(
    "[tapone] contest prize backfill failed (will retry next boot):",
    err,
  );
}

// -------------------------------------------------------------------- main

// Request body size caps (fix #72, owner order 2026-12-16): bodies
// were read whole with no limit, so one huge request could eat the
// server's memory and slow everyone. Every body-reading route now
// streams with a cap and answers 413 past it, without buffering the
// rest. Caps sit above the largest legitimate body of each route:
// /actions face verification is 4 photos x 3,000,000 base64 chars
// (~12 MB) and every other action is at most one such photo
// (~3 MB), the audit-log list is a token + page + search, and a
// backup restore ZIP gets a large but finite ceiling.
const ACTIONS_BODY_MAX = 13 * 1024 * 1024;
const ACTIONS_BODY_MAX_SINGLE = 3_400_000;
const AUDIT_BODY_MAX = 64 * 1024;
const RESTORE_BODY_MAX = 512 * 1024 * 1024;
async function readBodyCapped(
  req: Request,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}
function bodyTooLarge(): Response {
  return Response.json(
    { error: { message: "That request is too large." } },
    { status: 413 },
  );
}

async function handleRequest(
  req: Request,
  srv: Bun.Server<undefined>,
): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/actions" || url.pathname === "/actions/") {
      if (req.method !== "POST") {
        return Response.json(
          { error: { message: "Actions are called with POST." } },
          { status: 405 },
        );
      }
      const rawBody = await readBodyCapped(req, ACTIONS_BODY_MAX);
      if (rawBody === null) return bodyTooLarge();
      let body: { action?: unknown; args?: unknown };
      try {
        body = JSON.parse(new TextDecoder().decode(rawBody)) as {
          action?: unknown;
          args?: unknown;
        };
      } catch {
        return Response.json(
          { error: { message: "Request body was not valid JSON." } },
          { status: 400 },
        );
      }
      // Only face verification (4 photos) may use the big cap;
      // every other action fits the single-photo cap.
      if (
        body.action !== "submitFaceVerification" &&
        rawBody.byteLength > ACTIONS_BODY_MAX_SINGLE
      )
        return bodyTooLarge();
      if (typeof body.action !== "string") {
        return Response.json(
          { error: { message: "Request body must name an action." } },
          { status: 400 },
        );
      }
      try {
        // Request IP for Click Ads audit: forwarded headers
        // first (the host proxy sets them), then socket address.
        const forwardedFor = req.headers
          .get("x-forwarded-for")
          ?.split(",")[0]
          ?.trim();
        const clientIp =
          req.headers.get("cf-connecting-ip")?.trim() ||
          req.headers.get("x-real-ip")?.trim() ||
          forwardedFor ||
          srv.requestIP(req)?.address ||
          null;
        const data = await dispatch(body.action, body.args, clientIp);
        // Admin audit log (fix #40): record every successful Admin
        // change (read-only list/get/search actions are skipped;
        // secrets are redacted inside recordAdminAudit). The change
        // already happened, so a recording failure must never fail
        // the owner's action — it is logged loudly instead.
        // Security-question step 1 (fix #45) returns the question
        // with no token — nobody signed in yet, so it is not
        // recorded as a sign-in.
        const loginStepOneOnly =
          body.action === "adminLogin" &&
          !(data as { token?: unknown } | null)?.token;
        if (isAuditedAdminAction(body.action) && !loginStepOneOnly) {
          try {
            recordAdminAudit(sqlite, {
              action: body.action,
              args: body.args,
              ip: clientIp,
            });
          } catch (auditErr) {
            console.error("[tapone] audit log write failed:", auditErr);
          }
        }
        return Response.json({ data: data ?? null });
      } catch (err) {
        return errorResponse(err);
      }
    }
    if (url.pathname === "/click-ads-frame") {
      if (req.method !== "GET")
        return new Response("Method not allowed", { status: 405 });
      return serveClickAdsFrame(req);
    }
    if (url.pathname === "/theoremreach-callback") {
      // TheoremReach server-to-server reward callback (GET, query
      // params, &hash= signature appended last by TheoremReach). The
      // action verifies the HMAC-SHA1 signature over the exact URL
      // string, so pass it through untouched: signed_url is the raw
      // request URL with the trailing &hash=… removed.
      if (req.method !== "GET") {
        return Response.json(
          { error: { message: "Callback is called with GET." } },
          { status: 405 },
        );
      }
      const q = url.searchParams;
      const hash = q.get("hash") ?? undefined;
      let signedUrl: string | undefined;
      if (hash) {
        const suffix = `&hash=${hash}`;
        if (req.url.endsWith(suffix)) {
          signedUrl = req.url.slice(0, req.url.length - suffix.length);
        } else {
          const rebuilt = new URL(req.url);
          rebuilt.searchParams.delete("hash");
          signedUrl = rebuilt.toString();
        }
      }
      try {
        const data = await dispatch("theoremReachCallback", {
          user_id: q.get("user_id") ?? "",
          tx_id: q.get("tx_id") ?? "",
          reward: q.get("reward") ?? undefined,
          reward_amount_in_dollars:
            q.get("reward_amount_in_dollars") ?? undefined,
          external_transaction_id:
            q.get("external_transaction_id") ?? undefined,
          reversal: q.get("reversal") ?? undefined,
          hash,
          signed_url: signedUrl,
        });
        return Response.json(data ?? { status: "ok" });
      } catch (err) {
        return errorResponse(err);
      }
    }
    if (url.pathname === "/pubscale-callback") {
      // PubScale server-to-server reward callback (GET, query params
      // user_id/value/token/signature). PubScale signs with MD5, which
      // the generic /partner-callback/ handler cannot verify (HMAC
      // only) — hence this dedicated route + action, mirroring
      // /theoremreach-callback.
      if (req.method !== "GET") {
        return Response.json(
          { error: { message: "Callback is called with GET." } },
          { status: 405 },
        );
      }
      const q = url.searchParams;
      try {
        const data = await dispatch("pubscaleCallback", {
          user_id: q.get("user_id") ?? "",
          value: q.get("value") ?? "",
          token: q.get("token") ?? "",
          signature: q.get("signature") ?? undefined,
        });
        return Response.json(data ?? { status: "ok" });
      } catch (err) {
        return errorResponse(err);
      }
    }
    if (url.pathname === "/pubscale-chargeback") {
      // PubScale chargeback/reversal callback (GET, query params
      // user_id/value/token/signature) — the SAME four parameters and
      // the SAME MD5 signature as the reward callback (PubScale docs:
      // chargeback-configuration). It NEVER credits and it NEVER
      // points at /pubscale-callback: it deducts only what the
      // matching reward callback previously credited for that token.
      if (req.method !== "GET") {
        return Response.json(
          { error: { message: "Callback is called with GET." } },
          { status: 405 },
        );
      }
      const q = url.searchParams;
      try {
        const data = await dispatch("pubscaleChargeback", {
          user_id: q.get("user_id") ?? "",
          value: q.get("value") ?? "",
          token: q.get("token") ?? "",
          signature: q.get("signature") ?? undefined,
        });
        return Response.json(data ?? { status: "ok" });
      } catch (err) {
        return errorResponse(err);
      }
    }
    if (url.pathname === "/partner-callback/gemiad") {
      // GemiAd (GemiWall) server-to-server reward + reversal callback
      // (GET, query params userId/offerId/offerName/eventId/eventName/
      // payout/reward/txid/status/ip/sub1/sub2/hash). GemiAd signs
      // with plain SHA256(userId + offerId + txId + secretKey), which
      // the generic /partner-callback/ handler cannot verify (HMAC
      // only) — hence this dedicated route + action, mirroring
      // /pubscale-callback. Reversals come to this SAME URL with
      // status=rejected and the same txid; the action deducts only
      // what the matching conversion credited. This branch must stay
      // ABOVE the generic /partner-callback/<key> branch below, or
      // "gemiad" would be treated as an owner-configured partner key.
      if (req.method !== "GET") {
        return Response.json(
          { error: { message: "Callback is called with GET." } },
          { status: 405 },
        );
      }
      const q = url.searchParams;
      try {
        const data = await dispatch("gemiadCallback", {
          userId: q.get("userId") ?? "",
          offerId: q.get("offerId") ?? "",
          offerName: q.get("offerName") ?? undefined,
          eventId: q.get("eventId") ?? undefined,
          eventName: q.get("eventName") ?? undefined,
          payout: q.get("payout") ?? "",
          reward: q.get("reward") ?? undefined,
          txid: q.get("txid") ?? "",
          status: q.get("status") ?? undefined,
          ip: q.get("ip") ?? undefined,
          sub1: q.get("sub1") ?? undefined,
          sub2: q.get("sub2") ?? undefined,
          hash: q.get("hash") ?? undefined,
        });
        return Response.json(data ?? { status: "ok" });
      } catch (err) {
        return errorResponse(err);
      }
    }
    if (url.pathname.startsWith("/partner-callback/")) {
      // Owner-configured partner reward callback (Admin → Partner
      // Callbacks). The key is the last path segment; every query
      // parameter is passed through verbatim — the partner's saved
      // config decides which parameters carry the user ID, the
      // transaction ID, the payout and the secret/signature, and the
      // action verifies and credits. Partners call this with GET;
      // POST with the same query string works too.
      if (req.method !== "GET" && req.method !== "POST") {
        return Response.json(
          { error: { message: "Callback is called with GET." } },
          { status: 405 },
        );
      }
      // The callback reads only the query string; a huge POST body
      // is never legitimate partner traffic (fix #72).
      const declaredBody = Number(req.headers.get("content-length") ?? "");
      if (Number.isFinite(declaredBody) && declaredBody > AUDIT_BODY_MAX)
        return bodyTooLarge();
      const key = decodeURIComponent(
        url.pathname.slice("/partner-callback/".length).split("/")[0] ?? "",
      );
      const params: Record<string, string> = {};
      url.searchParams.forEach((value, name) => {
        params[name] = value;
      });
      try {
        const data = await dispatch("partnerCallback", { key, params });
        return Response.json(data ?? { status: "ok" });
      } catch (err) {
        return errorResponse(err);
      }
    }
    if (url.pathname === "/admin-audit-log") {
      // Admin audit log list (fix #40): Admin session only (same
      // user_id -1 + 24h rule as backup), token in the POST body —
      // never in the URL. Search + 50-per-page pagination, newest
      // first. Anyone else gets a plain 404.
      if (req.method !== "POST")
        return Response.json({ error: { message: "Audit log is read with POST." } }, { status: 405 });
      const rawAuditBody = await readBodyCapped(req, AUDIT_BODY_MAX);
      if (rawAuditBody === null) return bodyTooLarge();
      let body: { adminToken?: unknown; page?: unknown; search?: unknown };
      try {
        body = JSON.parse(new TextDecoder().decode(rawAuditBody)) as typeof body;
      } catch {
        return Response.json({ error: { message: "Request body was not valid JSON." } }, { status: 400 });
      }
      const token = typeof body.adminToken === "string" ? body.adminToken : "";
      const row = token
        ? (sqlite
            .query("SELECT user_id, created_at FROM sessions WHERE token = ?")
            .get(token) as { user_id: number; created_at: number } | null)
        : null;
      if (
        !row ||
        row.user_id !== -1 ||
        Date.now() - row.created_at > 24 * 60 * 60 * 1000
      ) {
        return new Response("Not found", { status: 404 });
      }
      return Response.json({
        data: listAdminAudit(sqlite, {
          page: typeof body.page === "number" ? body.page : 0,
          search: typeof body.search === "string" ? body.search.slice(0, 200) : "",
          pageSize: 50,
        }),
      });
    }
    if (url.pathname === "/admin-backup" || url.pathname === "/admin-restore") {
      // Admin full backup/restore (owner order 2026-12-14, photos
      // added fix #12 2026-12-16): download = one ZIP with the whole
      // SQLite database AND every uploaded photo (avatars, face
      // verification, help/proof screenshots) + checksum manifest.
      // Restore upload is validated and STAGED only; it applies on
      // the next restart, before the DB opens, keeping the current
      // data as a safety copy. Admin session only (user_id -1, same
      // 24h window as private blobs); token in ?t= or Bearer header.
      const auth = req.headers.get("authorization") ?? "";
      const token =
        url.searchParams.get("t") ??
        (auth.startsWith("Bearer ") ? auth.slice(7) : "");
      const row = token
        ? (sqlite
            .query("SELECT user_id, created_at FROM sessions WHERE token = ?")
            .get(token) as { user_id: number; created_at: number } | null)
        : null;
      if (
        !row ||
        row.user_id !== -1 ||
        Date.now() - row.created_at > 24 * 60 * 60 * 1000
      ) {
        return new Response("Not found", { status: 404 });
      }
      if (url.pathname === "/admin-restore") {
        if (req.method !== "POST")
          return Response.json({ error: { message: "Restore is uploaded with POST." } }, { status: 405 });
        try {
          const bytes = await readBodyCapped(req, RESTORE_BODY_MAX);
          if (bytes === null) return bodyTooLarge();
          const { photos } = stageRestore(bytes, DB_PATH);
          try {
            recordAdminAudit(sqlite, {
              action: "adminRestoreStage",
              args: { photos },
              ip:
                req.headers.get("cf-connecting-ip")?.trim() ||
                req.headers.get("x-real-ip")?.trim() ||
                req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
                null,
            });
          } catch (auditErr) {
            console.error("[tapone] audit log write failed:", auditErr);
          }
          return Response.json({
            ok: true,
            photos,
            message:
              "Backup checked and ready. Restart/redeploy the site once to apply it; the current data is kept as a safety copy.",
          });
        } catch (err) {
          if (!isUserFacingMessage(err))
            console.error("[tapone] restore error:", err);
          return Response.json(
            {
              error: {
                message: isUserFacingMessage(err)
                  ? err.message
                  : "Restore failed. Please try again.",
              },
            },
            { status: 400 },
          );
        }
      }
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const tmp = join(dirname(DB_PATH), `.tapone-backup-${Date.now()}.db`);
      try {
        sqlite.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
        const zip = buildBackupZip(tmp, BLOBS_DIR);
        try {
          recordAdminAudit(sqlite, {
            action: "adminBackupDownload",
            args: { file: `tapone-backup-${stamp}.zip` },
            ip:
              req.headers.get("cf-connecting-ip")?.trim() ||
              req.headers.get("x-real-ip")?.trim() ||
              req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
              null,
          });
        } catch (auditErr) {
          console.error("[tapone] audit log write failed:", auditErr);
        }
        return new Response(zip, {
          headers: {
            "content-type": "application/zip",
            "content-disposition": `attachment; filename="tapone-backup-${stamp}.zip"`,
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      } finally {
        await unlink(tmp).catch(() => {});
      }
    }
    if (url.pathname.startsWith("/blobs/")) {
      const key = decodeURIComponent(url.pathname.slice("/blobs/".length));
      const file = Bun.file(blobFile(key));
      if (await file.exists()) {
        const meta = await blobs.head(key);
        // Private uploads (security fix 2026-12-14): face-verification
        // photos, Help screenshots and proof screenshots need a valid
        // session — the Admin session, or the owning user's session.
        // The token rides in ?t= (an <img> cannot send a header) or
        // an Authorization: Bearer header. Public blobs (profile
        // pictures) stay open.
        const isPrivate =
          key.startsWith("face-verification/") ||
          key.startsWith("help/") ||
          key.startsWith("proof/");
        if (isPrivate && !meta?.public) {
          const auth = req.headers.get("authorization") ?? "";
          const token =
            url.searchParams.get("t") ??
            (auth.startsWith("Bearer ") ? auth.slice(7) : "");
          let allowed = false;
          if (token) {
            const row = sqlite
              .query("SELECT user_id, created_at FROM sessions WHERE token = ?")
              .get(token) as { user_id: number; created_at: number } | null;
            if (row) {
              if (row.user_id === -1)
                allowed = Date.now() - row.created_at <= 24 * 60 * 60 * 1000;
              else {
                const owner = key.match(/user-(\d+)-/);
                allowed = owner !== null && Number(owner[1]) === row.user_id;
              }
            }
          }
          if (!allowed) return new Response("Not found", { status: 404 });
        }
        // Avatar cache (owner-approved 2026-12-16): avatar keys carry a
        // random suffix and never change, so browsers and Cloudflare
        // may cache them for a year — repeat views stop hitting
        // FadeHost (one avatar was 363 MB of 483 MB data transfer).
        // Private uploads stay no-store, exactly as before.
        const isAvatar = key.startsWith("avatars/");
        const etag = isAvatar ? `"${meta?.etag ?? ""}-${meta?.size ?? 0}"` : null;
        if (etag && req.headers.get("if-none-match") === etag) {
          return new Response(null, {
            status: 304,
            headers: {
              etag,
              "cache-control": "public, max-age=31536000, immutable",
            },
          });
        }
        return new Response(file, {
          headers: {
            "content-type": ["image/png", "image/jpeg", "image/webp"].includes(
              meta?.contentType ?? "",
            )
              ? (meta?.contentType as string)
              : "application/octet-stream",
            "x-content-type-options": "nosniff",
            ...(isPrivate
              ? { "cache-control": "private, no-store" }
              : isAvatar
                ? {
                    "cache-control": "public, max-age=31536000, immutable",
                    ...(etag ? { etag } : {}),
                  }
                : {}),
          },
        });
      }
      return new Response("Not found", { status: 404 });
    }
    // Health link (fix #58): a single-segment path matching the
    // owner's current health word is the real health check, never
    // the SPA shell. Every other single word keeps the old SPA
    // behaviour, so changing the word retires the old link quietly.
    const healthMatch = url.pathname.match(
      /^\/([a-z0-9][a-z0-9-]{1,28}[a-z0-9])\/?$/,
    );
    if (healthMatch && healthMatch[1] === healthLinkWord()) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return Response.json(
          { error: { message: "Health check is read with GET." } },
          { status: 405 },
        );
      }
      return serveHealth(req);
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405 });
    }
    return serveStatic(url.pathname);
}

// Security headers (fix #57): sent on every response, tuned so
// nothing the site legitimately uses breaks:
// - Google sign-in: GSI script + button iframe + popup all come
//   from accounts.google.com; COOP is same-origin-allow-popups
//   (plain same-origin would sever the Google popup's opener and
//   break sign-in). No COEP — it would block the Google iframe
//   and cross-origin game/flag images.
// - Click Ads: smartlink mode opens a popup (allow-popups COOP,
//   referrer still sends the site origin, same as the browser
//   default today). Script mode runs in /click-ads-frame, which
//   keeps its OWN frame-ancestors CSP — the page CSP below is
//   never applied there, so the ad script still loads.
// - Face verification: camera=(self), MediaPipe JS/WASM from
//   jsdelivr ('wasm-unsafe-eval', no 'unsafe-eval') and its model
//   from storage.googleapis.com.
// - 'unsafe-inline' script is only for the index.html Google
//   preload onerror fallback; style 'unsafe-inline' is for React
//   style attributes and the Google button.
// - img-src https: covers game/offerwall art, flags and Google
//   profile pictures; connect-src lists ipwho.is (network check).
// - HSTS + upgrade-insecure-requests only on HTTPS requests (the
//   proxy's x-forwarded-proto), no includeSubDomains/preload, so
//   the http root behaviour the owner left alone (#14) is
//   untouched and local http testing still works.
const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://accounts.google.com https://cdn.jsdelivr.net https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com https://fonts.googleapis.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://accounts.google.com https://cdn.jsdelivr.net https://storage.googleapis.com https://ipwho.is https://cloudflareinsights.com",
  "frame-src 'self' https://accounts.google.com",
  "media-src 'self' blob:",
  "worker-src 'self' blob: https://cdn.jsdelivr.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

function applySecurityHeaders(req: Request, response: Response): void {
  const { pathname } = new URL(req.url);
  const isClickAdsFrame = pathname === "/click-ads-frame";
  const forwardedProto = req.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const isHttps =
    forwardedProto === "https" || new URL(req.url).protocol === "https:";
  const setIfAbsent = (name: string, value: string) => {
    if (!response.headers.has(name)) response.headers.set(name, value);
  };
  setIfAbsent("x-content-type-options", "nosniff");
  // Same value browsers already default to: cross-origin links
  // (offerwalls, smartlink) still receive the site origin for
  // attribution, never the full path/query.
  setIfAbsent("referrer-policy", "strict-origin-when-cross-origin");
  setIfAbsent("x-permitted-cross-domain-policies", "none");
  if (isHttps)
    setIfAbsent("strict-transport-security", "max-age=31536000");
  if (isClickAdsFrame) {
    // The frame already carries its own CSP + X-Frame-Options
    // (serveClickAdsFrame); adding the page policy, COOP or
    // Permissions-Policy here could stop the ad script/popup.
    return;
  }
  setIfAbsent(
    "content-security-policy",
    isHttps ? `${PAGE_CSP}; upgrade-insecure-requests` : PAGE_CSP,
  );
  setIfAbsent("x-frame-options", "SAMEORIGIN");
  setIfAbsent("cross-origin-opener-policy", "same-origin-allow-popups");
  setIfAbsent(
    "permissions-policy",
    "camera=(self), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()",
  );
  // API/admin/callback/private-photo responses are never meant to
  // be embedded by another site. Public pages, assets and avatars
  // deliberately get no CORP, so previews/partners still load.
  const isPrivatePath =
    pathname === "/actions" ||
    pathname.startsWith("/admin-") ||
    pathname.startsWith("/partner-callback/") ||
    pathname === "/theoremreach-callback" ||
    pathname === "/pubscale-callback" ||
    pathname === "/pubscale-chargeback" ||
    pathname.startsWith("/blobs/face-verification/") ||
    pathname.startsWith("/blobs/help/") ||
    pathname.startsWith("/blobs/proof/");
  if (isPrivatePath)
    setIfAbsent("cross-origin-resource-policy", "same-origin");
}

const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  async fetch(req, srv) {
    let response: Response;
    try {
      response = await handleRequest(req, srv);
    } catch (err) {
      response = errorResponse(err);
    }
    applySecurityHeaders(req, response);
    // QUIC fix (owner order 2026-12-12): the edge in front of the
    // site advertises HTTP/3 (alt-svc h3), and Chrome's QUIC
    // connection fails for many visitors with
    // ERR_QUIC_PROTOCOL_ERROR — refresh keeps retrying QUIC because
    // the advertisement is cached. "Alt-Svc: clear" tells the
    // browser to drop that cached alternative and connect over
    // HTTP/2. Sent on every response so any successful load clears
    // it. (If the edge overwrites this header with its own h3
    // advertisement, only the host can disable HTTP/3.)
    response.headers.set("alt-svc", "clear");
    return response;
  },
});

console.log(
  `[tapone] listening on http://${HOST}:${server.port} — db: ${DB_PATH}, client: ${CLIENT_DIR}`,
);

// ------------------------------------------- contest auto-settle timer
// CONTEST AUTO-SETTLE (owner order 2026-11-29): the Daily Contest
// (midnight UTC) and the Affiliate Contest (Monday 00:00 UTC) settle
// AUTOMATICALLY — no admin click, and no dashboard visit, is needed.
// If the owner is 1–2 minutes late, or offline, winners still get
// their reward on time and the next period still starts.
//
// How: the server wakes at the next UTC midnight, dispatches the
// internal settleDueContests action (see actions.ts), then arms the
// next midnight. One midnight timer covers BOTH contests, because an
// Affiliate week always ends on a Monday 00:00 UTC — which is itself
// a UTC midnight. A startup catch-up run 10s after boot settles any
// period that ended while the server was down (redeploy, crash,
// offline). Backup: every dashboard / contest read still settles due
// periods lazily, so even if this timer ever missed, the next page
// load pays the winners. The settle itself is idempotent (UNIQUE
// day_key / week_key marker inserted first), so a timer run and a
// dashboard load racing each other can never pay a winner twice.
// A failure here never crashes the server — the next midnight (and
// the next dashboard load) retries.
async function runContestSettle(reason: string): Promise<void> {
  try {
    const r = (await dispatch("settleDueContests", {})) as {
      settledDays?: string[];
      settledWeeks?: string[];
    };
    const days = r?.settledDays ?? [];
    const weeks = r?.settledWeeks ?? [];
    console.log(
      `[tapone] contest auto-settle (${reason}) done — days: ${days.join(", ") || "none"}, weeks: ${weeks.join(", ") || "none"}`,
    );
  } catch (err) {
    console.error("[tapone] contest auto-settle failed:", err);
  }
}

/** Milliseconds from now until the next 00:00 UTC. */
function msUntilNextUtcMidnight(now = new Date()): number {
  const next = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return next - now.getTime();
}

function scheduleContestSettle(): void {
  const ms = msUntilNextUtcMidnight();
  console.log(
    `[tapone] next contest auto-settle in ${Math.round(ms / 60000)} min`,
  );
  setTimeout(async () => {
    await runContestSettle("midnight UTC");
    scheduleContestSettle();
  }, ms);
}

// Settle anything that ended while the server was down, then arm the
// midnight timer.
setTimeout(() => void runContestSettle("startup catch-up"), 10_000);
scheduleContestSettle();
