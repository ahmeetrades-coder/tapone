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
//   CLOUDFLARE_ORIGIN_SECRET
//                  shared secret proving a request really came
//                  through Cloudflare (fresh audit #46). Set the
//                  same value in a Cloudflare Transform Rule that
//                  adds request header x-tapone-origin-secret on
//                  the site hostname, and set it here: cf-*
//                  headers are then trusted ONLY with that
//                  header, so hitting the origin hostname
//                  directly with forged cf-connecting-ip /
//                  cf-ray no longer picks a fake country.
//                  Until it is set, cf-* headers are trusted
//                  only from a Cloudflare-range or private
//                  (platform-proxy) socket — see requestClientIp.
//   TAPONE_SECRET_ENCRYPTION_KEY
//                  32-byte key (openssl rand -base64 32) that
//                  encrypts partner secrets at rest in the DB
//                  and therefore in Admin backups (retest #48,
//                  see secretCrypto.ts). Set it once in the
//                  host env and keep a copy outside the site:
//                  a backup restored without the same key
//                  cannot decrypt its partner secrets. Until it
//                  is set, partner secrets stay plain text and
//                  boot logs a warning.
//   TAPONE_BACKUP_DIR
//                  directory for the daily scheduled encrypted
//                  backup (retest #68, keep 7). Point it at a
//                  mounted offsite volume for a true offsite
//                  copy; unset = <db>.backups/ next to the DB.
//                  Needs TAPONE_SECRET_ENCRYPTION_KEY — without
//                  it no scheduled backup is written (never plain).
//   TRUST_CLOUDFLARE_HEADERS=1
//                  escape hatch: trust cf-* headers from any
//                  socket (only if the platform proxy in front
//                  of this server has a public non-Cloudflare
//                  address and country detection breaks).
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
//     files are present, 503 otherwise. The end word is generated
//     once into settings (never a guessable default — fresh audit
//     #25) and the owner can change it in Admin → Settings.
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
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { existsSync, readFileSync, readdirSync, realpathSync, statfsSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { z, type BlobClient, type Ctx } from "@hatch/space-sdk";
import {
  Actions,
  actionLaneFor,
  createActionLaneRunner,
  backfillContestPrizeLifetime,
  loadAbuseLimits,
  resolveClickAdGo,
  resolvePartnerOpenUrl,
  recheckPendingVpnUsers,
  flushEmailQueue,
} from "./actions";
import {
  applyPendingRestore,
  backupDownloadSet,
  backupPartPlanPaths,
  backupPartsInfo,
  diskQuotaBytes,
  getScheduledBackupStatus,
  healthParts,
  migrateBlobLayout,
  saveUploadStreamToFile,
  serverUsage,
  stageRestorePartFile,
  startScheduledBackups,
  streamBackupPartZip,
  streamBackupZip,
} from "./backup";
import {
  streamUsersCsv,
  streamWithdrawalsCsv,
  CSV_WITHDRAWAL_STATUSES,
} from "./csvExport";
import {
  ensureAuditTable,
  isAuditedAdminAction,
  isReadOnlyAdminAction,
  listAdminAudit,
  markAdminAuditOutcome,
  recordAdminAudit,
  recordAdminLoginAudit,
} from "./auditLog";
import * as schema from "./schema";
import {
  adminDownloadStepUpOk,
  helperHasPermission,
  parseAdminPermissions,
} from "./adminPermissions";
import { HELP_EMAIL, MAIL_FROM, RESEND_API_URL } from "./siteConfig";
import { INFO_PAGES, renderInfoPage } from "./infoPages";
import { claimAdminAlertDaySync, releaseAdminAlertDaySync } from "./alertDedupe";
import { maintenanceBlocksAction, privateBlobOwnerAllowed, sessionIdleExpired } from "./policy";
import { shrinkAvatarBytes } from "./imageHash";
function sessionTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
import {
  encryptBackupStream,
  encryptSecretValue,
  isEncryptedSecret,
  secretEncryptionConfigured,
} from "./secretCrypto";

// ------------------------------------------------------------------ config


// Final recheck #3: CSV/backup audit outcome is marked when the
// stream actually finishes — succeeded at end, failed on error
// or client cancel — never before the bytes are sent.
function auditOutcomeStream(
  stream: ReadableStream<Uint8Array>,
  sqlite: unknown,
  auditId: number,
): ReadableStream<Uint8Array> {
  const reader = stream.getReader();
  let settled = false;
  const mark = (outcome: "succeeded" | "failed") => {
    if (settled) return;
    settled = true;
    try {
      markAdminAuditOutcome(sqlite as never, auditId, outcome);
    } catch (err) {
      console.error("[tapone] audit outcome write failed:", err);
    }
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          mark("succeeded");
          controller.close();
        } else if (value) {
          controller.enqueue(value);
        }
      } catch (err) {
        mark("failed");
        controller.error(err);
      }
    },
    async cancel(reason) {
      mark("failed");
      await reader.cancel(reason).catch(() => {});
    },
  });
}

const PORT = Number.parseInt(process.env.PORT ?? "3000", 10) || 3000;
const HOST = process.env.HOST ?? "0.0.0.0";
const DB_PATH = resolve(process.env.DATABASE_PATH ?? "app.db");
const CLIENT_DIR = resolve(process.env.CLIENT_DIR ?? "client/dist");
const BLOBS_DIR = `${DB_PATH}.blobs`;
const MIGRATIONS_DIR = resolve("drizzle");
const CLOUDFLARE_ORIGIN_SECRET =
  process.env.CLOUDFLARE_ORIGIN_SECRET?.trim() ?? "";
const TRUST_CLOUDFLARE_HEADERS =
  process.env.TRUST_CLOUDFLARE_HEADERS === "1";

// ------------------------------------------------------- database + migrate

mkdir(dirname(DB_PATH), { recursive: true });
// Restore safety (fix #12): a backup staged from Admin is applied
// here, before the database opens — never under a live handle.
applyPendingRestore(DB_PATH, BLOBS_DIR);
const sqlite = new Database(DB_PATH, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL;");
// Retest #65: a second process/instance (redeploy overlap, a stray
// restart) sharing this file must WAIT for the writer instead of
// failing instantly with SQLITE_BUSY mid-settlement; 5s covers a
// full contest batch. synchronous=NORMAL is the safe WAL pairing
// (durable across process crash; only an OS/power loss can drop
// the last commit), and the page cache is sized for the contest/
// history scans instead of SQLite's tiny default.
sqlite.exec("PRAGMA busy_timeout = 15000;");
sqlite.exec("PRAGMA wal_autocheckpoint = 1000;");
sqlite.exec("PRAGMA synchronous = NORMAL;");
sqlite.exec("PRAGMA cache_size = -16000;");
sqlite.exec("PRAGMA temp_store = FILE;"); // #59 small RAM: big sorts disk par, RAM nahi bharti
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
  const files = existsSync(MIGRATIONS_DIR)
    ? readdirSync(MIGRATIONS_DIR)
        .filter((f: string) => f.endsWith(".sql"))
        .sort()
    : [];
  // Audit fix #24 + retest #28 (journal drift): drizzle/meta/
  // _journal.json must list every migration file, in filename
  // order — it once missed 18 files (0027, 0029-0045). Drift now
  // FAILS boot safely (before anything is applied or seeded): the
  // process stays up in degraded mode serving only the health
  // link as 503, so the owner/monitor sees a clear error instead
  // of the site silently running on a possibly wrong schema.
  const journalPath = join(MIGRATIONS_DIR, "meta", "_journal.json");
  if (!existsSync(journalPath)) {
    throw new Error(
      `migration journal drift: ${journalPath} is missing (${files.length} migration file(s) on disk)`,
    );
  }
  let tags: string[];
  try {
    const entries = (
      JSON.parse(readFileSync(journalPath, "utf8")) as {
        entries?: { tag?: unknown }[];
      }
    ).entries;
    if (
      !Array.isArray(entries) ||
      entries.some((e) => typeof e?.tag !== "string" || !e.tag)
    ) {
      throw new Error("journal entries are missing or malformed");
    }
    tags = entries.map((e) => `${e.tag as string}.sql`);
  } catch (err) {
    throw new Error(
      `migration journal drift: could not read journal: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (JSON.stringify(tags) !== JSON.stringify(files)) {
    throw new Error(
      `migration journal drift: journal=${tags.length} files=${files.length}; ` +
        `missing from journal: ${files.filter((f) => !tags.includes(f)).join(", ") || "none"}; ` +
        `missing on disk: ${tags.filter((t) => !files.includes(t)).join(", ") || "none"}` +
        (JSON.stringify([...tags].sort()) === JSON.stringify(files)
          ? "; same files, wrong order"
          : ""),
    );
  }
  // A database copied from the Muse runtime already ran the migrations
  // its journal recorded; that journal stores hashes, not names, so the
  // only signal is its row count. Audit fix #24: map the count through
  // the LEGACY journal order below (the 42 tags the runtime journal
  // actually contained before it was completed), never through today's
  // file list — adding/renaming a file mid-list can no longer re-map
  // the count onto different migrations. Files the legacy journal never
  // listed (0027, 0029-0045) were never run by the runtime, so they
  // correctly run here. Seeding happens only while the bookkeeping
  // table is empty; after that it alone is the source of truth.
  const LEGACY_JOURNAL_TAGS = [
    "0001_initial", "0002_tapone_core_tables",
    "0003_banned_countries_and_admin_notifications", "0004_checkins_table",
    "0005_contest_joins_table", "0006_contest_payouts_table",
    "0007_user_level_column", "0008_contest_awards_and_title_bonus",
    "0009_user_theme_preference", "0010_add_offer_token",
    "0011_drop_twofa_column", "0012_withdraw_methods_per_country",
    "0013_remove_temporary_preview_account", "0014_withdraw_method_image_url",
    "0015_partner_callbacks_table", "0016_user_name_changes_counter",
    "0017_game_platform_and_milestones", "0018_content_feed_url",
    "0019_user_title_rewards_paid",
    "0020_partner_callback_sig_format_and_divisor",
    "0021_help_images_and_announcements",
    "0022_completed_offer_pictures_and_live_feed",
    "0023_withdraw_notifications", "0024_generic_admin_system",
    "0025_daily_contest", "0026_live_chat", "0028_login_options",
    "0046_remove_watch_ads_history_rows", "0047_vpn_suspected",
    "0048_watch_ads_gross_200", "0049_click_ads", "0050_promoter_panels",
    "0051_public_support", "0052_username_lowercase",
    "0053_welcome_bonus_lifetime", "0054_admin_scaling_indexes",
    "0055_admin_audit_log", "0056_promoter_panel_suspended",
    "0057_announcement_expiry", "0058_one_held_withdrawal",
    "0059_email_code_pending", "0060_scale_indexes",
  ];
  const journal = sqlite
    .query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    .get();
  if (journal && done.size === 0) {
    const rows = sqlite.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get() as {
      n: number;
    };
    const seed = sqlite.query(
      "INSERT OR IGNORE INTO __standalone_migrations (name, applied_at) VALUES (?, ?)",
    );
    LEGACY_JOURNAL_TAGS.slice(0, rows.n).forEach((tag) => {
      const f = `${tag}.sql`;
      if (!files.includes(f)) return;
      done.add(f);
      seed.run(f, Date.now());
    });
  }
  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sqlText = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    // Audit fix #35: each migration runs in ONE transaction together
    // with its bookkeeping row. A crash mid-migration rolls the whole
    // file back — the next boot retries it from a clean state instead
    // of re-running the first half over itself (0053 double-adding
    // lifetime, 0058 double-refunding, 0056/0057 ALTER failing on
    // "duplicate column" and wedging every later boot).
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      for (const stmt of sqlText.split("--> statement-breakpoint")) {
        const trimmed = stmt.trim();
        if (!trimmed) continue;
        try {
          sqlite.exec(trimmed);
        } catch (err) {
          // Belt and braces for a database whose bookkeeping was lost
          // after a migration had already landed: an ADD COLUMN / CREATE
          // that is already there is the desired end state, not a
          // failure. Anything else still aborts the migration.
          const msg = err instanceof Error ? err.message : String(err);
          if (!/duplicate column name|already exists/i.test(msg)) throw err;
        }
      }
      sqlite
        .query("INSERT INTO __standalone_migrations (name, applied_at) VALUES (?, ?)")
        .run(file, Date.now());
      sqlite.exec("COMMIT");
    } catch (err) {
      try {
        sqlite.exec("ROLLBACK");
      } catch {
        // No transaction open (e.g. COMMIT itself failed) — the
        // original error below is the one that matters.
      }
      throw err;
    }
    applied.push(file);
  }
  return applied;
}

// Retest #28: a migration/boot failure must fail SAFELY, not
// crash-loop with no answer at all (owner may be busy; the
// health link is how he/monitor finds out). On failure the
// process stays up in degraded mode: every route answers 503
// except the health link, which reports status/migrations
// "error" — no website, actions or callbacks run against a
// possibly wrong schema, and partner callbacks get a retryable
// 503 instead of being consumed. Fix the cause and redeploy/
// restart; boot then proceeds normally.
let bootError: string | null = null;
function noteBootError(stage: string, err: unknown): void {
  const first = !bootError;
  if (first) {
    bootError = `${stage}: ${err instanceof Error ? err.message : String(err)}`;
    // Missing H (health alerting): degraded boot used to be silent
    // outside logs/health link. Bell row (if the table exists) +
    // email to the business inbox, once per boot failure.
    const message = `Website health kharab hai: boot fail (${stage}) — site degraded mode mein hai, health link error de raha hai. Redeploy/restart se pehle wajah check karein.`;
    // Fix1031 #21: restart/redeploy loop mein wohi boot alert
    // har dafa dobara na jaye — DB claim, din mein ek dafa.
    // Claim parh hi na sake (tooti DB) to purana rawaiya: ek
    // dafa is boot par koshish, chup nahi.
    let alertClaimed = true;
    try {
      alertClaimed = claimAdminAlertDaySync(sqlite, `boot:${stage}`);
    } catch { /* table may not exist yet on a fresh/broken DB */ }
    if (alertClaimed) {
    try {
      sqlite.query(
        "INSERT INTO admin_notifications (type, user_name, read, created_at) VALUES ('health_alert', ?, 0, ?)",
      ).run(message, Date.now());
    } catch {
      releaseAdminAlertDaySync(sqlite, `boot:${stage}`);
    }
    const apiKey = process.env.RESEND_API_KEY?.trim();
    if (apiKey) {
      void fetch(RESEND_API_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: MAIL_FROM,
          to: [HELP_EMAIL],
          subject: "TapOne alert — website health kharab hai",
          text: message,
        }),
      }).catch(() => {});
    }
    }
  }
  console.error(
    `[tapone] BOOT ERROR (${stage}) — degraded mode, health link reports error, all other routes 503:`,
    err,
  );
}
try {
  const newlyApplied = applyMigrations();
  if (newlyApplied.length > 0) {
    console.log(`[tapone] applied migrations: ${newlyApplied.join(", ")}`);
  }
  // Admin audit log table (fix #40): migration 0055 creates it; this
  // IF NOT EXISTS keeps recording working even if a restored/older
  // database predates the migration.
  ensureAuditTable(sqlite);
  // Persistent abuse limits (fresh audit #32): preload login lockouts
  // and rate-limit buckets from the database and register the handle
  // for synchronous write-through, so a restart/redeploy no longer
  // resets them. Creates the table IF NOT EXISTS for restored older
  // backups that predate migration 0062.
  loadAbuseLimits(sqlite);
  migratePartnerSecretsToEncrypted();
} catch (err) {
  noteBootError("migrations", err);
}

// Retest #48: encrypt existing plain-text partner secrets in
// place at boot (settings keys, partner-callback secret/salt,
// content url/feed_url/feed_secret — URLs carry partner
// api_keys). Idempotent: enc:v1: values are skipped, so this is
// a cheap scan per boot and also covers a restored old backup.
// Without TAPONE_SECRET_ENCRYPTION_KEY nothing can encrypt: the
// site keeps working on plain text and boot warns loudly.
function migratePartnerSecretsToEncrypted(): void {
  const targets: { table: string; idCol: string; cols: string[]; where?: string }[] = [
    {
      table: "settings",
      idCol: "key",
      cols: ["value"],
      where:
        "key IN ('theoremreach_secret','pubscale_secret_key','pubscale_pub_key','gemiad_secret_key','partner_open_secret')",
    },
    {
      table: "partner_callbacks",
      idCol: "id",
      cols: ["secret", "link_hash_salt"],
    },
    {
      table: "content_items",
      idCol: "id",
      cols: ["url", "feed_url", "feed_secret"],
    },
  ];
  let plain = 0;
  let migrated = 0;
  for (const t of targets) {
    const exists = sqlite
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
      )
      .get(t.table);
    if (!exists) continue;
    const rows = sqlite
      .query(
        `SELECT ${t.idCol} AS id, ${t.cols.join(", ")} FROM ${t.table}` +
          (t.where ? ` WHERE ${t.where}` : ""),
      )
      .all() as Record<string, unknown>[];
    for (const row of rows) {
      for (const col of t.cols) {
        const value = row[col];
        if (typeof value !== "string" || !value) continue;
        if (isEncryptedSecret(value)) continue;
        plain++;
        if (!secretEncryptionConfigured()) continue;
        sqlite
          .query(`UPDATE ${t.table} SET ${col} = ? WHERE ${t.idCol} = ?`)
          .run(encryptSecretValue(value), row.id as never);
        migrated++;
      }
    }
  }
  if (migrated > 0)
    console.log(
      `[tapone] encrypted ${migrated} plain-text partner secret value(s) at rest (#48)`,
    );
  if (plain > migrated)
    console.error(
      "[tapone] WARNING: partner secrets are stored in PLAIN TEXT in the database/backup. Set TAPONE_SECRET_ENCRYPTION_KEY (openssl rand -base64 32) in the server environment and restart to encrypt them (#48).",
    );
}

// Audit fix #35: usernames are unique case-insensitively in code, but
// there was no DB constraint, so two simultaneous sign-ups/renames
// could both pass the check and create a duplicate. A unique index
// on lower(name) closes that race for good. It is ensured here at
// boot (not in a migration) because legacy duplicates, if any exist,
// must be renamed first or index creation would fail and wedge the
// deploy: the earliest account keeps the name, later duplicates get
// " <id>" appended (then "x" until free), exactly the kind of suffix
// Google sign-up already appends on a collision. Idempotent — once
// the index exists this is one cheap catalog lookup per boot.
function ensureUsernameUniqueIndex(): void {
  const hasUsers = sqlite
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
    .get();
  if (!hasUsers) return;
  const dupes = sqlite
    .query(
      `SELECT id, name FROM users
       WHERE lower(name) IN (
         SELECT lower(name) FROM users GROUP BY lower(name) HAVING COUNT(*) > 1
       )
       ORDER BY lower(name), id`,
    )
    .all() as { id: number; name: string }[];
  if (dupes.length > 0) {
    const taken = new Set(
      (sqlite.query("SELECT lower(name) AS n FROM users").all() as { n: string }[]).map(
        (r) => r.n,
      ),
    );
    const seen = new Set<string>();
    const rename = sqlite.query("UPDATE users SET name = ? WHERE id = ?");
    for (const row of dupes) {
      const key = row.name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key); // earliest account keeps the name
        continue;
      }
      let candidate = `${row.name.slice(0, 32)} ${row.id}`;
      while (taken.has(candidate.toLowerCase())) candidate = `${candidate}x`.slice(0, 40);
      rename.run(candidate, row.id);
      taken.add(candidate.toLowerCase());
      console.log(
        `[tapone] duplicate username renamed: user ${row.id} "${row.name}" -> "${candidate}"`,
      );
    }
  }
  sqlite.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS users_name_lower_unique_idx ON users (lower(name))",
  );
}
if (!bootError) {
  try {
    ensureUsernameUniqueIndex();
  } catch (err) {
    noteBootError("username index", err);
  }
}

// Audit fix #35 (orphans): most tables carry a bare user_id with no
// foreign key (sessions/chat even use the -1 owner sentinel, so a
// blanket FK rebuild is not safe). There is no user-delete feature,
// so orphans can only come from a restored/hand-edited database.
// Sweep the rows that are pure state and worthless without their
// user — live sessions, announcement reads, chat blocks, proof
// notification sends, promoter panel sessions whose panel is gone —
// and clear dangling referral pointers. Money/history rows
// (transactions, withdrawals, postbacks, redemptions, proof, face,
// messages, chat, commissions) are deliberately KEPT even if their
// user is missing: they are the evidence trail, never deleted here.
function sweepOrphanRows(): void {
  const tableExists = (name: string) =>
    !!sqlite
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(name);
  if (!tableExists("users")) return;
  const sweeps: [string, string][] = [
    ["sessions", "DELETE FROM sessions WHERE user_id <> -1 AND user_id NOT IN (SELECT id FROM users)"],
    ["announcement_reads", "DELETE FROM announcement_reads WHERE user_id NOT IN (SELECT id FROM users) OR announcement_id NOT IN (SELECT id FROM announcements)"],
    ["chat_blocks", "DELETE FROM chat_blocks WHERE user_id NOT IN (SELECT id FROM users)"],
    ["proof_notification_sends", "DELETE FROM proof_notification_sends WHERE user_id NOT IN (SELECT id FROM users)"],
    ["promoter_panel_sessions", "DELETE FROM promoter_panel_sessions WHERE panel_id NOT IN (SELECT id FROM promoter_panels)"],
    ["admin_helpers", "DELETE FROM sessions WHERE helper_id IS NOT NULL AND helper_id NOT IN (SELECT id FROM admin_helpers)"],
    ["users", "UPDATE users SET referred_by_id = NULL WHERE referred_by_id IS NOT NULL AND referred_by_id NOT IN (SELECT id FROM users)"],
  ];
  for (const [table, sqlText] of sweeps) {
    if (!tableExists(table)) continue;
    if (table === "announcement_reads" && !tableExists("announcements")) continue;
    if (table === "promoter_panel_sessions" && !tableExists("promoter_panels")) continue;
    const res = sqlite.query(sqlText).run() as { changes?: number };
    if (res.changes) {
      console.log(`[tapone] orphan sweep: ${table} cleaned ${res.changes} row(s)`);
    }
  }
}
if (!bootError) {
  try {
    sweepOrphanRows();
  } catch (err) {
    noteBootError("orphan sweep", err);
  }
}

// Owner 2026-12-19: Offerwall.GG kab ka hata diya tha, lekin uska
// purana Partner Callback (aur agar koi wall card bacha ho to woh)
// live data mein para tha. Boot par saaf kar do — past credits /
// postback history nahi chhedte, sirf callback config aur card
// jata hai, taake woh dobara show/credit na ho.
function removeDroppedOfferwallGg(): void {
  const tableExists = (name: string) =>
    !!sqlite
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(name);
  if (tableExists("partner_callbacks")) {
    const res = sqlite
      .query(
        "DELETE FROM partner_callbacks WHERE lower(key) IN ('offerwallgg', 'offerwall-gg') OR lower(replace(replace(name, '.', ''), ' ', '')) = 'offerwallgg'",
      )
      .run() as { changes?: number };
    if (res.changes) {
      console.log(`[tapone] dropped partner removed: Offerwall.GG callback (${res.changes} row(s))`);
    }
  }
  if (tableExists("content_items")) {
    const res = sqlite
      .query(
        "DELETE FROM content_items WHERE lower(replace(replace(provider, '.', ''), ' ', '')) = 'offerwallgg' OR lower(replace(replace(title, '.', ''), ' ', '')) = 'offerwallgg'",
      )
      .run() as { changes?: number };
    if (res.changes) {
      console.log(`[tapone] dropped partner removed: Offerwall.GG card (${res.changes} row(s))`);
    }
  }
}
if (!bootError) {
  try {
    removeDroppedOfferwallGg();
  } catch (err) {
    noteBootError("dropped partner cleanup", err);
  }
}

const rawDb = drizzle(sqlite, { schema });

// The portable SpaceDb surface also includes `batch`, which the
// bun-sqlite driver does not implement: run the statements one by one
// inside a real SQLite transaction so a batch stays atomic.
//
// Audit fix #2: batches are serialized through a mutex queue AND the
// statements execute synchronously (bun-sqlite is a sync driver).
// The old `await stmt` loop yielded to the event loop between BEGIN
// and COMMIT, so a concurrent request on this shared connection
// could run inside another request's transaction — its writes would
// commit/roll back with that batch, and a second BEGIN would fail.
// With no await between BEGIN and COMMIT, no other request can
// interleave at all; the queue additionally keeps batches ordered
// if a future statement type ever becomes asynchronous.
type SyncBatchStatement = {
  config?: { returning?: unknown; fields?: unknown };
  sync?: () => unknown;
  all?: () => unknown;
  run?: () => unknown;
  then?: unknown;
};

function executeBatchStatementSync(stmt: unknown): unknown {
  if (!stmt || typeof stmt !== "object") return stmt;
  const query = stmt as SyncBatchStatement;
  // Raw sync results (db.run/all/get on the sync driver) expose
  // .sync(); query builders expose .all()/.run() synchronously.
  if (typeof query.sync === "function") return query.sync();
  if (query.config?.returning || query.config?.fields) {
    if (typeof query.all === "function") return query.all();
  }
  if (typeof query.run === "function") return query.run();
  if (typeof query.all === "function") return query.all();
  if (typeof query.then === "function") {
    // A thenable with no synchronous execution path must never be
    // awaited inside the transaction — that is exactly the
    // interleave this fix removes. Fail the batch (rollback)
    // instead of silently reopening the hole.
    throw new Error("Unsupported asynchronous statement in db.batch.");
  }
  return stmt;
}

let batchQueue: Promise<unknown> = Promise.resolve();

function batchImpl(statements: readonly unknown[]): Promise<unknown[]> {
  const runBatch = (): unknown[] => {
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const results: unknown[] = [];
      for (const stmt of statements) {
        results.push(executeBatchStatementSync(stmt));
      }
      sqlite.exec("COMMIT");
      return results;
    } catch (err) {
      if (sqlite.inTransaction) sqlite.exec("ROLLBACK");
      throw err;
    }
  };
  const result = batchQueue.then(runBatch, runBatch);
  // Keep the queue alive after a failed batch; the failure itself
  // is delivered only to that batch's caller via `result`.
  batchQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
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
  // #67 hash subfolder: ek folder mein lakhon photos nahi.
  const digest = createHash("sha256").update(key).digest("hex");
  return join(BLOBS_DIR, digest.slice(0, 2), digest);
}
function legacyBlobFile(key: string): string {
  const digest = createHash("sha256").update(key).digest("hex");
  return join(BLOBS_DIR, digest);
}
function existingBlobFile(key: string): string {
  const current = blobFile(key);
  return existsSync(current) ? current : legacyBlobFile(key);
}

const blobs: BlobClient = {
  async put(key, data, options) {
    await mkdir(dirname(blobFile(key)), { recursive: true });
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
    for (const f of [blobFile(key), legacyBlobFile(key)]) {
      await unlink(f).catch(() => {});
      await unlink(`${f}.meta.json`).catch(() => {});
    }
  },
  async head(key) {
    try {
      const file = existingBlobFile(key);
      const st = await stat(file);
      const meta = JSON.parse(
        await readFile(`${file}.meta.json`, "utf8").catch(() => "{}"),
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
    const metaFiles: string[] = [];
    const walkBlobs = async (dir: string): Promise<void> => {
      for (const name of await readdir(dir)) {
        const full = join(dir, name);
        const st = await stat(full).catch(() => null);
        if (st?.isDirectory()) await walkBlobs(full);
        else if (name.endsWith(".meta.json")) metaFiles.push(full);
      }
    };
    await walkBlobs(BLOBS_DIR);
    for (const metaPath of metaFiles) {
      const meta = JSON.parse(await readFile(metaPath, "utf8")) as {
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

// Fresh audit #25: partner callback refusals must not reveal the
// owner's configuration state to an unauthenticated caller —
// "secret is not set", "unknown partner", the exact parameter
// names a partner must send, a broken signature template and a
// plain bad signature all answer with the SAME generic line.
// The real reason goes to the server log only, where the owner
// (via FadeHost logs) can still see why a partner was refused.
// This wraps dispatch itself, so calling a callback action
// directly through /actions gets the same generic answer as the
// dedicated callback routes. Internal faults keep their 500.
const CALLBACK_ACTIONS = new Set([
  "theoremReachCallback",
  "pubscaleCallback",
  "pubscaleChargeback",
  "gemiadCallback",
  "partnerCallback",
]);

// HTTP flood brakes (fresh audit #31, owner order 2026-12-17):
// /actions and the partner callback routes had NO global rate
// limit — one connection could hammer public feeds (each call a
// database scan and, for partner feeds, outbound API calls) or
// flood callbacks (each a database write) as fast as it could
// send. Fixed one-minute windows per connection IP, deliberately
// generous so shared mobile-network IPs and a partner's legitimate
// conversion bursts are never touched: 3,000 action calls/minute
// per IP overall, tighter caps only on the public feed actions,
// 3,000 callbacks/minute per partner IP and 12,000/minute across
// all callbacks. Over the cap the answer is a plain 429 (partners
// retry; the client shows its normal error line). The bucket map
// is hard-capped like every other limit map (fix #32).
const HTTP_RATE_MAX_BUCKETS = 20000;
const httpRateBuckets = new Map<string, { windowStart: number; count: number }>();
function httpRateLimited(key: string, maxPerMinute: number): boolean {
  const now = Date.now();
  const cur = httpRateBuckets.get(key);
  if (!cur || now - cur.windowStart >= 60_000) {
    httpRateBuckets.delete(key);
    httpRateBuckets.set(key, { windowStart: now, count: 1 });
    if (httpRateBuckets.size > HTTP_RATE_MAX_BUCKETS) {
      for (const [k, v] of [...httpRateBuckets]) {
        if (httpRateBuckets.size <= HTTP_RATE_MAX_BUCKETS) break;
        if (now - v.windowStart >= 60_000) httpRateBuckets.delete(k);
      }
      for (const k of [...httpRateBuckets.keys()]) {
        if (httpRateBuckets.size <= HTTP_RATE_MAX_BUCKETS) break;
        httpRateBuckets.delete(k);
      }
    }
    return false;
  }
  cur.count += 1;
  return cur.count > maxPerMinute;
}
function rateLimitedResponse(): Response {
  return Response.json(
    { error: { message: "Too many requests — please try again in a minute." } },
    { status: 429, headers: { "retry-after": "60" } },
  );
}
// Public feed actions with a tighter per-IP cap (they are the ones
// a script can call with no account at all).
const PUBLIC_FEED_RATE_PER_MINUTE: Record<string, number> = {
  detectNetwork: 120,
  getManyWaysGames: 300,
  getLiveCompletions: 600,
  getTopEarners: 600,
};
// Shared answer cache for the two public boards (fix #31): the
// same newest-4 / top-100 for every visitor, so one database read
// serves everyone for a few seconds instead of one scan per call.
// Errors are never cached; identical in-flight calls join one run.
const PUBLIC_BOARD_CACHE_MS: Record<string, number> = {
  getLiveCompletions: 10_000,
  getTopEarners: 30_000,
};
const publicBoardCache = new Map<string, { at: number; value: unknown }>();
const publicBoardInFlight = new Map<string, Promise<unknown>>();

// #63 one writer + Fix19 #6 lanes: pehle har non-read action ek
// hi serial line mein tha — ek slow email (10s x2 retry)
// withdrawal/postback/login sab rok deti thi. Ab actionLaneFor
// (actions.ts) har action ko lane deta hai:
//   read parallel (policy.ts isReadLaneAction se, actionLaneFor
//   ke andar), email bounded parallel (4), auth serial,
//   admin serial (login/step-up/maintenance switch — switch
//   band karna money line ke peechay nahi phansta), money
//   serial (default; double-paisa race nahi).
// Notification email money action ke andar await hi nahi hoti
// (queueNotificationEmail peechay wali lane mein bhejta hai).
// Time-limit sirf read (90s) aur email (45s) lane par hai:
// caller ko jawab mil jata hai, chal raha kaam apni lane ki
// jagah mukammal honay tak rakhta hai. Money/auth/admin par
// caller-timeout nahi — jawab na milnay par retry double
// paisa/session bana sakti hai; un ke network kaam pehle hi
// safeFetch deadline (email 10s, geo 5s, Google 6s) mein band
// hain. SQLITE_BUSY par short retry lane ke andar hi hota hai.
const actionLanes = createActionLaneRunner();
const LANE_TIMEOUT_MS: Partial<Record<string, number>> = {
  read: 90_000,
  email: 45_000,
};
async function dispatchQueued(actionName: string, rawArgs: unknown, clientIp: string | null): Promise<unknown> {
  // Fix19 #5/#6: maintenance mein band action line mein khara
  // hi nahi hoga — foran wahi jawab. dispatchInner phir bhi
  // check karta hai (line mein kharay hotay switch on ho jaye
  // to paisa wala kaam nahi chalega), aur read-path credit
  // actions.ts ke andar bhi ruka hai.
  if (maintenanceOn() && maintenanceBlocksAction(actionName))
    throw Object.assign(new Error("Maintenance is running — please try again in a little while. Your money will not be lost."), { status: 503 });
  const lane = actionLaneFor(actionName);
  const run = async () => {
    let last: unknown;
    for (let i = 0; i < 4; i++) {
      try { return await dispatchInner(actionName, rawArgs, clientIp); }
      catch (e) {
        last = e;
        const m = e instanceof Error ? e.message : String(e);
        if (!/database is locked|database table is locked|SQLITE_BUSY/i.test(m) || i === 3) throw e;
        await new Promise((r) => setTimeout(r, 120 * (i + 1) * (i + 1)));
      }
    }
    throw last;
  };
  return actionLanes.run(lane, run, { timeoutMs: LANE_TIMEOUT_MS[lane] });
}
async function dispatch(
  actionName: string,
  rawArgs: unknown,
  clientIp: string | null = null,
): Promise<unknown> {
  return dispatchQueued(actionName, rawArgs, clientIp);
}
let lastWakeCatchUp = 0;
let lastHealthStamp = 0;

// Fix 37 (2026-12-19): login token mehfooz jagah — asli token
// sirf httpOnly cookie mein, browser storage mein sirf marker
// "__cookie__". Client marker bhejta hai, server cookie se asli
// token laga deta hai. Purana stored token pehli kamyab call par
// cookie mein shift ho jata hai (client phir marker rakh leta hai
// migrate action se).
export const COOKIE_TOKEN_MARKER = "__cookie__";
const TOKEN_COOKIES = { token: "tapone3_session_http", adminToken: "tapone3_admin_http", panelToken: "tapone3_panel_http" } as const;
// Owner fix 2026-12-19: readable presence hint, value sirf "1".
const SESSION_PRESENT_COOKIE = "tapone3_session_present";
function presentCookieHeader(req: Request, present: boolean): string {
  const secure = req.headers.get("x-forwarded-proto") === "https" || new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${SESSION_PRESENT_COOKIE}=${present ? "1" : ""}; Path=/; SameSite=Lax; Max-Age=${present ? 2592000 : 0}${secure}`;
}
function parseCookies(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore */ } }
  }
  return out;
}
// Direct Admin endpoints (Audit Log / CSV / backup / restore) do
// not pass through /actions, so the cookie marker must be resolved
// here too — otherwise a cookie-signed-in owner sends "__cookie__"
// and every one of these endpoints 404s (Audit Log stuck, owner
// 2026-12-19). A real legacy token still works as before.
function resolveAdminDirectToken(req: Request, supplied: string): string {
  if (supplied && supplied !== COOKIE_TOKEN_MARKER) return supplied;
  return parseCookies(req)[TOKEN_COOKIES.adminToken] ?? "";
}
function tokenCookieHeader(req: Request, name: string, value: string | null, maxAge: number): string {
  const secure = req.headers.get("x-forwarded-proto") === "https" || new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${name}=${value ? encodeURIComponent(value) : ""}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${value ? maxAge : 0}${secure}`;
}
// Audit 2026-12-19 #2: purana stored token cookie mein shift karne
// se pehle asal session check karo — koi bhi 32+ char nakli token
// asli session cookie overwrite nahi kar sakta (forced logout /
// session fixation). Token sahi qisam ka (user/Admin/panel) aur
// zinda (expiry ke andar) hona lazmi hai.
function legacyTokenIsLiveSession(
  field: "token" | "adminToken" | "panelToken",
  value: string,
): boolean {
  try {
    const hashed = sessionTokenHash(value);
    if (field === "panelToken") {
      const row = sqlite
        .query(
          "SELECT created_at, last_seen_at FROM promoter_panel_sessions WHERE token IN (?, ?)",
        )
        .get(hashed, value) as
        | { created_at: number; last_seen_at: number | null }
        | null;
      return !!row && !sessionIdleExpired(row.last_seen_at ?? row.created_at, Date.now());
    }
    const row = sqlite
      .query(
        "SELECT user_id, created_at, last_seen_at FROM sessions WHERE token IN (?, ?)",
      )
      .get(hashed, value) as
      | { user_id: number; created_at: number; last_seen_at: number | null }
      | null;
    if (!row) return false;
    if (field === "adminToken")
      return row.user_id === -1 && Date.now() - row.created_at <= 24 * 60 * 60 * 1000;
    return (
      row.user_id > 0 &&
      !sessionIdleExpired(row.last_seen_at ?? row.created_at, Date.now())
    );
  } catch {
    return false;
  }
}
function maintenanceOn(): boolean {
  try { const r = sqlite.query("SELECT value FROM settings WHERE key='maintenance_mode'").get() as {value:string}|null; return r?.value === "1"; } catch { return false; }
}
async function dispatchInner(
  actionName: string,
  rawArgs: unknown,
  clientIp: string | null = null,
): Promise<unknown> {
  // Fresh audit #25: only OWN properties of the action table are
  // actions. Inherited names ("constructor", "__proto__",
  // "toString", …) used to resolve to Object.prototype members
  // and crash dispatch with a 500 instead of a clean 404.
  const def = Object.prototype.hasOwnProperty.call(actionTable, actionName)
    ? actionTable[actionName]
    : undefined;
  if (
    !def ||
    typeof def.handler !== "function" ||
    !def.request ||
    typeof def.request.safeParse !== "function"
  )
    throw Object.assign(new Error("Unknown action."), { status: 404 });
  try {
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
    if (maintenanceOn() && maintenanceBlocksAction(actionName))
      throw Object.assign(new Error("Maintenance is running — please try again in a little while. Your money will not be lost."), { status: 503 });
    const boardTtl = PUBLIC_BOARD_CACHE_MS[actionName];
    if (boardTtl) {
      const cached = publicBoardCache.get(actionName);
      if (cached && Date.now() - cached.at < boardTtl) return cached.value;
      const inFlight = publicBoardInFlight.get(actionName);
      if (inFlight) return await inFlight;
      const run = (async () => {
        const value = await def.handler(makeCtx(clientIp), parsed.data as never);
        publicBoardCache.set(actionName, { at: Date.now(), value });
        return value;
      })();
      publicBoardInFlight.set(actionName, run);
      try {
        return await run;
      } finally {
        if (publicBoardInFlight.get(actionName) === run)
          publicBoardInFlight.delete(actionName);
      }
    }
    return await def.handler(makeCtx(clientIp), parsed.data as never);
  } catch (err) {
    if (CALLBACK_ACTIONS.has(actionName)) {
      const explicitStatus =
        typeof err === "object" && err !== null && "status" in err
          ? Number((err as { status: unknown }).status) || 0
          : 0;
      if (
        isUserFacingMessage(err) ||
        (explicitStatus > 0 && explicitStatus < 500)
      ) {
        console.error(
          "[tapone] callback refused:",
          actionName,
          err instanceof Error ? err.message : "refused",
        );
        throw Object.assign(new Error("Callback could not be verified."), {
          status: 400,
        });
      }
    }
    throw err;
  }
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
  ".webmanifest": "application/manifest+json",
};

// Website-verify code from Admin -> Click Ads (owner 2026-12-14):
// only <meta>/<link> tags are served, injected into <head> so a
// network can verify the site without a code change/redeploy.
// Fresh audit #25: the pasted tags are REBUILT from a whitelist
// of attributes, never served verbatim — a pasted
// <link onload=…>, a meta http-equiv="refresh" redirect or a
// stylesheet href would otherwise run/redirect on every
// visitor's page (a network's "paste this code" snippet is
// exactly the kind of text that gets copied without reading).
// Verification tags only ever need name/property + content
// (meta) or rel + href (link), so those are all that survive.
const VERIFY_LINK_RELS = new Set([
  "me", "author", "canonical", "alternate", "icon",
  "apple-touch-icon", "manifest", "preconnect", "dns-prefetch",
  "publisher", "license", "help", "search",
]);
function decodeAttrEntities(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}
function escapeAttrValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
function verifyHeadTags(): string {
  try {
    const row = sqlite.query("SELECT value FROM settings WHERE key = 'click_ads_verify_code'").get() as { value: string } | null;
    const code = row?.value ?? "";
    const tags: string[] = [];
    for (const m of code.matchAll(/<(meta|link)\b([^>]*)>/gi)) {
      if (tags.length >= 10) break;
      const kind = (m[1] ?? "").toLowerCase();
      const attrs = new Map<string, string>();
      for (const a of (m[2] ?? "").matchAll(
        /([a-zA-Z][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>]+))/g,
      )) {
        const key = (a[1] ?? "").toLowerCase();
        const value = decodeAttrEntities(a[2] ?? a[3] ?? a[4] ?? "");
        if (key && !attrs.has(key)) attrs.set(key, value);
      }
      if (kind === "meta") {
        const name = attrs.get("name") ?? "";
        const property = attrs.get("property") ?? "";
        const content = attrs.get("content") ?? "";
        const label = name || property;
        if (
          !/^[a-zA-Z0-9_.:-]{1,100}$/.test(label) ||
          !content ||
          content.length > 500
        )
          continue;
        const labelAttr = name ? "name" : "property";
        tags.push(
          `<meta ${labelAttr}="${escapeAttrValue(label)}" content="${escapeAttrValue(content)}">`,
        );
      } else {
        const rel = (attrs.get("rel") ?? "").trim().toLowerCase();
        const href = (attrs.get("href") ?? "").trim();
        if (!VERIFY_LINK_RELS.has(rel) || href.length > 500) continue;
        let safeHref = "";
        if (href.startsWith("/") && !href.startsWith("//")) safeHref = href;
        else {
          try {
            const u = new URL(href);
            if (u.protocol === "https:") safeHref = u.href;
          } catch { /* unusable href: tag dropped */ }
        }
        if (!safeHref) continue;
        const extra: string[] = [];
        const hreflang = attrs.get("hreflang") ?? "";
        if (/^[a-zA-Z-]{2,20}$/.test(hreflang))
          extra.push(`hreflang="${escapeAttrValue(hreflang)}"`);
        const type = attrs.get("type") ?? "";
        if (/^[\w.+-]+\/[\w.+-]+$/.test(type))
          extra.push(`type="${escapeAttrValue(type)}"`);
        tags.push(
          `<link rel="${escapeAttrValue(rel)}" href="${escapeAttrValue(safeHref)}"${extra.length ? ` ${extra.join(" ")}` : ""}>`,
        );
      }
    }
    return tags.join("\n");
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
    const attrs: Record<string, string> = Object.create(null);
    for (const a of (m[1] ?? "").matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g)) {
      const key = (a[1] ?? "").toLowerCase();
      if (key && a[2] !== undefined) attrs[key] = a[2];
    }
    let src = attrs.src ?? "";
    if (src.startsWith("//")) src = `https:${src}`;
    try {
      const url = new URL(src);
      if (url.protocol === "http:" || url.protocol === "https:") {
        const safeAttrs: Record<string, string> = Object.create(null);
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
// (end word changeable in Admin → Settings → Health link;
// fresh audit #25: generated once into settings as
// health-<random>, never the guessable default /health)
// answers from an actual check — the database must
// answer a read of the settings and users tables and the built
// website files must be present. Healthy = 200 JSON, anything
// broken = 503 JSON, never the SPA shell (which used to make
// /health look fine even with a dead database). No counts, paths
// or versions are exposed, and the answer is never cached, so a
// monitor or the owner opening the link always sees the truth now.
const HEALTH_WORD_RE = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;
const RESERVED_HEALTH_WORDS = new Set([
  "app", "terms", "privacy", "actions", "assets", "blobs",
  "click-ads-frame", "admin-backup", "admin-restore", "admin-csv",
  "admin-audit-log", "partner-callback", "partner-open", "theoremreach-callback",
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
    // Retest #28: in degraded boot never generate/write a new
    // secret word the owner cannot read (Admin is down too) —
    // the plain /health fallback stays answerable so the error
    // state is always checkable.
    if (!row && !bootError) {
      // Fresh audit #25: no word saved yet — generate a secret
      // one and persist it (INSERT OR IGNORE + re-read, so a
      // concurrent Admin read generating its own candidate can
      // never split the word in two). The owner reads the real
      // link in Admin → Settings → Health link; /health itself
      // stops answering the moment this lands. A word the owner
      // deliberately saved (even "health") is never overwritten.
      const generated = `health-${randomBytes(6).toString("hex")}`;
      sqlite
        .query(
          "INSERT OR IGNORE INTO settings (key, value) VALUES ('health_link_word', ?)",
        )
        .run(generated);
      const saved = sqlite
        .query("SELECT value FROM settings WHERE key = 'health_link_word'")
        .get() as { value: string } | null;
      const savedWord = (saved?.value ?? "").trim().toLowerCase();
      if (HEALTH_WORD_RE.test(savedWord) && !RESERVED_HEALTH_WORDS.has(savedWord))
        return savedWord;
    }
  } catch { /* settings unreadable: fallback word, check will 503 */ }
  return "health";
}
// Retest #77: keep-alive transition. The owner's keep-alive /
// monitor still points at plain /health; the moment the secret
// word is generated /health would stop answering and the
// keep-alive would report the site down (and stop waking it
// cleanly) until he repoints it. So plain /health keeps
// answering for 30 days from when the secret word first exists
// (stamped in settings; an existing unstamped word stamps on
// first sight, i.e. this deploy), and Admin → Settings → Health
// link shows the exact date it stops so he can repoint in time.
// After the grace, /health is a plain 404 like any unknown word.
const HEALTH_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
function healthGraceUntil(): number | null {
  try {
    const word = healthLinkWord();
    if (word === "health") return null;
    const row = sqlite
      .query("SELECT value FROM settings WHERE key = 'health_link_generated_at'")
      .get() as { value: string } | null;
    let stamp = Number(row?.value ?? "");
    if (!Number.isFinite(stamp) || stamp <= 0) {
      if (bootError) return null;
      stamp = Date.now();
      sqlite
        .query("INSERT OR IGNORE INTO settings (key, value) VALUES ('health_link_generated_at', ?)")
        .run(String(stamp));
      const saved = sqlite
        .query("SELECT value FROM settings WHERE key = 'health_link_generated_at'")
        .get() as { value: string } | null;
      const savedStamp = Number(saved?.value ?? "");
      if (Number.isFinite(savedStamp) && savedStamp > 0) stamp = savedStamp;
    }
    const until = stamp + HEALTH_GRACE_MS;
    return until > Date.now() ? until : null;
  } catch { return null; }
}
function isHealthWord(word: string): boolean {
  return word === healthLinkWord() || (word === "health" && healthGraceUntil() !== null);
}
// Owner 2026-12-19 keep-alive fix: keep-alive har 5 minute homepage
// par aata hai, lekin stamp sirf health link par lagta tha — is liye
// Admin mein jhooti "older than 15 minutes" warning aati thi jabke
// keep-alive chal raha tha. Ab keep-alive wala homepage visit
// (/?tapone-keepalive=1) bhi stamp lagata hai; aam user visit nahi,
// taake keep-alive band ho to warning sach mein aaye.
function stampKeepAliveVisit(): void {
  const nowMs = Date.now();
  if (!bootError && nowMs - lastHealthStamp > 60_000) {
    lastHealthStamp = nowMs;
    try { sqlite.query("INSERT INTO settings (key,value) VALUES ('last_health_visit_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(nowMs)); } catch {}
  }
}
function serveHealth(req: Request): Response {
  const nowMs = Date.now();
  stampKeepAliveVisit();
  if (!bootError && nowMs - lastWakeCatchUp > 5 * 60_000) {
    lastWakeCatchUp = nowMs;
    setTimeout(() => { void dispatch("settleDueContests", {}).catch(() => {}); void flushEmailQueue(db as never).catch(() => {}); }, 0);
  }
  let databaseOk = false;
  try {
    sqlite.query("SELECT key FROM settings LIMIT 1").get();
    sqlite.query("SELECT id FROM users LIMIT 1").get();
    databaseOk = true;
  } catch { /* broken database: reported below, detail stays in logs */ }
  const websiteOk = existsSync(join(CLIENT_DIR, "index.html"));
  // Retest #28: a failed migration/boot is a clear health error
  // even if the database still answers reads — detail (file
  // names, SQL) stays in the server log, never in this body.
  const migrationsOk = !bootError;
  const coreOk = databaseOk && websiteOk && migrationsOk;
  // Fix1031 #21: disk/email/backup band ho to "ok" jhoot nahi —
  // status "degraded" dikhao, lekin site band na karo: core theek
  // ho to HTTP 200 hi rahega (keep-alive/monitor site ko mara
  // hua na samjhe), sirf core kharab ho to 503.
  let parts = { disk: "degraded", email: "degraded", backup: "degraded" } as {
    disk: "ok" | "degraded"; email: "ok" | "degraded"; backup: "ok" | "degraded";
  };
  try {
    let diskFreeBytes: number | null = null;
    try {
      const fs = statfsSync(dirname(DB_PATH));
      diskFreeBytes = Number(fs.bavail) * Number(fs.bsize);
    } catch { /* statfs unavailable: healthParts sach bolega */ }
    let dbBytes = 0;
    try { dbBytes = statSync(DB_PATH).size; } catch { /* 0 */ }
    const backup = getScheduledBackupStatus(DB_PATH);
    parts = healthParts({
      diskFreeBytes,
      dataBytes: dbBytes,
      quotaBytes: diskQuotaBytes(),
      emailConfigured: Boolean(
        process.env.RESEND_API_KEY?.trim() ||
          (process.env.EMAIL_FALLBACK_API_URL?.trim() &&
            process.env.EMAIL_FALLBACK_API_KEY?.trim()),
      ),
      backupConfigured: backup.encryptionConfigured,
      backupStale: backup.stale,
    });
  } catch { /* hisse parhe na jayen to degraded hi sach hai */ }
  const degraded =
    parts.disk !== "ok" || parts.email !== "ok" || parts.backup !== "ok";
  const body = JSON.stringify({
    status: !coreOk ? "error" : degraded ? "degraded" : "ok",
    database: databaseOk ? "ok" : "error",
    website: websiteOk ? "ok" : "error",
    migrations: migrationsOk ? "ok" : "error",
    disk: parts.disk,
    email: parts.email,
    backup: parts.backup,
    time: new Date().toISOString(),
  });
  return new Response(req.method === "HEAD" ? null : body, {
    status: coreOk ? 200 : 503,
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
function mimeFor(ext: string): string {
  return Object.prototype.hasOwnProperty.call(MIME, ext)
    ? (MIME[ext] as string)
    : "application/octet-stream";
}
function serveNotFound(): Response {
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Page not found | TapOne</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff8f1;color:#2b1a08;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center;padding:24px;box-sizing:border-box}
  .code{font-size:64px;font-weight:800;color:#f59e0b;line-height:1}
  h1{font-size:24px;margin:12px 0 8px}
  p{margin:0 0 20px;color:#6b5540}
  a{display:inline-block;background:#f59e0b;color:#fff;font-weight:700;text-decoration:none;padding:12px 24px;border-radius:999px}
</style>
</head>
<body>
<main>
  <div class="code">404</div>
  <h1>Page not found</h1>
  <p>The page you are looking for does not exist.</p>
  <a href="/">Go to TapOne home</a>
</main>
</body>
</html>`;
  return new Response(body, {
    status: 404,
    headers: {
      "content-type": "text/html; charset=utf-8",
      // Retest #76: a 404 must never be cached — a cached HTML
      // 404/fallback under an asset URL (og-image.png did this)
      // keeps serving the wrong body long after the file exists.
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}
const gzipCache = new Map<string, Uint8Array>();
async function serveStatic(pathname: string, req?: Request): Promise<Response> {
  const rel = pathname.replace(/^\/+/, "");
  const filePath = resolve(CLIENT_DIR, rel === "" ? "index.html" : rel);
  // Fresh audit #25: the prefix check needs a path separator —
  // plain startsWith(CLIENT_DIR) also matches a sibling like
  // "dist-evil/…" next to "dist". A symlink inside the build
  // pointing outside it is refused the same way (real paths
  // compared, so a symlinked CLIENT_DIR itself still works).
  const insideClientDir =
    filePath === CLIENT_DIR || filePath.startsWith(CLIENT_DIR + sep);
  let realInside = false;
  if (insideClientDir && existsSync(filePath)) {
    try {
      const realFile = realpathSync(filePath);
      const realDir = realpathSync(CLIENT_DIR);
      realInside =
        realFile === realDir || realFile.startsWith(realDir + sep);
    } catch { realInside = false; }
  }
  if (insideClientDir && realInside) {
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
      const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
      const lastModified = new Date(st.mtimeMs).toUTCString();
      if (req?.headers.get("if-none-match") === etag)
        return new Response(null, { status: 304, headers: { etag, "cache-control": cacheControl, "last-modified": lastModified } });
      // Fix 50/55 (2026-12-20): pehli dafa website halki khulay —
      // text files (JS/CSS) gzip karke bhejo, compressed copy
      // memory mein cache (hash walay naam kabhi badaltay nahi).
      const compressible = [".js", ".css", ".json", ".svg", ".txt", ".webmanifest"].includes(ext);
      if (compressible && st.size > 1024 && /\bgzip\b/.test(req?.headers.get("accept-encoding") ?? "")) {
        let gz: Uint8Array | undefined = gzipCache.get(filePath);
        if (!gz) {
          const fresh: Uint8Array = Bun.gzipSync(await Bun.file(filePath).arrayBuffer());
          if (gzipCache.size >= 64) gzipCache.clear();
          gzipCache.set(filePath, fresh);
          gz = fresh;
        }
        return new Response(gz, {
          headers: {
            "content-type": mimeFor(ext),
            "cache-control": cacheControl,
            "content-encoding": "gzip",
            vary: "accept-encoding",
            etag,
            "last-modified": lastModified,
          },
        });
      }
      return new Response(Bun.file(filePath), {
        headers: {
          "content-type": mimeFor(ext),
          "cache-control": cacheControl,
          etag,
          "last-modified": lastModified,
        },
      });
    }
  }
  // SEO files: serve the real sitemap.xml / robots.txt / favicon /
  // og-image.png / manifest, never the SPA fallback. Retest #76:
  // explicit cache headers — og-image/favicon/manifest may cache a
  // day but must revalidate after, sitemap/robots an hour, and a
  // missing file 404s no-store so the error body can never be
  // cached under the asset URL (cache poisoning). The og:image
  // meta URL is versioned (?v=2) to bypass the already-poisoned
  // unversioned cache entry without an owner Cloudflare purge.
  if (rel === "sitemap.xml" || rel === "robots.txt" || rel === "favicon.png" || rel === "favicon-96.png" || rel === "icon-192.png" || rel === "icon-512.png" || rel === "icon-maskable-512.png" || rel === "favicon.ico" || rel === "og-image.png" || rel === "manifest.webmanifest") {
    const sourcePath = join(process.cwd(), "client", rel);
    if (existsSync(sourcePath)) {
      const ext = sourcePath.slice(sourcePath.lastIndexOf("."));
      const maxAge = rel === "sitemap.xml" || rel === "robots.txt" ? 3600 : 86400;
      const st2 = await stat(sourcePath);
      const etag2 = `"${st2.size.toString(16)}-${Math.floor(st2.mtimeMs).toString(16)}"`;
      const cache2 = `public, max-age=${maxAge}, must-revalidate`;
      if (req?.headers.get("if-none-match") === etag2)
        return new Response(null, { status: 304, headers: { etag: etag2, "cache-control": cache2, "last-modified": new Date(st2.mtimeMs).toUTCString() } });
      return new Response(Bun.file(sourcePath), {
        headers: {
          "content-type": mimeFor(ext),
          "cache-control": cache2,
          etag: etag2,
          "last-modified": new Date(st2.mtimeMs).toUTCString(),
        },
      });
    }
    return new Response("Not found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  // Fresh audit #5 (soft-404): the app is hash-routed, so the only
  // real page paths are "/" (+ index.html) and the /terms + /privacy
  // shortcuts the client rewrites to their hash pages. Those serve
  // the app shell; every other unknown path is a proper 404 with a
  // page-not-found body instead of the homepage at 200 (which
  // search engines index as a duplicate homepage). Hash routes
  // never reach the server, so they are unaffected.
  // Server-rendered info pages (#15): /privacy /terms /faq etc.
  // are real pages with their own title/meta for Google; the hash
  // routes in the app keep working for old links.
  const infoSlug = rel.replace(/\/$/, "");
  if (INFO_PAGES[infoSlug]) {
    const html = renderInfoPage(infoSlug);
    if (html) return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=3600, must-revalidate" } });
  }
  const knownPage = rel === "" || rel === "index.html";
  if (!knownPage) return serveNotFound();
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
// Retest #66: a slow/trickling client must not hold a connection
// (and its buffered body) forever. Every body read has an idle
// deadline between chunks and a total deadline; either expiring
// answers 408 and drops the connection. Legit slow uploads (face
// photos on mobile data, a big restore) sit far inside these.
async function readBodyCapped(
  req: Request,
  maxBytes: number,
  totalMs = 120_000,
  idleMs = 20_000,
): Promise<Uint8Array | null | "timeout"> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  const deadline = Date.now() + totalMs;
  for (;;) {
    const waitMs = Math.min(idleMs, deadline - Date.now());
    if (waitMs <= 0) {
      await reader.cancel().catch(() => {});
      return "timeout";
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
      return "timeout";
    }
    const { done, value } = result;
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
function bodyTimeout(): Response {
  return Response.json(
    { error: { message: "That request took too long. Please try again." } },
    { status: 408 },
  );
}
function bodyTooLarge(): Response {
  return Response.json(
    { error: { message: "That request is too large." } },
    { status: 413 },
  );
}

// Audit fix #3 (2026-12-17): the client IP the actions trust for
// country lock / VPN flag / rate limits comes only from the
// connection the server itself sees. Behind Cloudflare that is
// cf-connecting-ip — Cloudflare overwrites it on every proxied
// request, so a visitor cannot forge it through the site; it is
// accepted only alongside a cf-ray header. x-forwarded-for /
// x-real-ip are NOT trusted: a visitor can send them himself and
// they would otherwise let him pick any country with no VPN flag.
// Without Cloudflare the socket address is the observed IP. A real
// VPN exit IP is observed exactly the same way, so VPN sign-ups
// still work and are flagged by the geo/VPN check in actions.ts.
//
// Fresh audit #46: cf-ray presence alone proves nothing — anyone
// who reaches the origin hostname directly can send both headers
// himself and pick any country. The cf-* headers are now trusted
// only when the connection itself corroborates Cloudflare:
//   1. CLOUDFLARE_ORIGIN_SECRET set (strongest, topology-proof):
//      the request must carry the matching x-tapone-origin-secret
//      header a Cloudflare Transform Rule adds; direct-origin
//      requests cannot know it. Configure this to fully close
//      the forge — see the env notes at the top of this file.
//   2. Otherwise the socket peer must be a published Cloudflare
//      range (direct Cloudflare-to-origin), or a private /
//      loopback address (the platform proxy in front of this
//      server on FadeHost — real visitors and direct-origin
//      requests both arrive through it, so this case alone does
//      not stop a direct-origin forge; case 1 does).
//   A public non-Cloudflare socket peer is a direct connection:
//   its cf-* headers are ignored and the socket IP is used.
// TRUST_CLOUDFLARE_HEADERS=1 restores unconditional trust if a
// platform proxy with a public address ever fronts this server.
// Cloudflare ranges: cloudflare.com/ips, checked 2026-12-17;
// they change rarely — refresh this list if country detection
// ever breaks for real visitors after a Cloudflare change.
const CLOUDFLARE_RANGES = [
  "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
  "104.16.0.0/13", "104.24.0.0/14", "108.162.192.0/18",
  "131.0.72.0/22", "141.101.64.0/18", "162.158.0.0/15",
  "172.64.0.0/13", "173.245.48.0/20", "188.114.96.0/20",
  "190.93.240.0/20", "197.234.240.0/22", "198.41.128.0/17",
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32",
  "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29",
  "2c0f:f248::/32",
];
function ipToBigInt(ip: string): { value: bigint; bits: number } | null {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    let value = 0n;
    for (const part of v4.slice(1)) {
      const n = Number(part);
      if (n > 255) return null;
      value = (value << 8n) | BigInt(n);
    }
    return { value, bits: 32 };
  }
  if (!ip.includes(":")) return null;
  // IPv4-mapped IPv6 (::ffff:1.2.3.4) compares as IPv4.
  const mapped = ip.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipToBigInt(mapped[1]!);
  const [head, tail] = ip.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];
  if (ip.includes("::") && headParts.length + tailParts.length > 7)
    return null;
  if (!ip.includes("::") && headParts.length !== 8) return null;
  const parts = ip.includes("::")
    ? [
        ...headParts,
        ...Array(8 - headParts.length - tailParts.length).fill("0"),
        ...tailParts,
      ]
    : headParts;
  let value = 0n;
  for (const part of parts) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    value = (value << 16n) | BigInt(parseInt(part, 16));
  }
  return { value, bits: 128 };
}
function ipInCidr(ip: string, cidr: string): boolean {
  const [base, prefixText] = cidr.split("/");
  const addr = ipToBigInt(ip);
  const network = ipToBigInt(base ?? "");
  const prefix = Number(prefixText);
  if (!addr || !network || addr.bits !== network.bits) return false;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > addr.bits)
    return false;
  const shift = BigInt(addr.bits - prefix);
  return addr.value >> shift === network.value >> shift;
}
function isPrivateOrLoopbackIp(ip: string): boolean {
  return [
    "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12",
    "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10",
    "::1/128", "fc00::/7", "fe80::/10",
  ].some((cidr) => ipInCidr(ip, cidr));
}
function originSecretMatches(req: Request): boolean {
  const given = req.headers.get("x-tapone-origin-secret") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(CLOUDFLARE_ORIGIN_SECRET);
  return a.length === b.length && timingSafeEqual(a, b);
}
function requestClientIp(
  req: Request,
  srv: Bun.Server<undefined>,
): string | null {
  const socketIp = srv.requestIP(req)?.address?.trim() ?? "";
  const socket = socketIp && isIP(socketIp) ? socketIp : null;
  const cfIp = req.headers.get("cf-connecting-ip")?.trim() ?? "";
  if (!cfIp || !req.headers.get("cf-ray") || !isIP(cfIp)) return socket;
  if (TRUST_CLOUDFLARE_HEADERS) return cfIp;
  if (CLOUDFLARE_ORIGIN_SECRET)
    return originSecretMatches(req) ? cfIp : socket;
  if (!socket) return cfIp;
  if (isPrivateOrLoopbackIp(socket)) return cfIp;
  return CLOUDFLARE_RANGES.some((cidr) => ipInCidr(socket, cidr))
    ? cfIp
    : socket;
}

async function handleRequest(
  req: Request,
  srv: Bun.Server<undefined>,
): Promise<Response> {
    const url = new URL(req.url);
    // Retest #28 degraded boot: only the health link answers
    // (503 with the clear error state); everything else —
    // website, actions, partner callbacks — is a retryable 503
    // so nothing runs or is consumed against a wrong schema.
    if (bootError) {
      const healthMatch = url.pathname.match(
        /^\/([a-z0-9][a-z0-9-]{1,28}[a-z0-9])\/?$/,
      );
      if (
        healthMatch &&
        isHealthWord(healthMatch[1] ?? "") &&
        (req.method === "GET" || req.method === "HEAD")
      ) {
        return serveHealth(req);
      }
      return Response.json(
        {
          status: "error",
          error: {
            message:
              "TapOne is temporarily unavailable. Please try again later.",
          },
        },
        {
          status: 503,
          headers: { "cache-control": "no-store", "retry-after": "300" },
        },
      );
    }
    if (
      url.pathname === "/" &&
      url.searchParams.get("tapone-keepalive") === "1" &&
      (req.method === "GET" || req.method === "HEAD")
    ) {
      stampKeepAliveVisit();
    }
    if (url.pathname === "/actions" || url.pathname === "/actions/") {
      if (req.method !== "POST") {
        return Response.json(
          { error: { message: "Actions are called with POST." } },
          { status: 405 },
        );
      }
      const rawBody = await readBodyCapped(req, ACTIONS_BODY_MAX);
      if (rawBody === "timeout") return bodyTimeout();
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
      const clientIp = requestClientIp(req, srv);
      // Flood brake (fresh audit #31): generous per-IP caps, with
      // tighter caps on the no-account public feed actions.
      const ipKey = clientIp ?? "unknown";
      const feedCap = PUBLIC_FEED_RATE_PER_MINUTE[body.action];
      if (
        httpRateLimited(`actions:${ipKey}`, 3000) ||
        (feedCap !== undefined &&
          httpRateLimited(`feed:${body.action}:${ipKey}`, feedCap))
      )
        return rateLimitedResponse();
      // Admin audit log (fix #40, completed fix #31): the audit
      // row is written BEFORE an Admin/manager change runs, and
      // the action is refused if that write fails — a change can
      // never happen unrecorded. The row is then marked succeeded
      // or FAILED, so a signed-in admin's refused attempts are
      // visible too. Only authenticated actors are pre-recorded
      // (an unauthenticated caller with a made-up token must not
      // flood the log). adminLogin is the exception (fresh audit
      // #33): it is recorded AFTER the outcome is known, with
      // failures coalesced, so a stranger guessing passwords
      // cannot grow the audit table one row per attempt.
      // #31 list/get/search reads are recorded too, coalesced
      // per action+IP for 60s so Admin polling cannot flood the
      // log; secrets are redacted inside recordAdminAudit.
      // Fix 37: marker -> cookie token (audit se pehle, taake
      // actor pehchan bhi asli token se ho).
      const reqCookies = parseCookies(req);
      const legacyTokens: Record<string, string> = {};
      if (body.args && typeof body.args === "object") {
        const a = body.args as Record<string, unknown>;
        for (const field of ["token", "adminToken", "panelToken"] as const) {
          if (a[field] === COOKIE_TOKEN_MARKER) a[field] = reqCookies[TOKEN_COOKIES[field]] ?? "";
          else if (typeof a[field] === "string" && (a[field] as string).length >= 32) legacyTokens[field] = a[field] as string;
        }
      }
      let auditRowId: number | null = null;
      if (isAuditedAdminAction(body.action) && body.action !== "adminLogin") {
        const args = (body.args ?? {}) as Record<string, unknown>;
        let actor: string | null = null;
        if (body.action.startsWith("manager")) {
          const token = typeof args.token === "string" ? args.token : "";
          const row = token
            ? (sqlite
                .query(
                  `SELECT u.name AS name, u.id AS id FROM sessions s
                     JOIN users u ON u.id = s.user_id
                    WHERE s.token IN (?, ?) AND u.is_chat_manager = 1
                      AND u.blocked = 0`,
                )
                .get(sessionTokenHash(token), token) as { name: string; id: number } | null)
            : null;
          if (row) actor = `Manager: ${row.name} (${row.id})`;
        } else {
          const token =
            typeof args.adminToken === "string" ? args.adminToken : "";
          const row = token
            ? (sqlite
                .query(
                  `SELECT s.user_id AS user_id, s.created_at AS created_at,
                          s.helper_id AS helper_id, h.username AS helper_name,
                          h.active AS helper_active
                     FROM sessions s
                     LEFT JOIN admin_helpers h ON h.id = s.helper_id
                    WHERE s.token IN (?, ?)`,
                )
                .get(sessionTokenHash(token), token) as {
                user_id: number;
                created_at: number;
                helper_id: number | null;
                helper_name: string | null;
                helper_active: number | null;
              } | null)
            : null;
          if (
            row &&
            row.user_id === -1 &&
            Date.now() - row.created_at <= 24 * 60 * 60 * 1000
          )
            // Helper roles (#24): the record names the helper, so
            // the owner sees who did what. A switched-off helper's
            // refused attempt is still recorded under his name.
            actor =
              row.helper_id === null
                ? ""
                : `Helper: ${row.helper_name ?? "deleted"} (${row.helper_id})`;
        }
        if (actor !== null) {
          // #31 read coalescing: one row per read action + IP per minute.
          let coalesceRead = false;
          if (isReadOnlyAdminAction(body.action)) {
            try {
              const recent = sqlite.query(
                "SELECT id FROM admin_audit_log WHERE action = ? AND ip IS ? AND created_at >= ? LIMIT 1",
              ).get(body.action, clientIp, Date.now() - 60_000) as { id: number } | null;
              coalesceRead = !!recent;
            } catch { coalesceRead = false; }
          }
          if (!coalesceRead) try {
            auditRowId = recordAdminAudit(sqlite, {
              action: body.action,
              args: body.args,
              ip: clientIp,
              adminUsername: actor || undefined,
              outcome: "attempted",
            });
          } catch (auditErr) {
            console.error("[tapone] audit log write failed:", auditErr);
            return Response.json(
              {
                error: {
                  message:
                    "The audit log could not be written, so this change was not made. Please try again.",
                },
              },
              { status: 500 },
            );
          }
        }
      }
      try {
        const data = await dispatch(body.action, body.args, clientIp);
        if (body.action === "adminLogin") {
          // Recorded after the outcome (fresh audit #33).
          // Security-question step 1 (fix #45) returns the question
          // with no token — password was right, nobody signed in
          // yet; record exactly that, not a sign-in or a failure.
          // Fail-closed like every other audited change: if the
          // row cannot be written, a just-issued token is revoked
          // and the sign-in is refused rather than unrecorded.
          const token = (data as { token?: unknown } | null)?.token;
          try {
            recordAdminLoginAudit(sqlite, {
              args: body.args,
              ip: clientIp,
              outcome: token ? "succeeded" : "question",
              adminUsername:
                (data as { role?: unknown } | null)?.role === "helper"
                  ? `Helper: ${String((data as { username?: unknown }).username ?? "")}`
                  : undefined,
            });
          } catch (auditErr) {
            console.error("[tapone] audit log write failed:", auditErr);
            if (typeof token === "string" && token) {
              try {
                sqlite
                  .query("DELETE FROM sessions WHERE token IN (?, ?) AND user_id = -1")
                  .run(sessionTokenHash(token), token);
              } catch { /* refusal below still stands */ }
            }
            return Response.json(
              {
                error: {
                  message:
                    "The audit log could not be written, so this change was not made. Please try again.",
                },
              },
              { status: 500 },
            );
          }
        } else if (auditRowId !== null) {
          try {
            markAdminAuditOutcome(sqlite, auditRowId, "succeeded");
          } catch (auditErr) {
            console.error("[tapone] audit outcome write failed:", auditErr);
          }
        }
        // Fix 37: login par token httpOnly cookie mein, jawab mein
        // sirf marker. Logout par cookie saaf. Legacy token kamyab
        // call par cookie mein shift.
        const outData = (data && typeof data === "object") ? { ...(data as Record<string, unknown>) } : data;
        const respHeaders = new Headers({ "cache-control": "no-store" });
        const setTok = (field: "token" | "adminToken" | "panelToken", value: string | null, maxAge: number) => {
          respHeaders.append("set-cookie", tokenCookieHeader(req, TOKEN_COOKIES[field], value, maxAge));
          if (field === "token") respHeaders.append("set-cookie", presentCookieHeader(req, value !== null));
        };
        if (outData && typeof outData === "object") {
          const d = outData as Record<string, unknown>;
          if (typeof d.token === "string" && d.token.length >= 32) {
            const isAdmin = body.action === "adminLogin";
            setTok(isAdmin ? "adminToken" : "token", d.token, isAdmin ? 86400 : 2592000);
            d.token = COOKIE_TOKEN_MARKER;
          }
          if (typeof d.panelToken === "string" && d.panelToken.length >= 32) {
            setTok("panelToken", d.panelToken, 2592000);
            d.panelToken = COOKIE_TOKEN_MARKER;
          }
        }
        // Audit #2: sirf asal zinda session wala purana token hi
        // cookie mein shift hota hai; nakli token cookie ko haath
        // nahi laga sakta.
        for (const [field, value] of Object.entries(legacyTokens)) {
          const f = field as "token" | "adminToken" | "panelToken";
          if (legacyTokenIsLiveSession(f, value))
            setTok(f, value, f === "adminToken" ? 86400 : 2592000);
        }
        // Audit #1: asal action ka naam "signOut" hai ("logout"
        // kabhi tha hi nahi) — is liye user cookie saaf nahi hoti
        // thi. Teeno logout par cookie lazmi saaf, legacy shift
        // ke BAAD taake clear hi aakhri hukum ho.
        if (body.action === "signOut" || body.action === "logout") setTok("token", null, 0);
        if (body.action === "adminLogout") setTok("adminToken", null, 0);
        if (body.action === "promoterPanelLogout") setTok("panelToken", null, 0);
        return Response.json({ data: outData ?? null }, { headers: respHeaders });
      } catch (err) {
        if (body.action === "adminLogin") {
          // Coalesced failure row (fresh audit #33); best-effort —
          // no change happened, so the login error itself is the
          // answer either way.
          try {
            recordAdminLoginAudit(sqlite, {
              args: body.args,
              ip: clientIp,
              outcome: "failed",
            });
          } catch (auditErr) {
            console.error("[tapone] audit log write failed:", auditErr);
          }
        } else if (auditRowId !== null) {
          try {
            markAdminAuditOutcome(sqlite, auditRowId, "failed");
          } catch (auditErr) {
            console.error("[tapone] audit outcome write failed:", auditErr);
          }
        }
        // Audit #1: logout request server par fail bhi ho jaye to
        // cookie phir bhi saaf karo — shared phone par purana
        // session cookie zinda na rahe.
        const errResp = errorResponse(err);
        if (body.action === "signOut" || body.action === "logout") {
          errResp.headers.append("set-cookie", tokenCookieHeader(req, TOKEN_COOKIES.token, null, 0));
          errResp.headers.append("set-cookie", presentCookieHeader(req, false));
        }
        if (body.action === "adminLogout")
          errResp.headers.append("set-cookie", tokenCookieHeader(req, TOKEN_COOKIES.adminToken, null, 0));
        if (body.action === "promoterPanelLogout")
          errResp.headers.append("set-cookie", tokenCookieHeader(req, TOKEN_COOKIES.panelToken, null, 0));
        return errResp;
      }
    }
    if (url.pathname === "/partner-open") {
      // Fresh audit #53: signed short-lived card link. The real
      // partner URL (with its api_key) exists only in this 302 -
      // never in an API payload. No-store + no-referrer so the
      // signed link itself is not cached or leaked onward.
      if (req.method !== "GET")
        return new Response("Method not allowed", { status: 405 });
      if (httpRateLimited(`partner-open:${requestClientIp(req, srv) ?? "unknown"}`, 600))
        return rateLimitedResponse();
      const target = await resolvePartnerOpenUrl(
        makeCtx().db<typeof schema>(),
        url.searchParams.get("t") ?? "",
      );
      if (!target)
        return new Response(
          "This link has expired. Go back to TapOne and tap the card again.",
          {
            status: 410,
            headers: {
              "content-type": "text/plain; charset=utf-8",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          },
        );
      return new Response(null, {
        status: 302,
        headers: {
          location: target,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
      });
    }
    if (url.pathname === "/click-ad-go") {
      // Click Ads proof (#18): the Smartlink button opens THIS
      // one-time server redirect, so the ad-open is observed by
      // the server (challenge + IP + user-agent checked) before
      // the 302 to the network. No hit = no proof = no credit.
      if (req.method !== "GET")
        return new Response("Method not allowed", { status: 405 });
      if (httpRateLimited(`click-ad-go:${requestClientIp(req, srv) ?? "unknown"}`, 600))
        return rateLimitedResponse();
      const target = await resolveClickAdGo(
        makeCtx().db<typeof schema>(),
        url.searchParams.get("t") ?? "",
        requestClientIp(req, srv),
        req.headers.get("user-agent") ?? "",
      );
      if (!target)
        return new Response(
          "This ad link has expired. Go back to TapOne and tap the ad again.",
          {
            status: 410,
            headers: {
              "content-type": "text/plain; charset=utf-8",
              "cache-control": "no-store",
              "referrer-policy": "no-referrer",
            },
          },
        );
      return new Response(null, {
        status: 302,
        headers: {
          location: target,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
      });
    }
    if (url.pathname === "/click-ads-frame") {
      if (req.method !== "GET")
        return new Response("Method not allowed", { status: 405 });
      return serveClickAdsFrame(req);
    }
    if (url.pathname === "/theoremreach-callback") {
      // Flood brake (fresh audit #31): per-partner-IP + global cap.
      if (
        httpRateLimited(`callback:${requestClientIp(req, srv) ?? "unknown"}`, 3000) ||
        httpRateLimited("callback:all", 12000)
      )
        return rateLimitedResponse();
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
      // Flood brake (fresh audit #31): per-partner-IP + global cap.
      if (
        httpRateLimited(`callback:${requestClientIp(req, srv) ?? "unknown"}`, 3000) ||
        httpRateLimited("callback:all", 12000)
      )
        return rateLimitedResponse();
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
      // Flood brake (fresh audit #31): per-partner-IP + global cap.
      if (
        httpRateLimited(`callback:${requestClientIp(req, srv) ?? "unknown"}`, 3000) ||
        httpRateLimited("callback:all", 12000)
      )
        return rateLimitedResponse();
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
      // Flood brake (fresh audit #31): per-partner-IP + global cap.
      if (
        httpRateLimited(`callback:${requestClientIp(req, srv) ?? "unknown"}`, 3000) ||
        httpRateLimited("callback:all", 12000)
      )
        return rateLimitedResponse();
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
      // Retest #50: same duplicate-parameter refusal as the
      // generic partner route — a duplicated payout/status/hash
      // name must never silently pick one value from a captured
      // callback URL. Refuse the call.
      {
        const seen = new Set<string>();
        let duplicateParam = false;
        url.searchParams.forEach((_value, name) => {
          if (seen.has(name)) duplicateParam = true;
          seen.add(name);
        });
        if (duplicateParam)
          return Response.json(
            { error: { message: "Duplicate callback parameter." } },
            { status: 400 },
          );
      }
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
          // Fresh audit #52: the handler checks the callback really
          // came from GemiAd's server IP (status/payout/eventId are
          // unsigned) — pass the server-observed IP, never q.ip.
        }, requestClientIp(req, srv));
        return Response.json(data ?? { status: "ok" });
      } catch (err) {
        return errorResponse(err);
      }
    }
    if (url.pathname.startsWith("/partner-callback/")) {
      // Flood brake (fresh audit #31): per-partner-IP + global cap.
      if (
        httpRateLimited(`callback:${requestClientIp(req, srv) ?? "unknown"}`, 3000) ||
        httpRateLimited("callback:all", 12000)
      )
        return rateLimitedResponse();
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
      const params: Record<string, string> = Object.create(null);
      // Fresh audit #50: a duplicated parameter name must never
      // silently overwrite the signed value (appending
      // &payout=999 to a captured callback URL). Refuse the call.
      let duplicateParam = false;
      url.searchParams.forEach((value, name) => {
        if (name in params) duplicateParam = true;
        params[name] = value;
      });
      if (duplicateParam)
        return Response.json(
          { error: { message: "Duplicate callback parameter." } },
          { status: 400 },
        );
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
      const rawAuditBody = await readBodyCapped(req, AUDIT_BODY_MAX, 30_000);
      if (rawAuditBody === "timeout") return bodyTimeout();
      if (rawAuditBody === null) return bodyTooLarge();
      let body: { adminToken?: unknown; page?: unknown; search?: unknown };
      try {
        body = JSON.parse(new TextDecoder().decode(rawAuditBody)) as typeof body;
      } catch {
        return Response.json({ error: { message: "Request body was not valid JSON." } }, { status: 400 });
      }
      const token = resolveAdminDirectToken(req, typeof body.adminToken === "string" ? body.adminToken : "");
      const row = token
        ? (sqlite
            .query("SELECT user_id, created_at, helper_id FROM sessions WHERE token IN (?, ?)")
            .get(sessionTokenHash(token), token) as { user_id: number; created_at: number; helper_id: number | null } | null)
        : null;
      if (
        !row ||
        row.user_id !== -1 ||
        row.helper_id !== null ||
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

    // #78 step-up, fix19 #9: when Admin TOTP is on, sensitive
    // downloads/restore need the code entered ONCE for this sign-in
    // session (at login or Admin -> Settings) — it then covers the
    // whole session, exactly like the action-side step-up; the
    // 10-minute re-asking is gone here too. 2FA off = unchanged.
    // Fail-closed: any read error refuses the download, never opens it.
    const adminStepUpOk = (token: string): boolean => {
      try {
        const secret = sqlite.query("SELECT value FROM settings WHERE key='admin_totp_secret'").get() as {value:string}|null;
        const key = "admin_stepup_" + createHash("sha256").update(token).digest("hex").slice(0,24);
        const row = sqlite.query("SELECT value FROM settings WHERE key=?").get(key) as {value:string}|null;
        return adminDownloadStepUpOk(secret?.value, row?.value, Date.now());
      } catch { return false; }
    };
    if (url.pathname === "/admin-csv") {
      // Admin CSV download (owner order 2026-12-17): Users /
      // Withdrawals as an Excel-openable .csv that follows the
      // list on screen (search + withdrawal status filter), all
      // matching rows, not just the 50-row page. Admin session
      // only (user_id -1, 24h window), token ONLY in the
      // Authorization header like the backup — the file carries
      // emails, IPs and payout details. Anyone else gets a plain
      // 404. The download is audit-logged before the file is
      // handed over (fail-closed, fix #31 pattern).
      if (req.method !== "GET")
        return Response.json({ error: { message: "CSV is downloaded with GET." } }, { status: 405 });
      const auth = req.headers.get("authorization") ?? "";
      const token = resolveAdminDirectToken(req, auth.startsWith("Bearer ") ? auth.slice(7) : "");
      const row = token
        ? (sqlite
            .query("SELECT user_id, created_at, helper_id FROM sessions WHERE token IN (?, ?)")
            .get(sessionTokenHash(token), token) as { user_id: number; created_at: number; helper_id: number | null } | null)
        : null;
      if (
        !row ||
        row.user_id !== -1 ||
        row.helper_id !== null ||
        Date.now() - row.created_at > 24 * 60 * 60 * 1000
      ) {
        return new Response("Not found", { status: 404 });
      }
      if (!adminStepUpOk(token))
        return Response.json({ error: { message: "Step-up verification required: enter your authenticator code in Admin \u2192 Settings \u2192 Two-factor authentication, then try again." } }, { status: 403 });
      const kind = url.searchParams.get("kind") ?? "";
      const search = (url.searchParams.get("search") ?? "").slice(0, 200);
      const status = url.searchParams.get("status") ?? "all";
      if (
        (kind !== "users" && kind !== "withdrawals") ||
        (kind === "withdrawals" &&
          !(CSV_WITHDRAWAL_STATUSES as readonly string[]).includes(status))
      ) {
        return Response.json(
          { error: { message: "Unknown CSV download." } },
          { status: 400 },
        );
      }
      let csvAuditId: number;
      try {
        csvAuditId = recordAdminAudit(sqlite, {
          action: "adminCsvDownload",
          args: kind === "users" ? { kind, search } : { kind, status, search },
          ip: requestClientIp(req, srv),
          outcome: "attempted",
        });
      } catch (auditErr) {
        console.error("[tapone] audit log write failed:", auditErr);
        return Response.json(
          { error: { message: "The audit log could not be written, so the CSV was not downloaded." } },
          { status: 500 },
        );
      }
      try {
        // #22: streamed row-by-row — a lakhs-row export never sits
        // whole in memory.
        const csv =
          kind === "users"
            ? streamUsersCsv(sqlite, search)
            : streamWithdrawalsCsv(sqlite, status, search);
        const stamp = new Date().toISOString().slice(0, 10);
        return new Response(auditOutcomeStream(csv, sqlite, csvAuditId), {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="tapone-${kind}-${stamp}.csv"`,
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      } catch (err) {
        try {
          markAdminAuditOutcome(sqlite, csvAuditId, "failed");
        } catch { /* attempt row already stored */ }
        console.error("[tapone] csv download error:", err);
        return Response.json(
          { error: { message: "CSV download failed. Please try again." } },
          { status: 500 },
        );
      }
    }
    if (
      url.pathname === "/admin-backup" ||
      url.pathname === "/admin-restore" ||
      url.pathname === "/admin-backup-status"
    ) {
      // Admin full backup/restore (owner order 2026-12-14, photos
      // added fix #12 2026-12-16): download = one ZIP with the whole
      // SQLite database AND every uploaded photo (avatars, face
      // verification, help/proof screenshots) + checksum manifest.
      // Restore upload is validated and STAGED only; it applies on
      // the next restart, before the DB opens, keeping the current
      // data as a safety copy. Admin session only (user_id -1, same
      // 24h window as private blobs). Audit fix #11: the token rides
      // ONLY in the Authorization header — a ?t= token would land in
      // browser history, server/proxy logs and referrers, and this
      // endpoint hands over the whole database.
      const auth = req.headers.get("authorization") ?? "";
      const token = resolveAdminDirectToken(req, auth.startsWith("Bearer ") ? auth.slice(7) : "");
      const row = token
        ? (sqlite
            .query("SELECT user_id, created_at, helper_id FROM sessions WHERE token IN (?, ?)")
            .get(sessionTokenHash(token), token) as { user_id: number; created_at: number; helper_id: number | null } | null)
        : null;
      if (
        !row ||
        row.user_id !== -1 ||
        row.helper_id !== null ||
        Date.now() - row.created_at > 24 * 60 * 60 * 1000
      ) {
        return new Response("Not found", { status: 404 });
      }
      if (url.pathname !== "/admin-backup-status" && !adminStepUpOk(token))
        return Response.json({ error: { message: "Step-up verification required: enter your authenticator code in Admin \u2192 Settings \u2192 Two-factor authentication, then try again." } }, { status: 403 });
      if (url.pathname === "/admin-backup-status") {
        if (req.method !== "GET")
          return Response.json({ error: { message: "Backup status is read with GET." } }, { status: 405 });
        let parts: ReturnType<typeof backupPartsInfo> | null = null;
        try { parts = backupPartsInfo(DB_PATH, BLOBS_DIR); } catch { parts = null; }
        return Response.json(
          { data: { ...getScheduledBackupStatus(DB_PATH), usage: serverUsage(DB_PATH, BLOBS_DIR), backupParts: parts } },
          { headers: { "cache-control": "private, no-store" } },
        );
      }
      if (url.pathname === "/admin-restore") {
        if (req.method !== "POST")
          return Response.json({ error: { message: "Restore is uploaded with POST." } }, { status: 405 });
        let restoreAuditId: number;
        try {
          restoreAuditId = recordAdminAudit(sqlite, {
            action: "adminRestoreStage",
            args: {},
            ip: requestClientIp(req, srv),
            outcome: "attempted",
          });
        } catch (auditErr) {
          console.error("[tapone] audit log write failed:", auditErr);
          return Response.json(
            { error: { message: "The audit log could not be written, so the restore was not staged." } },
            { status: 500 },
          );
        }
        const uploadTmp = join(
          dirname(DB_PATH),
          `.tapone-restore-upload-${Date.now()}-${randomBytes(6).toString("hex")}.enc`,
        );
        try {
          // Fix19 #4: the upload streams to a temp file and the
          // restore decrypts/extracts chunk by chunk — a big
          // backup is never held whole in memory.
          const declared = Number(req.headers.get("content-length") ?? "");
          const saved =
            Number.isFinite(declared) && declared > RESTORE_BODY_MAX
              ? null
              : await saveUploadStreamToFile(req.body, uploadTmp, RESTORE_BODY_MAX, {
                  totalMs: 15 * 60_000,
                  idleMs: 30_000,
                });
          if (saved === "timeout") {
            markAdminAuditOutcome(sqlite, restoreAuditId, "failed");
            return bodyTimeout();
          }
          if (saved === null) {
            markAdminAuditOutcome(sqlite, restoreAuditId, "failed");
            return bodyTooLarge();
          }
          const staged = await stageRestorePartFile(uploadTmp, DB_PATH, req.headers.get("x-tapone-confirm-old-restore") === "1"); // #28 + #58 parts
          const photos = staged.photos ?? 0;
          try {
            markAdminAuditOutcome(sqlite, restoreAuditId, "succeeded");
          } catch (auditErr) {
            console.error("[tapone] audit outcome write failed:", auditErr);
          }
          return Response.json({
            ok: true,
            photos,
            complete: staged.complete,
            received: staged.received,
            total: staged.total,
            message: staged.complete
              ? "Backup checked and ready. Restart/redeploy the site once within 24 hours to apply it; the current data is kept as a safety copy."
              : `Part ${staged.received} of ${staged.total} received. Upload the remaining part file(s) — restore stages only when every part has arrived.`,
          });
        } catch (err) {
          try {
            markAdminAuditOutcome(sqlite, restoreAuditId, "failed");
          } catch { /* attempt row already stored */ }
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
        } finally {
          await unlink(uploadTmp).catch(() => {});
        }
      }
      // Retest #67: backups are encrypted; without the env key no
      // plain backup is handed out at all.
      if (!secretEncryptionConfigured()) {
        return Response.json(
          {
            error: {
              message:
                "Backup encryption key is not set. Set TAPONE_SECRET_ENCRYPTION_KEY on the server, then download the backup again.",
            },
          },
          { status: 503 },
        );
      }
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
      const tmp = join(dirname(DB_PATH), `.tapone-backup-${Date.now()}.db`);
      let backupAuditId: number;
      try {
        backupAuditId = recordAdminAudit(sqlite, {
          action: "adminBackupDownload",
          args: { file: `tapone-backup-${stamp}.zip.enc` },
          ip: requestClientIp(req, srv),
          outcome: "attempted",
        });
      } catch (auditErr) {
        console.error("[tapone] audit log write failed:", auditErr);
        return Response.json(
          { error: { message: "The audit log could not be written, so the backup was not downloaded." } },
          { status: 500 },
        );
      }
      try {
        sqlite.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
        // #58: ?part=N downloads that encrypted part only (photos
        // alag parts mein); no part = whole backup as before.
        // Fix19 #1: every part of one set carries the SAME backupId
        // + createdAt — Admin passes the set ID from backup status
        // (survives a restart between parts); without it the
        // server-side download set (stable until the data changes)
        // supplies it. A fresh ID per part made restore impossible.
        const partParam = Number(url.searchParams.get("part") ?? "0");
        const downloadSet = backupDownloadSet(DB_PATH, BLOBS_DIR);
        const askedId = url.searchParams.get("backupId") ?? "";
        const backupId = /^bk_[A-Za-z0-9_-]+$/.test(askedId)
          ? askedId
          : downloadSet.backupId;
        const askedCreatedAt = url.searchParams.get("createdAt") ?? "";
        const createdAt =
          Number.isFinite(Date.parse(askedCreatedAt)) &&
          Date.parse(askedCreatedAt) <= Date.now() + 60_000
            ? askedCreatedAt
            : downloadSet.createdAt;
        if (partParam <= 0 && downloadSet.wholeTooLarge) {
          // Past the restore ceiling the whole file could never be
          // restored — refuse it instead of handing out a useless
          // download; Admin offers the parts instead.
          await unlink(tmp).catch(() => {});
          try { markAdminAuditOutcome(sqlite, backupAuditId, "failed"); } catch { /* attempt row stored */ }
          return Response.json(
            { error: { message: "Backup bara hai — parts mein download karein (saaray parts ek saath rakhein, restore ke liye sab chahiye)." } },
            { status: 413 },
          );
        }
        const partInfo = partParam > 0 ? downloadSet : null;
        const zip = encryptBackupStream(
          partParam > 0
            ? streamBackupPartZip(tmp, BLOBS_DIR, partParam, { backupId, createdAt, planPaths: backupPartPlanPaths(DB_PATH, BLOBS_DIR), onDone: () => { void unlink(tmp).catch(() => {}); } })
            : streamBackupZip(tmp, BLOBS_DIR, () => {
                void unlink(tmp).catch(() => {});
              }),
        );
        try { sqlite.query("INSERT INTO settings (key,value) VALUES ('last_backup_download_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(Date.now())); } catch {}
        return new Response(auditOutcomeStream(zip, sqlite, backupAuditId), {
          headers: {
            "content-type": "application/octet-stream",
            "content-disposition": `attachment; filename="tapone-backup-${stamp}${partParam > 0 ? `.part${partParam}of${partInfo?.parts.length ?? partParam}` : ""}.zip.enc"`,
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          },
        });
      } catch (err) {
        await unlink(tmp).catch(() => {});
        throw err;
      }
    }
    if (url.pathname.startsWith("/blobs/")) {
      const key = decodeURIComponent(url.pathname.slice("/blobs/".length));
      const file = Bun.file(existingBlobFile(key));
      if (await file.exists()) {
        const meta = await blobs.head(key);
        // Private uploads: face-verification photos, Help screenshots
        // and proof screenshots need a valid session — the Admin
        // session, or the owning user's session. Retest #72: the
        // token rides ONLY in the Authorization header. A ?t= token
        // is refused, because URLs land in browser history,
        // server/proxy logs and referrers; Admin fetches the bytes
        // with the header and displays a blob: object URL instead.
        // Public blobs (profile pictures) stay open.
        const isPrivate =
          key.startsWith("face-verification/") ||
          key.startsWith("help/") ||
          key.startsWith("proof/");
        if (isPrivate && !meta?.public) {
          const auth = req.headers.get("authorization") ?? "";
          const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
          const blobCookies = parseCookies(req);
          const token = bearer && bearer !== COOKIE_TOKEN_MARKER ? bearer : (blobCookies[TOKEN_COOKIES.adminToken] ?? blobCookies[TOKEN_COOKIES.token] ?? "");
          let allowed = false;
          if (token) {
            const row = sqlite
              .query(
                `SELECT s.user_id AS user_id, s.created_at AS created_at,
                        s.last_seen_at AS last_seen_at,
                        s.helper_id AS helper_id, h.active AS helper_active,
                        h.permissions_json AS permissions_json,
                        u.blocked AS user_blocked,
                        u.email_verified AS user_email_verified
                   FROM sessions s
                   LEFT JOIN admin_helpers h ON h.id = s.helper_id
                   LEFT JOIN users u ON u.id = s.user_id
                  WHERE s.token IN (?, ?)`,
              )
              .get(sessionTokenHash(token), token) as {
              user_id: number;
              created_at: number;
              helper_id: number | null;
              helper_active: number | null;
              permissions_json: string | null;
              last_seen_at: number | null;
              user_blocked: number | null;
              user_email_verified: number | null;
            } | null;
            if (row) {
              if (row.user_id === -1 && row.helper_id === null)
                allowed = Date.now() - row.created_at <= 24 * 60 * 60 * 1000;
              else if (row.user_id === -1 && row.helper_active === 1) {
                // Helper roles (#24): face photos need the
                // face_verify tick, Help screenshots the inbox
                // tick; proof screenshots stay owner-only.
                const perms = parseAdminPermissions(row.permissions_json);
                allowed =
                  Date.now() - row.created_at <= 24 * 60 * 60 * 1000 &&
                  ((key.startsWith("face-verification/") &&
                    helperHasPermission(perms, "face_verify")) ||
                    (key.startsWith("help/") &&
                      helperHasPermission(perms, "inbox")));
              }
              else {
                // #29 blocked / idle-expired / unverified user:
                // old token cannot open face/help/proof photos.
                const owner = key.match(/user-(\d+)-/);
                const lastSeenMs = row.last_seen_at ?? row.created_at;
                allowed = privateBlobOwnerAllowed({
                  ownerId: owner ? Number(owner[1]) : null,
                  sessionUserId: row.user_id,
                  blocked: row.user_blocked === 1,
                  emailVerified: row.user_email_verified === 1,
                  lastSeenMs,
                  nowMs: Date.now(),
                });
                if (!allowed && row.user_id > 0 && sessionIdleExpired(lastSeenMs, Date.now())) {
                  try {
                    sqlite.query("DELETE FROM sessions WHERE token IN (?, ?)").run(sessionTokenHash(token), token);
                  } catch { /* refusal stands */ }
                }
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
    if (healthMatch && isHealthWord(healthMatch[1] ?? "")) {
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
    return serveStatic(url.pathname, req);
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
//   from storage.googleapis.com. jsdelivr is path-restricted to
//   the exact pinned MediaPipe package (retest #27), so no other
//   jsdelivr package can run or be fetched on the page.
// - No 'unsafe-inline' script (retest #27): the inline scripts
//   in index.html (dark-mode theme init + the two instant-
//   prerender scripts, fix 1 2026-12-20) are allowlisted by
//   their sha256 hashes. If any script's text ever changes,
//   recompute its hash or that script is blocked (the prerender
//   ones decide home-vs-dashboard first paint — blocked, a
//   signed-in user flashes the homepage). script-src-attr 'none' blocks
//   inline event handlers; style 'unsafe-inline' remains for
//   React style attributes and the Google button.
// - img-src https: covers game/offerwall art, flags and Google
//   profile pictures; network/country detection is server-side (fix #3).
// - HSTS + upgrade-insecure-requests only on HTTPS requests (the
//   proxy's x-forwarded-proto), no includeSubDomains/preload, so
//   the http root behaviour the owner left alone (#14) is
//   untouched and local http testing still works.
const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'sha256-fgqcR6CvkHF0x/Dmw+NKS8LblsOcHxR2Hm6ypNjhqpc=' 'sha256-mzsJ5SglWWoCOQ4bPjqAOoMlcVLaYjufM7iHJ9jCCbU=' 'sha256-VF1qIjZHWjmaIXxqUxO+iCF5BaxquA8LVzFLgpUcJRw=' 'wasm-unsafe-eval' https://accounts.google.com https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/ https://static.cloudflareinsights.com https://challenges.cloudflare.com",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline' https://accounts.google.com https://fonts.googleapis.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://accounts.google.com https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/ https://storage.googleapis.com https://cloudflareinsights.com https://challenges.cloudflare.com",
  "frame-src 'self' https://accounts.google.com https://challenges.cloudflare.com",
  "media-src 'self' blob:",
  "worker-src 'self' blob: https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "manifest-src 'self'",
  // Fix 10 (2026-12-19): prefetch-src removed — browsers do not
  // recognise it and logged a console error on every load.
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
  // #35 (2026-12-18): action responses (balances, sessions) are
  // never cacheable, success or error.
  if (pathname === "/actions" || pathname === "/actions/")
    response.headers.set("cache-control", "no-store");
  // Same value browsers already default to: cross-origin links
  // (offerwalls, smartlink) still receive the site origin for
  // attribution, never the full path/query.
  setIfAbsent("referrer-policy", "strict-origin-when-cross-origin");
  setIfAbsent("x-permitted-cross-domain-policies", "none");
  if (isHttps)
    setIfAbsent("strict-transport-security", "max-age=31536000; includeSubDomains");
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
    pathname === "/partner-open" ||
    pathname === "/theoremreach-callback" ||
    pathname === "/pubscale-callback" ||
    pathname === "/pubscale-chargeback" ||
    pathname.startsWith("/blobs/face-verification/") ||
    pathname.startsWith("/blobs/help/") ||
    pathname.startsWith("/blobs/proof/");
  if (isPrivatePath)
    setIfAbsent("cross-origin-resource-policy", "same-origin");
}

if (!CLOUDFLARE_ORIGIN_SECRET && !TRUST_CLOUDFLARE_HEADERS)
  console.warn(
    "[tapone] CLOUDFLARE_ORIGIN_SECRET is not set: cf-* headers are trusted from Cloudflare-range/private sockets only. Set it (plus a Cloudflare Transform Rule adding x-tapone-origin-secret) to fully stop direct-origin country forgery.",
  );
const server = Bun.serve({
  port: PORT,
  hostname: HOST,
  // Retest #66: drop connections idle (no data either way) for
  // 60s — slow-loris header/body trickles and stalled downloads
  // cannot pile up. Streaming backup/CSV chunks keep resetting it.
  idleTimeout: 60,
  // Restore uploads may be up to RESTORE_BODY_MAX; Bun's default
  // 128 MB would refuse a large legitimate backup.
  maxRequestBodySize: RESTORE_BODY_MAX + 1024 * 1024,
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
  // Retest #28: never settle/pay on a degraded boot.
  if (bootError) {
    console.error(
      `[tapone] contest auto-settle (${reason}) skipped — degraded boot: ${bootError}`,
    );
    return;
  }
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

// Retest #68: daily scheduled encrypted backup (keep 7, byte-capped).
// Skipped on a degraded boot — never back up a half-migrated DB.
// #102 (owner-approved 2026-12-19): purani bari avatar photos —
// jo browser-shrink se pehle full-size store hui theen — boot par
// khud 256px WebP ho jati hain. Dikhne mein bilkul waisi hi
// (fixed-size circle, aspect ratio same), sirf file choti. Naya
// key/URL milta hai taake immutable cache purani bari photo na
// pakray rahe. Order safe hai: pehle nayi photo likho, phir DB
// row guarded update karo (picture_url abhi bhi purana ho tabhi),
// phir purani blob delete karo jab koi row usay na dikhaye. Crash
// beech mein ho to ya purani photo chalti rahegi ya nayi — kabhi
// tooti hui nahi. Jo photo pehle se choti hai woh chhui nahi
// jati, is liye har boot par dobara chalana safe (idempotent) hai.
async function shrinkExistingAvatars(): Promise<void> {
  const rows = sqlite
    .query(
      "SELECT id, picture_url FROM users WHERE picture_url LIKE '%/blobs/%'",
    )
    .all() as { id: number; picture_url: string }[];
  const byKey = new Map<string, { id: number; picture_url: string }[]>();
  for (const row of rows) {
    const at = row.picture_url.indexOf("/blobs/");
    if (at < 0) continue;
    let key: string;
    try {
      key = decodeURIComponent(
        row.picture_url.slice(at + "/blobs/".length).split(/[?#]/)[0] ?? "",
      );
    } catch {
      continue;
    }
    if (!key.startsWith("avatars/")) continue;
    const list = byKey.get(key) ?? [];
    list.push(row);
    byKey.set(key, list);
  }
  let shrunkCount = 0;
  let savedBytes = 0;
  for (const [key, owners] of byKey) {
    try {
      const file = existingBlobFile(key);
      const st = await stat(file).catch(() => null);
      if (!st || st.size === 0 || st.size > 16 * 1024 * 1024) continue;
      const original = await readFile(file);
      const shrunk = await shrinkAvatarBytes(original);
      if (!shrunk) continue;
      const ownerId = owners[0]!.id;
      const newKey = `avatars/user-${ownerId}-${randomBytes(16).toString("hex")}`;
      await blobs.put(newKey, shrunk.bytes, {
        contentType: shrunk.mimeType,
        public: true,
      });
      const newUrl = await blobs.getUrl(newKey);
      let updated = 0;
      for (const owner of owners) {
        const res = sqlite
          .query(
            "UPDATE users SET picture_url = ? WHERE id = ? AND picture_url = ?",
          )
          .run(newUrl, owner.id, owner.picture_url) as { changes: number };
        updated += res.changes;
      }
      if (updated === 0) {
        // Photo beech mein badal gayi — nayi copy hatao, asal
        // wali jaisi hai waisi rehne do.
        await blobs.delete(newKey).catch(() => {});
        continue;
      }
      const stillUsed = sqlite
        .query(
          "SELECT COUNT(*) AS n FROM users WHERE picture_url LIKE ?",
        )
        .get(`%/blobs/${encodeURIComponent(key)}%`) as { n: number };
      if (Number(stillUsed.n) === 0) await blobs.delete(key).catch(() => {});
      shrunkCount++;
      savedBytes += original.length - shrunk.bytes.length;
    } catch {
      // Ek photo fail ho to baaki chalti rahen; purani photo
      // waisi hi dikhti rahegi.
    }
  }
  if (shrunkCount > 0)
    console.log(
      `[tapone] avatar shrink: ${shrunkCount} purani photo choti, ${savedBytes} bytes bache`,
    );
}
if (!bootError) { try { migrateBlobLayout(BLOBS_DIR); } catch {} }
if (!bootError) { const t = setTimeout(() => { void shrinkExistingAvatars().catch(() => {}); }, 15_000); (t as unknown as { unref?: () => void }).unref?.(); }
// #61 pending VPN queue khud check: boot par + har ghantay (quota
// khatam ho to pending rehte hain, aglay din khud uth jate hain).
if (!bootError) {
  const vpnTimer = setInterval(() => { void recheckPendingVpnUsers(db as never, 100).catch(() => {}); }, 60 * 60 * 1000);
  // Fix1031b #15: quota khulne (naya din) par atki queued email
  // khud jaye — har 5 minute flush; quota full ho to kuch nahi hota.
  const emailTimer = setInterval(() => { void flushEmailQueue(db as never).catch(() => {}); }, 5 * 60 * 1000);
  (emailTimer as unknown as { unref?: () => void }).unref?.();
  setTimeout(() => { void flushEmailQueue(db as never).catch(() => {}); }, 20_000);
  (vpnTimer as unknown as { unref?: () => void }).unref?.();
  setTimeout(() => { void recheckPendingVpnUsers(db as never, 100).catch(() => {}); }, 30_000);
}
if (!bootError) startScheduledBackups({ dbPath: DB_PATH, blobsDir: BLOBS_DIR, onAlert: (message) => {
  // #58 alert chup chaap nahi: Admin bell mein warning.
  // Fix1031 #21: restart par wohi backup alert dobara na jaye —
  // DB claim, ek hi qisam ka alert din mein ek dafa.
  const alertKey = `backup:${message.slice(0, 60)}`;
  let claimed = true;
  try { claimed = claimAdminAlertDaySync(sqlite, alertKey); } catch { /* purana rawaiya */ }
  if (claimed) {
    try {
      sqlite.query("INSERT INTO admin_notifications (type, user_name, read, created_at) VALUES ('health_alert', ?, 0, ?)").run(message.slice(0, 500), Date.now());
    } catch (err) {
      releaseAdminAlertDaySync(sqlite, alertKey);
      console.error("[tapone] backup alert bell failed:", err);
    }
  }
  console.error(`[tapone] BACKUP ALERT: ${message}`);
} });
else console.error("[tapone] scheduled backup skipped — degraded boot.");
