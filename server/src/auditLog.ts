// Admin audit log (fix #40, owner order 2026-12-16): every change
// made from the Admin panel is recorded — what changed, who did it
// (the Admin username), from which IP, and when — and shown in
// Admin → Audit Log with search + pagination.
//
// Capture point is the standalone server's /actions dispatch
// (server.ts): every Admin action passes through it, so a future
// Admin feature is recorded automatically with no extra code. Only
// SUCCESSFUL changes are recorded (a refused/failed action changed
// nothing). Read-only Admin actions (list/get/search) are not
// changes and are skipped. Admin login, backup download and
// restore staging are recorded too.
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

const READ_ONLY_PREFIXES = ["adminList", "adminGet", "adminSearch"];

/** True when this action changes something from the Admin panel. */
export function isAuditedAdminAction(action: string): boolean {
  if (action === "adminLogin") return true;
  if (!action.startsWith("admin")) return false;
  return !READ_ONLY_PREFIXES.some((p) => action.startsWith(p));
}

const SENSITIVE_KEY =
  /(token|password|secret|hash|credential|api[_-]?key|private|answer|recovery|^key$)/i;

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.startsWith("data:") || value.length > 500)
      return `[large text hidden — ${value.length} characters]`;
    return value.length > 240 ? `${value.slice(0, 240)}…` : value;
  }
  if (depth >= 4) return "[…]";
  if (Array.isArray(value))
    return value.slice(0, 20).map((v) => sanitizeValue(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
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
  adminBackupDownload: "Full backup downloaded",
  adminRestoreStage: "Backup restore staged",
};

function humanizeAction(action: string): string {
  const known = ACTION_LABELS[action];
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
  pick("decision", a.decision ?? a.status);
  pick("country", a.countryCode ?? a.code);
  if (typeof a.newEmail === "string" && a.newEmail.trim())
    hints.push(`email ${a.newEmail.trim().toLowerCase().slice(0, 60)}`);
  if (typeof a.amountCents === "number")
    hints.push(`$${(a.amountCents / 100).toFixed(2)}`);
  if (typeof a.blocked === "boolean") hints.push(a.blocked ? "blocked" : "unblocked");
  if (typeof a.active === "boolean") hints.push(a.active ? "on" : "off");
  return hints.length ? `${base} — ${hints.join(", ")}` : base;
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
}

export function recordAdminAudit(
  sqlite: AuditSqlite,
  entry: { action: string; args?: unknown; ip?: string | null; adminUsername?: string },
): void {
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
  sqlite
    .query(
      `INSERT INTO admin_audit_log
         (action, summary, detail_json, admin_username, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      entry.action,
      auditSummary(entry.action, entry.args),
      sanitizeAuditArgs(entry.args),
      username,
      entry.ip ?? null,
      Date.now(),
    );
}

export function listAdminAudit(
  sqlite: AuditSqlite,
  opts: { page?: number; search?: string; pageSize?: number },
): { rows: AuditRow[]; total: number; page: number; pageSize: number } {
  ensureAuditTable(sqlite);
  const pageSize = Math.min(100, Math.max(1, opts.pageSize ?? 50));
  const page = Math.max(0, Math.floor(opts.page ?? 0));
  const q = (opts.search ?? "").trim();
  const pattern = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const where = pattern
    ? `WHERE action LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\'
         OR detail_json LIKE ? ESCAPE '\\' OR admin_username LIKE ? ESCAPE '\\'
         OR ip LIKE ? ESCAPE '\\'`
    : "";
  const params = pattern ? [pattern, pattern, pattern, pattern, pattern] : [];
  const totalRow = sqlite
    .query(`SELECT COUNT(*) AS n FROM admin_audit_log ${where}`)
    .get(...params) as { n: number };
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
