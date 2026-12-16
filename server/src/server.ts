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
  if (!def) throw Object.assign(new Error(`Unknown action: ${actionName}`), { status: 404 });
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

function errorResponse(err: unknown): Response {
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status: unknown }).status) || 500
      : 500;
  const issues =
    typeof err === "object" && err !== null && "issues" in err
      ? (err as { issues: unknown }).issues
      : undefined;
  const message =
    err instanceof Error ? err.message : "Something went wrong. Please try again.";
  if (status >= 500) console.error("[tapone] action error:", err);
  return Response.json(
    { error: { message, ...(issues ? { issues } : {}) } },
    { status },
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
      let body: { action?: unknown; args?: unknown };
      try {
        body = (await req.json()) as { action?: unknown; args?: unknown };
      } catch {
        return Response.json(
          { error: { message: "Request body was not valid JSON." } },
          { status: 400 },
        );
      }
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
        return Response.json({ data: data ?? null });
      } catch (err) {
        return errorResponse(err);
      }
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
    if (url.pathname === "/admin-backup") {
      // Admin DB backup (owner order 2026-12-14): one click in Admin
      // Overview downloads the whole SQLite database. Admin session
      // only (user_id -1, same 24h window as private blobs); the
      // token rides in ?t= because a download link cannot send a
      // header. VACUUM INTO writes a consistent copy even in WAL.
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
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const tmp = join(dirname(DB_PATH), `.tapone-backup-${Date.now()}.db`);
      try {
        sqlite.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
        const bytes = await readFile(tmp);
        return new Response(bytes, {
          headers: {
            "content-type": "application/vnd.sqlite3",
            "content-disposition": `attachment; filename="tapone-backup-${stamp}.db"`,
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
            "content-type": meta?.contentType ?? "application/octet-stream",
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
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405 });
    }
    return serveStatic(url.pathname);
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
