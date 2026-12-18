// Admin CSV downloads (owner order 2026-12-17): Users and
// Withdrawals as an Excel-openable .csv, served by the standalone
// server at /admin-csv with the Admin token in the Authorization
// header (same rule as the backup download — never in the URL).
// The export follows the list on screen: the current search (and,
// for withdrawals, the status filter) decides which rows land in
// the file, but ALL matching rows are included, not just the
// 50-row page. Retest #69 (sensitive-data minimisation): a CSV
// is a plain-text file that can be forwarded or left in Downloads,
// so it never carries password hashes, session tokens, Offer
// Tokens, IP addresses or ISPs; emails and payout destinations
// are masked to just enough to recognise the row (the full values
// stay in Admin, behind the Admin session). Every download is
// written to the Admin Audit Log
// before the file is handed over (server.ts, fail-closed).

export interface CsvSqlite {
  query(sql: string): {
    all(...params: unknown[]): unknown[];
    iterate?(...params: unknown[]): Iterable<unknown>;
  };
}

type Cell = string | number | null | undefined;

/** One CSV cell: quoted when needed, quotes doubled, and a
 *  spreadsheet formula starter (= + - @ | %, also after leading
 *  spaces/tabs — fresh audit #25: Excel trims those and still
 *  runs " =SUM(…)") neutralised so a crafted username/note
 *  cannot run as a formula when the owner opens the file in
 *  Excel. A plain negative amount ("-5.00") is a number, not a
 *  formula, and passes through plain. */
function csvCell(value: Cell): string {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  let text = value;
  const trimmed = text.replace(/^\s+/, "");
  if (
    /^[=+\-@|%]/.test(trimmed) &&
    !/^-?\d+(\.\d+)?$/.test(trimmed.trim())
  )
    text = `'${text}`;
  return /[",\n\r\t]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const csvLine = (row: Cell[]) => row.map(csvCell).join(",");

/** Rows one at a time (#22): bun:sqlite statement iteration never
 *  materialises the whole result, so a lakhs-row export holds one
 *  row + one output chunk in memory, not the table + file twice. */
function* iterateRows<T>(
  sqlite: CsvSqlite,
  sqlText: string,
  params: unknown[],
): Generator<T> {
  const stmt = sqlite.query(sqlText);
  if (stmt.iterate) {
    yield* stmt.iterate(...params) as Iterable<T>;
  } else {
    yield* stmt.all(...params) as T[];
  }
}

/** Chunked CSV text: BOM + header first, then ~500 rows per chunk. */
function* csvChunks(
  header: string[],
  rows: Iterable<Cell[]>,
): Generator<string> {
  // BOM so Excel reads UTF-8 names/flags correctly; CRLF line ends.
  let chunk = `\uFEFF${csvLine(header)}\r\n`;
  let n = 0;
  for (const row of rows) {
    chunk += `${csvLine(row)}\r\n`;
    if (++n >= 500) {
      yield chunk;
      chunk = "";
      n = 0;
    }
  }
  if (chunk) yield chunk;
}

function csvStream(chunks: Generator<string>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const it = chunks[Symbol.iterator]();
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = it.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
    cancel() {
      it.return?.(undefined as never);
    },
  });
}

const usd = (cents: number) => (cents / 100).toFixed(2);
const iso = (ms: number | null) =>
  ms == null ? "" : new Date(ms).toISOString();
const yesNo = (v: number) => (v === 1 ? "Yes" : "No");

/** "ahmee@example.com" -> "a***@example.com" (#69). */
function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${email[0]}***${email.slice(at)}`;
}

/** Payout destination -> last 4 characters only (#69): enough to
 *  match a payment record, useless to anyone who finds the file.
 *  Email-shaped destinations keep the masked-email form. */
function maskPayoutValue(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return maskEmail(text);
  const compact = text.replace(/\s+/g, "");
  return compact.length <= 4 ? "****" : `****${compact.slice(-4)}`;
}

/** Same search semantics as adminListUsers / adminListWithdrawals:
 *  substring match, % and _ in the typed text are literal. */
function searchPattern(search: string): string | null {
  const q = search.trim().slice(0, 200);
  if (!q) return null;
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** FTS5 trigram candidate narrowing (#22, migration 0061): same
 *  rule as the Admin lists — 3+ characters narrow via the index,
 *  the exact LIKE still decides. */
function ftsPhrase(search: string): string | null {
  const q = search.trim().slice(0, 200);
  if (q.length < 3 || !/[\p{L}\p{N}]/u.test(q)) return null;
  return `"${q.replace(/"/g, '""')}"`;
}

interface UserCsvRow {
  user_code: string;
  name: string;
  email: string;
  country_name: string | null;
  country_code: string | null;
  vpn_suspected: number;
  vpn_checked: number;
  login_method: string;
  balance_cents: number;
  total_earned_cents: number;
  level: number;
  blocked: number;
  face_verified: number;
  referral_code: string;
  invited_by_code: string | null;
  created_at: number;
  last_seen_at: number;
}

/** Verified users only — the same rows Admin → Users shows
 *  (unverified email signups stay hidden, owner order 2026-12-02). */
function* usersCsvChunks(sqlite: CsvSqlite, search: string): Generator<string> {
  const pattern = searchPattern(search);
  const phrase = ftsPhrase(search);
  const where = pattern
    ? `WHERE ${phrase ? "+u.email_verified" : "u.email_verified"} = 1 AND (
         u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR
         u.user_code LIKE ? ESCAPE '\\' OR u.offer_token LIKE ? ESCAPE '\\' OR
         u.country_name LIKE ? ESCAPE '\\' OR u.country_code LIKE ? ESCAPE '\\')
         ${phrase ? "AND u.id IN (SELECT rowid FROM users_fts WHERE users_fts MATCH ?)" : ""}`
    : "WHERE u.email_verified = 1";
  const params = pattern
    ? [pattern, pattern, pattern, pattern, pattern, pattern, ...(phrase ? [phrase] : [])]
    : [];
  const rows = iterateRows<UserCsvRow>(
    sqlite,
    `SELECT u.user_code, u.name, u.email, u.country_name,
            u.country_code, u.vpn_suspected, u.vpn_checked, u.login_method,
            u.balance_cents, u.total_earned_cents, u.level, u.blocked,
            u.face_verified, u.referral_code,
            r.user_code AS invited_by_code, u.created_at, u.last_seen_at
       FROM users u
       LEFT JOIN users r ON r.id = u.referred_by_id
       ${where}
       ORDER BY u.id DESC`,
    params,
  );
  yield* csvChunks(
    [
      "User ID", "Name", "Email (masked)", "Country", "Country code",
      "VPN use", "Login method", "Balance (USD)",
      "Lifetime earned (USD)", "Level", "Blocked", "Face verified",
      "Referral code", "Invited by", "Joined", "Last seen",
    ],
    (function* () {
      for (const u of rows)
        yield [
          u.user_code, u.name, maskEmail(u.email),
          u.country_name, u.country_code,
          u.vpn_suspected === 1 ? "Yes" : u.vpn_checked >= 3 ? "No" : "Pending check",
          u.login_method, usd(u.balance_cents), usd(u.total_earned_cents),
          u.level, yesNo(u.blocked), yesNo(u.face_verified), u.referral_code,
          u.invited_by_code, iso(u.created_at), iso(u.last_seen_at),
        ] as Cell[];
    })(),
  );
}

export function streamUsersCsv(
  sqlite: CsvSqlite,
  search: string,
): ReadableStream<Uint8Array> {
  return csvStream(usersCsvChunks(sqlite, search));
}

export function buildUsersCsv(sqlite: CsvSqlite, search: string): string {
  return [...usersCsvChunks(sqlite, search)].join("");
}

// Built-in method labels (mirror METHODS in actions.ts; custom
// methods the owner added live in withdraw_methods as custom_<id>).
const BUILTIN_METHOD_LABELS: Record<string, string> = {
  easypaisa: "Easypaisa",
  jazzcash: "JazzCash",
  bank: "Bank Transfer",
  bank_ach: "Bank Transfer (ACH)",
  paypal: "PayPal",
  binance: "Binance USDT",
  wise: "Wise",
  payoneer: "Payoneer",
  upi: "UPI",
};

interface WithdrawalCsvRow {
  id: number;
  user_code: string;
  name: string;
  email: string;
  amount_cents: number;
  method: string;
  details_json: string;
  status: string;
  created_at: number;
  decided_at: number | null;
  payment_reference: string;
}

export const CSV_WITHDRAWAL_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "awaiting_verification",
  "all",
] as const;

function* withdrawalsCsvChunks(
  sqlite: CsvSqlite,
  status: string,
  search: string,
): Generator<string> {
  const pattern = searchPattern(search);
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (status !== "all") {
    clauses.push("w.status = ?");
    params.push(status);
  }
  if (pattern) {
    clauses.push(
      `(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR
        u.user_code LIKE ? ESCAPE '\\' OR w.method LIKE ? ESCAPE '\\' OR
        w.details_json LIKE ? ESCAPE '\\' OR w.status LIKE ? ESCAPE '\\' OR
        w.payment_reference LIKE ? ESCAPE '\\')`,
    );
    params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern);
    const phrase = ftsPhrase(search);
    if (phrase) {
      clauses.push(
        `w.id IN (
           SELECT id FROM withdrawals
            WHERE user_id IN (SELECT rowid FROM users_fts WHERE users_fts MATCH ?)
           UNION
           SELECT rowid FROM withdrawals_fts WHERE withdrawals_fts MATCH ?
           UNION
           SELECT id FROM withdrawals WHERE payment_reference LIKE ? ESCAPE '\\'
         )`,
      );
      params.push(phrase, phrase, pattern);
    }
  }
  const rows = iterateRows<WithdrawalCsvRow>(
    sqlite,
    `SELECT w.id, u.user_code, u.name, u.email, w.amount_cents, w.method,
            w.details_json, w.status, w.created_at, w.decided_at,
            w.payment_reference
       FROM withdrawals w
       INNER JOIN users u ON u.id = w.user_id
       ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
       ORDER BY w.id DESC`,
    params,
  );
  const customLabels = new Map<string, string>();
  try {
    for (const r of sqlite
      .query("SELECT id, label FROM withdraw_methods")
      .all() as { id: number; label: string }[])
      customLabels.set(`custom_${r.id}`, r.label);
  } catch { /* no custom methods table yet: built-in labels only */ }
  const detailsText = (json: string): string => {
    try {
      const parsed: unknown = JSON.parse(json);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        return Object.entries(parsed as Record<string, unknown>)
          .map(([k, v]) => `${k}: ${maskPayoutValue(v)}`)
          .join("; ");
    } catch { /* unparseable details are never exported raw (#69) */ }
    return "****";
  };
  yield* csvChunks(
    [
      "Withdrawal ID", "User ID", "Name", "Email (masked)", "Amount (USD)", "Method",
      "Payout details (masked)", "Status", "Requested", "Decided",
      "Payment reference",
    ],
    (function* () {
      for (const w of rows)
        yield [
          w.id, w.user_code, w.name, maskEmail(w.email), usd(w.amount_cents),
          (Object.prototype.hasOwnProperty.call(BUILTIN_METHOD_LABELS, w.method)
        ? BUILTIN_METHOD_LABELS[w.method]
        : undefined) ??
        customLabels.get(w.method) ??
        w.method,
          detailsText(w.details_json), w.status,
          iso(w.created_at), iso(w.decided_at),
          w.payment_reference ?? "",
        ] as Cell[];
    })(),
  );
}

export function streamWithdrawalsCsv(
  sqlite: CsvSqlite,
  status: string,
  search: string,
): ReadableStream<Uint8Array> {
  return csvStream(withdrawalsCsvChunks(sqlite, status, search));
}

export function buildWithdrawalsCsv(
  sqlite: CsvSqlite,
  status: string,
  search: string,
): string {
  return [...withdrawalsCsvChunks(sqlite, status, search)].join("");
}
