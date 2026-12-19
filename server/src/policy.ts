// Pure policy helpers (retest 2026-12-18 approved fixes). Kept free
// of DB/React so the money-path tests can pin the exact rules.
export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000; // 1 month
export const SESSION_TOUCH_MS = 60 * 60 * 1000;
export const NAME_CHANGE_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;
export const MAX_NAME_CHANGES_PER_YEAR = 3;
export const CLICK_ADS_MIN_AWAY_MS = 10_000;

export function sessionIdleExpired(lastSeenMs: number, nowMs: number): boolean {
  return nowMs - lastSeenMs > SESSION_IDLE_MS;
}
export function sessionNeedsTouch(lastSeenMs: number, nowMs: number): boolean {
  return nowMs - lastSeenMs > SESSION_TOUCH_MS;
}
/** Changes used in the current yearly window (expired window = 0). */
export function nameChangesUsedInWindow(
  used: number,
  windowStartMs: number | null,
  nowMs: number,
): number {
  if (windowStartMs === null || nowMs - windowStartMs >= NAME_CHANGE_WINDOW_MS)
    return 0;
  return Math.max(0, used);
}
export function nameChangesLeftInWindow(
  used: number,
  windowStartMs: number | null,
  nowMs: number,
): number {
  return Math.max(
    0,
    MAX_NAME_CHANGES_PER_YEAR -
      nameChangesUsedInWindow(used, windowStartMs, nowMs),
  );
}
/** Live Chat: message only, no links (owner order 2026-12-18). */
export function containsChatLink(body: string): boolean {
  // N7: "example . com", "example[.]com", "example dot com",
  // "hxxps://", "www . example . com" — pehle aam tor-phor ko
  // seedha karo, phir wahi jaanch chalao.
  const text = body.toLowerCase()
    .replace(/hxxps?/g, "https")
    .replace(/\[\s*\.\s*\]|\(\s*\.\s*\)|\{\s*\.\s*\}/g, ".")
    .replace(/\s*\(\s*dot\s*\)\s*/g, ".")
    .replace(/([\w-])\s+dot\s+([a-z]{2,24}\b)/g, "$1.$2")
    .replace(/([\w-])\s*\.\s*([a-z]{2,24}\b)/g, "$1.$2");
  if (/(https?:\/\/|www\.)/.test(text)) return true;
  // Bare domains: word.tld (common TLDs + any 2-24 letter TLD with a
  // path/query), e.g. example.com, t.me/abc, bit.ly/x. Plain
  // sentences with a period ("hello. ok") do not match: a domain
  // needs the dot glued between word characters.
  if (/(^|[\s(])[\w-]+\.[a-z]{2,24}\//.test(text)) return true;
  return /(^|[\s(])[\w-]+(\.[\w-]+)*\.(com|net|org|io|me|ly|gg|xyz|top|site|online|store|app|dev|co|pk|in|us|uk|ru|cn|info|biz|link|click|live|pro|club|fun|vip|cc|tv|gl|gd|sh|to|fm|am|is|at|be|de|fr|es|it|nl|se|no|fi|dk|pl|tr|ae|sa|qa|kw|bd|np|lk|my|sg|id|ph|vn|th|jp|kr|br|mx|ar|za|ng|ke|eg|ma|dz|tn|iq|ir|af|uz|kz|ua|by|ro|bg|hr|rs|sk|cz|hu|gr|pt|ie|nz|au|ca|ch|at|be|lu|mt|cy|ee|lv|lt|si|me|mk|al|ba|md|ge|am|az|kg|tj|tm|mn|kh|mm|la|bn|fj|pg|sb|vu|nc|pf|ws|to|ki|fm|mh|pw|nr|tv|ck|nu|tk|gl|fo|gg|je|im|gi|ad|mc|sm|li|va|eu|asia|mobi|name|tel|travel|jobs|museum|aero|coop|int|mil|gov|edu)(\/|\?|#|\s|$|[)\].,!?:;])/.test(
    text,
  );
}
/** Click Ads credit gate: server-stamped away start + full 10s. */
export function clickAdAwaySatisfied(
  awayStartedMs: number | null,
  nowMs: number,
): boolean {
  return (
    awayStartedMs !== null && nowMs - awayStartedMs >= CLICK_ADS_MIN_AWAY_MS
  );
}

/**
 * Proportional ancillary clawback (#20, owner order 2026-12-18):
 * a chargeback takes back the reversed credit itself in full, but
 * anything that credit additionally generated (contest prize,
 * check-in bonus, level reward) is clawed only in the same
 * proportion the reversed amount bore to the earnings base that
 * generated it. A $0.10 reversal against a $50 earning day claws
 * 0.2% of a $10 prize (2 cents), never the whole $10. No base
 * (the reversed credit did not generate the item) = no claw.
 */
export function proportionalClawCents(
  itemCents: number,
  reversedCents: number,
  baseCents: number,
): number {
  if (itemCents <= 0 || reversedCents <= 0 || baseCents <= 0) return 0;
  const share = Math.min(reversedCents, baseCents) / baseCents;
  return Math.min(itemCents, Math.round(itemCents * share));
}

/**
 * Cumulative clawback cap (#12): across MANY chargebacks, the total
 * taken from one reward/bonus/prize can never exceed that item
 * itself. Each new claw is capped at what is still left of it.
 */
export function cappedClawCents(
  itemCents: number,
  priorClawedCents: number,
  proposedCents: number,
): number {
  return Math.max(
    0,
    Math.min(proposedCents, itemCents - Math.max(0, priorClawedCents)),
  );
}

/**
 * Level-reward shortfall (#12): the clawed part of a title reward
 * the user has earned back by reaching the title again. Never more
 * than was actually clawed, never more than the reward still owes
 * (reward minus what the user currently holds of it).
 */
export function levelRewardShortfallCents(
  rewardCents: number,
  netHeldCents: number,
  totalClawedCents: number,
): number {
  if (rewardCents <= 0) return 0;
  return Math.max(
    0,
    Math.min(rewardCents - netHeldCents, Math.max(0, totalClawedCents)),
  );
}

/**
 * PubScale signature binding (#23, owner order 2026-12-18): credit
 * and chargeback signatures are DIFFERENT. PubScale signs
 * MD5("<secret>.<user_id>.<int(value)>.<token>"); the amount sign
 * is part of the signed string. A credit must carry the signature
 * over the POSITIVE integer Coin value; a chargeback must carry
 * the signature over the NEGATIVE integer value (the reversal
 * status bound into the signature through the sign). A leaked
 * credit link replayed at the chargeback endpoint therefore fails
 * signature verification and deducts nothing, and a chargeback
 * signature replayed at the credit endpoint credits nothing.
 */
export function pubscaleSignedValue(
  kind: "credit" | "chargeback",
  valueNumber: number,
): number {
  const abs = Math.abs(Math.trunc(valueNumber));
  return kind === "credit" ? abs : -abs;
}
export function pubscaleSignatureInput(
  secret: string,
  userId: string,
  kind: "credit" | "chargeback",
  valueNumber: number,
  token: string,
): string {
  return `${secret}.${userId}.${pubscaleSignedValue(kind, valueNumber)}.${token}`;
}

/**
 * GemiAd trust (#24, owner order 2026-12-18): IP alone never
 * trusts a postback, and a private/unknown source (direct visitor
 * behind a proxy, no forwarded IP) is NOT trusted either. Only
 * GemiAd's documented server IP may auto-credit/auto-reverse, and
 * only together with a valid secret signature (enforced in the
 * handler; no secret or bad signature = held for Admin review,
 * never a direct credit). Amount/status are not covered by
 * GemiAd's hash, so the handler additionally caps payout at
 * GemiAd's listed amount and accepts only exact documented
 * statuses.
 */
export const GEMIAD_SERVER_IP = "64.226.92.208";
export function gemiadSourceTrusted(ip: string | null | undefined): boolean {
  return typeof ip === "string" && ip.trim() === GEMIAD_SERVER_IP;
}

/** Private blob owner access (#29): valid non-idle session, not blocked, own photo only. */
export function privateBlobOwnerAllowed(args: {
  ownerId: number | null;
  sessionUserId: number;
  blocked: boolean;
  emailVerified: boolean;
  lastSeenMs: number;
  nowMs: number;
}): boolean {
  return (
    args.ownerId !== null &&
    args.ownerId === args.sessionUserId &&
    args.sessionUserId > 0 &&
    !args.blocked &&
    args.emailVerified &&
    !sessionIdleExpired(args.lastSeenMs, args.nowMs)
  );
}

/** Admin money-back reasons (#32): short choices, History shows label translated. */
export const MONEY_BACK_REASONS = [
  "illegal_activity",
  "multiple_accounts",
  "partner_refund",
  "wrong_credit",
  "duplicate_credit",
  "fake_activity",
  "policy_violation",
  "other_reason",
] as const;
export type MoneyBackReason = (typeof MONEY_BACK_REASONS)[number];
export const MONEY_BACK_REASON_LABELS: Record<MoneyBackReason, string> = {
  illegal_activity: "Illegal activity",
  multiple_accounts: "Multiple accounts",
  partner_refund: "Partner refund",
  wrong_credit: "Wrong credit",
  duplicate_credit: "Duplicate credit",
  fake_activity: "Fake activity",
  policy_violation: "Policy violation",
  other_reason: "Other reason",
};
export function moneyBackReasonFromNote(note: string): MoneyBackReason | null {
  const m = /reason:([a-z_]+)/.exec(note);
  return m && (MONEY_BACK_REASONS as readonly string[]).includes(m[1]!)
    ? (m[1] as MoneyBackReason)
    : null;
}

// #33/#34 shared cache + single-flight: concurrent callers share ONE
// in-flight load; fresh cached value serves without touching DB/provider.
export function createTtlSingleFlightCache() {
  const entries = new Map<string, { at: number; value: unknown; promise: Promise<unknown> | null }>();
  return {
    async get<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
      // Hard bound: per-user feed keys warna bina hadd barhtay thay.
      if (entries.size > 1000) {
        const now = Date.now();
        for (const [k, v] of entries) {
          if (!v.promise && now - v.at >= ttlMs) entries.delete(k);
          if (entries.size <= 1000) break;
        }
        while (entries.size > 1000) {
          const first = entries.keys().next().value as string;
          entries.delete(first);
        }
      }
      const hit = entries.get(key);
      if (hit && hit.value !== undefined && Date.now() - hit.at < ttlMs)
        return hit.value as T;
      if (hit?.promise) return hit.promise as Promise<T>;
      const promise = (async () => {
        const value = await loader();
        entries.set(key, { at: Date.now(), value, promise: null });
        return value;
      })();
      entries.set(key, { at: hit?.at ?? 0, value: hit?.value, promise });
      try { return await promise; }
      catch (e) { entries.delete(key); throw e; }
    },
    clear() { entries.clear(); },
  };
}
export function createSingleFlight() {
  const inflight = new Map<string, Promise<unknown>>();
  return async function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = inflight.get(key);
    if (existing) return existing as Promise<T>;
    const promise = fn();
    inflight.set(key, promise);
    try { return await promise; } finally { inflight.delete(key); }
  };
}

// #60 email free quota (100/day): priority + dedupe + queue decision.
export const EMAIL_DAILY_QUOTA_DEFAULT = 100;
export const EMAIL_QUOTA_RESERVE = 20;
export function emailPriority(kind: string): number {
  const k = (kind || "other").toLowerCase();
  if (k.startsWith("code") || k.startsWith("withdrawal") || k === "admin_alert" || k.includes("security")) return 0;
  if (k.includes("help") || k.includes("face") || k.includes("reply")) return 1;
  return 2;
}
export function emailQueueDecision(args: {
  kind: string; sentToday: number; quota?: number;
}): "send" | "queue" {
  const quota = args.quota ?? EMAIL_DAILY_QUOTA_DEFAULT;
  const k = (args.kind || "other").toLowerCase();
  // #109 sub-priority: code sab se aakhir tak, phir withdrawal/
  // security, phir admin alert, phir help/face, baaki sab pehle
  // rukta hai — taake khabar-emails code ki jagah na khayen.
  const reserve = k.startsWith("code")
    ? 0
    : k.startsWith("withdrawal") || k.includes("security")
      ? Math.max(1, Math.round(quota * 0.05))
      : k === "admin_alert"
        ? Math.max(2, Math.round(quota * 0.1))
        : emailPriority(k) === 1
          ? Math.max(3, Math.round(quota * 0.15))
          : EMAIL_QUOTA_RESERVE;
  return args.sentToday >= quota - reserve ? "queue" : "send";
}
export function emailQuotaWarning(sentToday: number, quota = EMAIL_DAILY_QUOTA_DEFAULT): "ok" | "near" | "full" {
  if (sentToday >= quota) return "full";
  if (sentToday >= quota - EMAIL_QUOTA_RESERVE) return "near";
  return "ok";
}

// #62 face hash bands: 13 bands, distance <=12 => kam az kam ek band exact.
export const FACE_HASH_BAND_SIZES=[2,2,2,1,1,1,1,1,1,1,1,1,1];
export function faceHashBands(phash:string|null|undefined):string[]{
  if(!phash||!/^[0-9a-f]{16}$/.test(phash)) return Array(13).fill("");
  const out:string[]=[]; let i=0;
  for(const s of FACE_HASH_BAND_SIZES){out.push(phash.slice(i,i+s));i+=s;}
  return out;
}
// #63 busy retry
export function isDbBusyError(e:unknown):boolean{
  const m=e instanceof Error?e.message:String(e);
  const c=(e as {code?:unknown})?.code;
  return /database is locked|database table is locked|SQLITE_BUSY/i.test(m)||c==="SQLITE_BUSY";
}
export async function withBusyRetry<T>(run:()=>Promise<T>,attempts=4,delayMs=120):Promise<T>{
  let last:unknown;
  for(let i=0;i<attempts;i++){
    try{return await run();}catch(e){last=e;if(!isDbBusyError(e)||i===attempts-1)throw e;
      await new Promise(r=>setTimeout(r,delayMs*(i+1)*(i+1)));}
  }
  throw last;
}
// #65 bulk approve eligibility
export const BULK_APPROVE_MAX_CENTS=1000;
export function bulkApproveEligible(w:{status:string;amountCents:number},u:{faceVerified:number;faceVerificationStatus:string;blocked?:number;emailVerified?:number}|null|undefined,faceVerificationEnabled=true):boolean{
  // N4: band (blocked) ya unverified banday ki withdrawal bulk
  // mein kabhi approve nahi hogi.
  // #10: face verification band ho to awaiting_verification wali
  // phansi withdrawal bhi aam pending ki tarah approve ho sakti hai.
  const statusOk=w.status==="pending"||(w.status==="awaiting_verification"&&!faceVerificationEnabled);
  return statusOk&&w.amountCents<=BULK_APPROVE_MAX_CENTS&&!!u&&u.blocked!==1&&u.emailVerified!==0&&(u.faceVerified===1||!faceVerificationEnabled||u.faceVerificationStatus!=="required");
}

// #72 ek company par nahi: email doosra rasta + partner band = section chhupay
export function emailProviderChoice(setting:string|undefined,fallbackConfigured:boolean):"resend"|"fallback"{
  return setting==="fallback"&&fallbackConfigured?"fallback":"resend";
}
export function partnerSectionVisible(provider:string,title:string,inactiveKeys:Set<string>):boolean{
  const norm=(s:string)=>s.toLowerCase().replace(/[^a-z0-9]/g,"");
  return !inactiveKeys.has(norm(provider))&&!inactiveKeys.has(norm(title));
}
export function backupReminderDue(lastDownloadMs:number,nowMs:number):boolean{
  return nowMs-lastDownloadMs>7*24*60*60*1000;
}

// #77 currency rate purana warning
export function keepAliveStale(lastVisitMs: number | null, nowMs: number): boolean {
  return !lastVisitMs || nowMs - lastVisitMs > 15 * 60 * 1000;
}
export function maintenanceBlocksAction(actionName: string): boolean {
  // N2: sirf parhna (read) aur Admin ka login/maintenance-off
  // chale. Paisa bantnay wala har kaam ruke — contest settle,
  // postback credit, withdrawal decide, balance adjust sab.
  // Pehle "admin"/"settle" se shuru honay wala sab chal jata tha,
  // is liye switch on honay par bhi paisa bant jata tha.
  if (/^(get|detect|checkEmailAccount|checkRouteWord)/.test(actionName)) return false;
  if (/^admin(List|Get|Search)/.test(actionName)) return false;
  if (["adminLogin","adminLogout","adminGetMe","adminSetMaintenance","adminStepUpVerify"].includes(actionName)) return false;
  // Fix 25 (2026-12-19): partner callbacks maintenance mein band
  // nahi hote — paisa held record ho jata hai, gum nahi hota.
  if (["theoremReachCallback","pubscaleCallback","pubscaleChargeback","gemiadCallback","partnerCallback"].includes(actionName)) return false;
  return true;
}
export function fxRateStale(fetchedAtMs:number,nowMs:number):boolean{
  return !fetchedAtMs||nowMs-fetchedAtMs>24*60*60*1000;
}

// Nayi10: chat mein phone number / @handle bhi band (sirf link
// nahi). 9+ digits ki musalsal sequence phone hai; amount/date/
// level (10000) false-positive nahi. Sirf lafz telegram/whatsapp
// band nahi — TapOne ke apne channel ki baat chalegi.
export function containsChatContact(rawBody: string): boolean {
  // Fix1031b #16: Arabic-Indic (٠-٩) aur Extended Arabic-Indic
  // (۰-۹) hindse pehle ASCII mein badlo, warna un mein likha
  // phone number digit filter se nikal jata tha.
  const body = rawBody.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (c) =>
    String(c.charCodeAt(0) - (c.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)));
  if (containsChatLink(body)) return true;
  if (/(^|[\s(])@[a-z0-9_]{3,}/i.test(body)) return true;
  for (const run of body.match(/\+?[\d][\d\s().-]{7,}\d/g) ?? []) {
    if (run.replace(/\D/g, "").length >= 9) return true;
  }
  // Haroof ke darmiyan phailay digits: "0 3 0 0 1 2 3 4 5 6 7"
  const spaced = body.match(/(?:\b\d\b[\s.-]*){9,}/g) ?? [];
  if (spaced.length > 0) return true;
  return false;
}

// 46: ek withdrawal request zyada se zyada $100.
export const MAX_WITHDRAW_CENTS = 10_000;

// Nayi4: slow partner feed wali read actions write queue se bahar.
export function isReadLaneAction(actionName: string): boolean {
  if (["listContent", "listSurveyFeed", "listGameFeed"].includes(actionName)) return true;
  return /^(get|adminList|adminGet|detect|search|check|resolve)/.test(actionName);
}

// Nayi11: nakli admin naam — leet/homoglyph normalize.
export function normalizeNameForReserved(name: string): string {
  const homoglyph: Record<string, string> = {
    "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x",
    "і": "i", "ї": "i", "ј": "j", "ѕ": "s", "һ": "h", "ԁ": "d",
    "α": "a", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "ο": "o", "ρ": "p",
    "τ": "t", "υ": "u", "χ": "x", "ı": "i", "ß": "ss",
  };
  let out = name.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  out = [...out].map((c) => homoglyph[c] ?? c).join("");
  out = out.replace(/0/g, "o").replace(/1/g, "i").replace(/3/g, "e")
    .replace(/4/g, "a").replace(/5/g, "s").replace(/7/g, "t").replace(/@/g, "a");
  return out;
}
