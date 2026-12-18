// Admin audit log (fix #40, owner order 2026-12-16): every change
// made from the Admin panel is recorded — what changed, who did it
// (the Admin username), from which IP, and when — and shown in
// Admin → Audit Log with search + pagination.
//
// Capture point is the standalone server's /actions dispatch
// (server.ts): every Admin action passes through it, so a future
// Admin feature is recorded automatically with no extra code.
// Fix #31 (2026-12-17): the row is written BEFORE the action runs
// (fail-closed — if the audit write fails, the action is refused,
// so no change can happen unrecorded) and then marked succeeded
// or FAILED, so refused attempts by a signed-in admin are visible
// too. Chat-manager block/unblock/delete actions are recorded
// with the manager as actor. Read-only Admin actions
// (list/get/search) are not changes and are skipped. Admin login
// (success and failure), backup download and restore staging are
// recorded too.
//
// Secrets are NEVER stored: any argument whose name looks like a
// token / password / secret / key / hash is replaced with
// "[hidden]" before the row is written, long text is truncated,
// and the whole detail is size-capped.

export interface AuditSqlite {
  exec(sql: string): void;
  query(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface AuditRow {
  id: number;
  action: string;
  summary: string;
  detail: string;
  adminUsername: string;
  ip: string | null;
  createdAt: string;
}

export const READ_ONLY_PREFIXES = ["adminList", "adminGet", "adminSearch"];
export function isReadOnlyAdminAction(action: string): boolean {
  return READ_ONLY_PREFIXES.some((p) => action.startsWith(p));
}
const MANAGER_ACTIONS = new Set([
  "managerBlockChatUser",
  "managerUnblockChatUser",
  "managerDeleteChatMessage",
]);

/** #31 complete record: EVERY Admin action is audited, mutations
 *  and list/get/search reads alike (reads are coalesced in
 *  dispatch so polling cannot flood the log). */
export function isAuditedAdminAction(action: string): boolean {
  if (MANAGER_ACTIONS.has(action)) return true;
  return action.startsWith("admin");
}

// Fix #31: "key" anywhere in the name (pubscalePubKey slipped past
// the old api-key-only pattern), a bare redeem "code" (the code
// itself is money), signatures, cookies and auth fields.
// Fresh audit #25: the secret link words too — adminRouteWord,
// panelRouteWord and healthWord were stored in plain text in the
// audit detail, so anyone reading the log (or a backup) learned
// the very words meant to stay secret.
const SENSITIVE_KEY =
  /(token|password|secret|hash|credential|key|private|answer|recovery|totp|signature|cookie|session|auth|routeword|healthword|salt|question|security|otp|pin|bearer|api|feedsecret|offerToken|^code$|redeemcode)/i;

// Secrets also hide inside string values — an offerwall URL the
// owner pastes can carry ?api_key=… and a script tag can carry a
// data-key. Redact those in place so the rest stays readable.
function redactStringSecrets(value: string): string {
  return value
    .replace(
      /([?&#](?:api[_-]?key|access[_-]?token|token|secret|password|signature|hash|key|code|otp)=)[^&#\s"']+/gi,
      "$1[hidden]",
    )
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/g, "$1[hidden]")
    .replace(/otpauth:\/\/[^\s"']+/gi, "otpauth://[hidden]")
    .replace(/\b(?:secret|password|api[_-]?key|token)\s*[:=]\s*[^\s,;"']+/gi, (m) => `${m.split(/[:=]/)[0]}=[hidden]`);
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.startsWith("data:") || value.length > 500)
      return `[large text hidden — ${value.length} characters]`;
    const clean = redactStringSecrets(value);
    return clean.length > 240 ? `${clean.slice(0, 240)}…` : clean;
  }
  if (depth >= 4) return "[…]";
  if (Array.isArray(value))
    return value.slice(0, 20).map((v) => sanitizeValue(v, depth + 1));
  if (typeof value === "object") {
    // Null-prototype: a "__proto__" argument key must be stored
    // as data, not swallowed by (or mutate) the prototype.
    const out: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      out[k] = SENSITIVE_KEY.test(k) ? "[hidden]" : sanitizeValue(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** Args with every secret-looking value removed, as a JSON string. */
export function sanitizeAuditArgs(args: unknown): string {
  try {
    const clean = sanitizeValue(args ?? {}, 0);
    const json = JSON.stringify(clean);
    return json.length > 2000 ? `${json.slice(0, 2000)}…` : json;
  } catch {
    return "{}";
  }
}

const ACTION_LABELS: Record<string, string> = {
  adminLogin: "Admin signed in",
  adminSetSecurityQuestion: "Admin security question set / changed",
  adminRemoveSecurityQuestion: "Admin security question removed",
  adminUpdateSettings: "Settings saved",
  adminUpdateRouteWords: "Admin / panel route words changed",
  adminUpdateHealthWord: "Health link word changed",
  adminDecideWithdrawal: "Withdrawal decided",
  adminDecideProofReward: "Proof reward decided",
  adminDecideFaceVerification: "Face verification decided",
  adminDeleteFaceVerification: "Face verification deleted",
  adminSetUserBlocked: "User blocked / unblocked",
  adminSetUserCountry: "User country changed",
  adminResetUserLogin: "User login reset (new email + password)",
  adminAdjustBalance: "User balance adjusted",
  adminAdjustCheckin: "User check-in adjusted",
  adminAdjustDailyContest: "User Daily Contest adjusted",
  adminAdjustAffiliateInvites: "User affiliate invites adjusted",
  adminAdjustLifetimeEarned: "User lifetime earnings adjusted",
  adminMessageUser: "Message sent to a user",
  adminReply: "Help message replied",
  adminApproveHelpMessage: "Help message approved",
  adminSendChatMessage: "Live Chat message sent",
  adminBlockChatUser: "Live Chat user blocked",
  adminUnblockChatUser: "Live Chat user unblocked",
  adminDeleteChatMessage: "Live Chat message deleted",
  adminSetChatManager: "Live Chat manager changed",
  adminMarkLiveChatRead: "Live Chat marked read",
  adminCreateAnnouncement: "Announcement created",
  adminUpdateAnnouncement: "Announcement updated",
  adminDeleteAnnouncement: "Announcement deleted",
  adminCreateRedeemCode: "Redeem code created",
  adminSetRedeemCodeActive: "Redeem code switched on/off",
  adminDeleteRedeemCode: "Redeem code deleted",
  adminBanCountry: "Country banned",
  adminUnbanCountry: "Country unbanned",
  adminMarkNotificationsRead: "Notifications marked read",
  adminMarkPostbacksReviewed: "Postbacks marked reviewed",
  adminManualCreditPostback: "Postback manually credited",
  adminReversePostback: "Postback manually reversed",
  adminBackfillVpnFlags: "VPN flags rechecked",
  adminAddWithdrawMethod: "Withdraw method added",
  adminUpdateWithdrawMethod: "Withdraw method updated",
  adminRemoveWithdrawMethod: "Withdraw method removed",
  adminSetBuiltinWithdrawMethods: "Built-in withdraw methods changed",
  adminUpsertContent: "Offerwall / survey / game saved",
  adminDeleteContent: "Offerwall / survey / game deleted",
  adminUpsertPartnerCallback: "Partner callback saved",
  adminSetPartnerCallbackActive: "Partner callback switched on/off",
  adminRemovePartnerCallback: "Partner callback removed",
  adminCreatePromoterPanel: "Promoter panel created",
  adminChangePromoterPanelPassword: "Promoter panel password changed",
  adminDeletePromoterPanel: "Promoter panel deleted",
  managerBlockChatUser: "Live Chat user blocked by manager",
  managerUnblockChatUser: "Live Chat user unblocked by manager",
  managerDeleteChatMessage: "Live Chat message deleted by manager",
  adminCreateHelper: "Admin helper created",
  adminUpdateHelper: "Admin helper permissions / on-off changed",
  adminResetHelperPassword: "Admin helper password reset",
  adminDeleteHelper: "Admin helper deleted",
  adminBackupDownload: "Full backup downloaded",
  adminCsvDownload: "CSV downloaded",
  adminRestoreStage: "Backup restore staged",
};

function humanizeAction(action: string): string {
  const known = Object.prototype.hasOwnProperty.call(ACTION_LABELS, action)
    ? ACTION_LABELS[action]
    : undefined;
  if (known) return known;
  const words = action
    .replace(/^admin/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : action;
}

/** One plain-English line for the list, with the target when known. */
export function auditSummary(action: string, args: unknown): string {
  const base = humanizeAction(action);
  const a = (args ?? {}) as Record<string, unknown>;
  const hints: string[] = [];
  const pick = (label: string, v: unknown) => {
    if (typeof v === "number" || (typeof v === "string" && v.trim()))
      hints.push(`${label} ${String(v).slice(0, 60)}`);
  };
  pick("user", a.userId);
  pick("id", a.id ?? a.withdrawalId ?? a.messageId ?? a.postbackId);
  pick("helper", a.helperId);
  if (action === "adminCreateHelper" && typeof a.username === "string" && a.username.trim())
    hints.push(`helper ${a.username.trim().toLowerCase().slice(0, 60)}`);
  pick("decision", a.decision ?? a.status);
  pick("country", a.countryCode);
  if (typeof a.newEmail === "string" && a.newEmail.trim())
    hints.push(`email ${a.newEmail.trim().toLowerCase().slice(0, 60)}`);
  if (typeof a.amountCents === "number")
    hints.push(`$${(a.amountCents / 100).toFixed(2)}`);
  if (typeof a.blocked === "boolean") hints.push(a.blocked ? "blocked" : "unblocked");
  if (typeof a.active === "boolean") hints.push(a.active ? "on" : "off");
  return hints.length ? `${base} — ${hints.join(", ")}` : base;
}

// Fresh audit #25: rows written before the route/health words
// were redacted still hold them in plain text — scrub those
// rows once per database handle, the first time the table is
// ensured after this fix lands.
const scrubbedHandles = new WeakSet<object>();
function scrubStoredLinkWords(sqlite: AuditSqlite): void {
  if (scrubbedHandles.has(sqlite)) return;
  scrubbedHandles.add(sqlite);
  try {
    const rows = sqlite
      .query(`SELECT id, detail_json FROM admin_audit_log`)
      .all() as { id: number; detail_json: string }[];
    for (const row of rows) {
      try {
        const clean = sanitizeAuditArgs(JSON.parse(row.detail_json));
        if (clean !== row.detail_json)
          sqlite
            .query("UPDATE admin_audit_log SET detail_json = ? WHERE id = ?")
            .run(clean, row.id);
      } catch { /* one unreadable row never blocks the log */ }
    }
  } catch { /* table not there yet: nothing stored to scrub */ }
}

export function ensureAuditTable(sqlite: AuditSqlite): void {
  sqlite.exec(
    `CREATE TABLE IF NOT EXISTS admin_audit_log (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       action TEXT NOT NULL,
       summary TEXT NOT NULL DEFAULT '',
       detail_json TEXT NOT NULL DEFAULT '{}',
       admin_username TEXT NOT NULL DEFAULT '',
       ip TEXT,
       created_at INTEGER NOT NULL
     )`,
  );
  sqlite.exec(
    "CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log (created_at DESC, id DESC)",
  );
  sqlite.exec(
    "CREATE INDEX IF NOT EXISTS admin_audit_log_action_idx ON admin_audit_log (action, id DESC)",
  );
  sqlite.exec(
    "CREATE INDEX IF NOT EXISTS admin_audit_log_action_created_idx ON admin_audit_log (action, created_at DESC, id DESC)",
  );
  ensureAuditFts(sqlite);
  scrubStoredLinkWords(sqlite);
}


// Retest #63: audit search was a 5-column LIKE '%q%' scan (plus a
// COUNT over the same scan) — the log only grows, so search degraded
// forever. FTS5 trigram (same scene as users_fts, migration 0061)
// narrows 3+ character queries to candidates; the exact LIKE still
// decides, so search meaning is unchanged. Created here as well as
// in migration 0064 so a database that reaches this code without
// the migration (restored backup) still gets it; failure (no FTS5)
// never breaks the log — search falls back to plain LIKE.
const auditFtsHandles = new WeakSet<object>();
function ensureAuditFts(sqlite: AuditSqlite): boolean {
  if (auditFtsHandles.has(sqlite)) return true;
  try {
    const exists = sqlite
      .query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'admin_audit_log_fts'",
      )
      .get();
    if (!exists) {
      sqlite.exec(
        `CREATE VIRTUAL TABLE admin_audit_log_fts USING fts5(
           action, summary, detail_json, admin_username, ip,
           content='admin_audit_log', content_rowid='id',
           tokenize='trigram')`,
      );
      sqlite.exec(
        "INSERT INTO admin_audit_log_fts(admin_audit_log_fts) VALUES('rebuild')",
      );
    }
    sqlite.exec(`DROP TRIGGER IF EXISTS admin_audit_log_fts_ai`);
    sqlite.exec(`CREATE TRIGGER admin_audit_log_fts_ai
      AFTER INSERT ON admin_audit_log BEGIN
        INSERT INTO admin_audit_log_fts(rowid, action, summary, detail_json, admin_username, ip)
        VALUES (new.id, new.action, new.summary, new.detail_json, new.admin_username, coalesce(new.ip, ''));
      END`);
    sqlite.exec(`DROP TRIGGER IF EXISTS admin_audit_log_fts_ad`);
    sqlite.exec(`CREATE TRIGGER admin_audit_log_fts_ad
      AFTER DELETE ON admin_audit_log BEGIN
        INSERT INTO admin_audit_log_fts(admin_audit_log_fts, rowid, action, summary, detail_json, admin_username, ip)
        VALUES ('delete', old.id, old.action, old.summary, old.detail_json, old.admin_username, coalesce(old.ip, ''));
      END`);
    sqlite.exec(`DROP TRIGGER IF EXISTS admin_audit_log_fts_au`);
    sqlite.exec(`CREATE TRIGGER admin_audit_log_fts_au
      AFTER UPDATE OF action, summary, detail_json, admin_username, ip ON admin_audit_log BEGIN
        INSERT INTO admin_audit_log_fts(admin_audit_log_fts, rowid, action, summary, detail_json, admin_username, ip)
        VALUES ('delete', old.id, old.action, old.summary, old.detail_json, old.admin_username, coalesce(old.ip, ''));
        INSERT INTO admin_audit_log_fts(rowid, action, summary, detail_json, admin_username, ip)
        VALUES (new.id, new.action, new.summary, new.detail_json, new.admin_username, coalesce(new.ip, ''));
      END`);
    auditFtsHandles.add(sqlite);
    return true;
  } catch {
    return false;
  }
}

export function recordAdminAudit(
  sqlite: AuditSqlite,
  entry: {
    action: string;
    args?: unknown;
    ip?: string | null;
    adminUsername?: string;
    /** Fix #31: rows are written before the action runs; the
     *  dispatch then marks the outcome. "attempted" rows whose
     *  outcome update never landed still prove the attempt. */
    outcome?: "attempted" | "succeeded" | "failed";
  },
): number {
  ensureAuditTable(sqlite);
  let username = entry.adminUsername ?? "";
  if (!username && entry.action === "adminLogin") {
    const u = (entry.args as { username?: unknown } | undefined)?.username;
    if (typeof u === "string" && u.trim()) username = u.trim();
  }
  if (!username) {
    try {
      const row = sqlite
        .query("SELECT value FROM settings WHERE key = 'admin_username'")
        .get() as { value: string } | null;
      username = row?.value || "Admin";
    } catch {
      username = "Admin";
    }
  }
  const outcome = entry.outcome ?? "succeeded";
  const summary =
    auditSummary(entry.action, entry.args) +
    (outcome === "failed"
      ? " — FAILED"
      : outcome === "attempted"
        ? " — attempted"
        : "");
  sqlite
    .query(
      `INSERT INTO admin_audit_log
         (action, summary, detail_json, admin_username, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entry.action,
      summary,
      sanitizeAuditArgs(entry.args),
      username,
      entry.ip ?? null,
      Date.now(),
    );
  const row = sqlite
    .query("SELECT last_insert_rowid() AS id")
    .get() as { id: number };
  return row.id;
}

// Fresh audit #33: adminLogin is the one audited action an
// unauthenticated stranger can invoke at will. Pre-writing a row
// for every attempt (fix #31) let anyone grow the database (and
// bury the real log) with failed-login rows, faster than the
// login lockout ever engages — the row was written before the
// lockout check inside the action. So login is recorded AFTER
// the outcome is known (server.ts): a success or security-
// question step always gets its own row, while failures are
// coalesced — one row per (IP, username) per hour with a running
// attempt count, and at most a handful of NEW failure rows per
// hour overall, further failures folding into the latest row.
// The owner still sees that guessing happened, from where, and
// how many times; the table just cannot be flooded.
const LOGIN_FAIL_WINDOW_MS = 60 * 60 * 1000;
const LOGIN_FAIL_NEW_ROWS_PER_HOUR = 10;

export function recordAdminLoginAudit(
  sqlite: AuditSqlite,
  entry: {
    args?: unknown;
    ip?: string | null;
    outcome: "succeeded" | "failed" | "question";
    /** Helper roles (#24): "Helper: <username>" for a helper sign-in. */
    adminUsername?: string;
  },
): number {
  if (entry.outcome !== "failed") {
    const id = recordAdminAudit(sqlite, {
      action: "adminLogin",
      args: entry.args,
      ip: entry.ip,
      adminUsername: entry.adminUsername,
      outcome: entry.outcome === "question" ? "attempted" : "succeeded",
    });
    if (entry.outcome === "question")
      markAdminAuditOutcome(sqlite, id, "question");
    return id;
  }
  ensureAuditTable(sqlite);
  const now = Date.now();
  const since = now - LOGIN_FAIL_WINDOW_MS;
  const usernameRaw = (entry.args as { username?: unknown } | undefined)
    ?.username;
  const username =
    typeof usernameRaw === "string" && usernameRaw.trim()
      ? usernameRaw.trim()
      : "";
  const ip = entry.ip ?? null;
  type FailRow = { id: number; summary: string; detail_json: string };
  const sameSource = sqlite
    .query(
      `SELECT id, summary, detail_json FROM admin_audit_log
        WHERE action = 'adminLogin' AND summary LIKE '% — FAILED%'
          AND created_at >= ? AND ip IS ? AND lower(admin_username) = lower(?)
        ORDER BY id DESC LIMIT 1`,
    )
    .get(since, ip, username) as FailRow | null;
  let foldInto = sameSource;
  if (!foldInto) {
    const recent = sqlite
      .query(
        `SELECT COUNT(*) AS n FROM admin_audit_log
          WHERE action = 'adminLogin' AND summary LIKE '% — FAILED%'
            AND created_at >= ?`,
      )
      .get(since) as { n: number };
    if (recent.n >= LOGIN_FAIL_NEW_ROWS_PER_HOUR)
      foldInto = sqlite
        .query(
          `SELECT id, summary, detail_json FROM admin_audit_log
            WHERE action = 'adminLogin' AND summary LIKE '% — FAILED%'
              AND created_at >= ?
            ORDER BY id DESC LIMIT 1`,
        )
        .get(since) as FailRow | null;
  }
  if (!foldInto)
    return recordAdminAudit(sqlite, {
      action: "adminLogin",
      args: entry.args,
      ip,
      outcome: "failed",
    });
  // Fold this attempt into the existing row: bump the count in
  // the summary, remember the latest source in the detail, and
  // refresh created_at so the row stays the current episode.
  const countMatch = / — FAILED ×(\d+)$/.exec(foldInto.summary);
  const count = (countMatch ? Number.parseInt(countMatch[1]!, 10) : 1) + 1;
  const base = foldInto.summary.replace(/ — FAILED( ×\d+)?$/, "");
  let detail: Record<string, unknown> = {};
  try {
    detail = JSON.parse(foldInto.detail_json) as Record<string, unknown>;
  } catch { /* keep the count even if old detail is unreadable */ }
  detail.failedAttempts = count;
  detail.lastIp = ip;
  detail.lastUsername = username;
  sqlite
    .query(
      "UPDATE admin_audit_log SET summary = ?, detail_json = ?, created_at = ? WHERE id = ?",
    )
    .run(
      `${base} — FAILED ×${count}`,
      sanitizeAuditArgs(detail),
      now,
      foldInto.id,
    );
  return foldInto.id;
}

/** Fix #31: settle a pre-written audit row once the action's
 *  outcome is known. Best-effort by design — the attempt row is
 *  already stored, so a failure here never un-records the change. */
export function markAdminAuditOutcome(
  sqlite: AuditSqlite,
  id: number,
  outcome: "succeeded" | "failed" | "question",
): void {
  const row = sqlite
    .query("SELECT summary FROM admin_audit_log WHERE id = ?")
    .get(id) as { summary: string } | null;
  if (!row) return;
  const base = row.summary.replace(/ — (attempted|FAILED)$/, "");
  sqlite
    .query("UPDATE admin_audit_log SET summary = ? WHERE id = ?")
    .run(outcome === "failed"
      ? `${base} — FAILED`
      : outcome === "question"
        ? `${base} — security question asked`
        : base,
    id,
  );
}

export function listAdminAudit(
  sqlite: AuditSqlite,
  opts: { page?: number; search?: string; pageSize?: number },
): { rows: AuditRow[]; total: number; page: number; pageSize: number } {
  ensureAuditTable(sqlite);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 50));
  const requestedPage = Math.max(0, Math.floor(opts.page ?? 0));
  const q = (opts.search ?? "").trim();
  const pattern = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  // Retest #63: 3+ char queries narrow via FTS first (exact LIKE
  // still decides); shorter queries keep the plain LIKE.
  const phrase =
    q.length >= 3 && /[\p{L}\p{N}]/u.test(q)
      ? `"${q.replace(/"/g, '""')}"`
      : null;
  const fts = phrase && ensureAuditFts(sqlite) ? phrase : null;
  const where = pattern
    ? `WHERE ${fts ? "id IN (SELECT rowid FROM admin_audit_log_fts WHERE admin_audit_log_fts MATCH ?) AND " : ""}(action LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\'
         OR detail_json LIKE ? ESCAPE '\\' OR admin_username LIKE ? ESCAPE '\\'
         OR ip LIKE ? ESCAPE '\\')`
    : "";
  const params = pattern
    ? [...(fts ? [fts] : []), pattern, pattern, pattern, pattern, pattern]
    : [];
  const totalRow = sqlite
    .query(`SELECT COUNT(*) AS n FROM admin_audit_log ${where}`)
    .get(...params) as { n: number };
  // Audit #18: clamp to the last page that really exists, same
  // as every other Admin list.
  const page =
    totalRow.n <= 0
      ? 0
      : Math.min(requestedPage, Math.floor((totalRow.n - 1) / pageSize));
  const raw = sqlite
    .query(
      `SELECT id, action, summary, detail_json, admin_username, ip, created_at
         FROM admin_audit_log ${where}
        ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, page * pageSize) as {
    id: number;
    action: string;
    summary: string;
    detail_json: string;
    admin_username: string;
    ip: string | null;
    created_at: number;
  }[];
  return {
    rows: raw.map((r) => ({
      id: r.id,
      action: r.action,
      summary: r.summary,
      detail: r.detail_json,
      adminUsername: r.admin_username,
      ip: r.ip,
      createdAt: new Date(r.created_at).toISOString(),
    })),
    total: totalRow.n,
    page,
    pageSize,
  };
}
