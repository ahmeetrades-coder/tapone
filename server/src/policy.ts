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
  const text = body.toLowerCase();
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
