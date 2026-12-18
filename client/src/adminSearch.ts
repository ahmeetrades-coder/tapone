// Admin search index (owner order 2026-12-04): the owner panel has
// 23 tabs and the owner had to open each one to find things. This
// static client-side index lists every tab plus the important items
// inside tabs — typing in the search bar filters it, and clicking a
// result jumps straight to that tab (and scrolls to the field or
// section when one is given). Client-side only: no server change.
//
// Pure functions only — no React, no DOM — so the matcher can be
// unit-tested directly.

export interface AdminSearchEntry {
  /** What the result shows. */
  label: string;
  /** Extra words the query can match on (synonyms, related terms). */
  keywords: string;
  /** Admin tab id to switch to (see ADMIN_TABS in Admin.tsx). */
  tab: string;
  /** Element id to scroll to + briefly highlight after switching.
   * Omitted = just open the tab. */
  anchor?: string;
}

// One entry per Admin tab, then the important items inside tabs.
// Keywords carry the tab/section context so e.g. "money" also finds
// the Money fields.
export const ADMIN_SEARCH_ENTRIES: AdminSearchEntry[] = [
  // ---- tabs ----
  { label: "Overview", keywords: "home dashboard totals stats users earnings backup restore database zip", tab: "overview" },
  { label: "Users", keywords: "accounts list users block message adjust balance csv excel download export", tab: "users" },
  { label: "Promoter Panels", keywords: "promoter panel invite commission statistics create panel password suspend on off emergency", tab: "promoter-panels" },
  { label: "Click Ads", keywords: "click ads popunder smartlink adsterra per user clicks earnings", tab: "click-ads" },
  { label: "Withdrawals", keywords: "withdraw payout approve reject pending requests cashout csv excel download export", tab: "withdrawals" },
  { label: "Withdraw Methods", keywords: "withdraw payment easypaisa jazzcash paypal binance methods logo", tab: "methods" },
  { label: "Offerwalls / Surveys / Games", keywords: "offerwall survey game partner add wall feed content", tab: "content" },
  { label: "Surveys Inventory", keywords: "surveys per country theoremreach inventory counts", tab: "inventory-surveys" },
  { label: "Games Inventory", keywords: "games per country playtime inventory counts", tab: "inventory-games" },
  { label: "Inbox", keywords: "help support messages user mail", tab: "inbox" },
  { label: "Live Chat", keywords: "chat messages support", tab: "livechat" },
  { label: "Notifications", keywords: "alerts new users registration bell", tab: "notifications" },
  { label: "Announcements", keywords: "announce post news", tab: "announcements" },
  { label: "Countries", keywords: "ban country block country users from", tab: "countries" },
  { label: "Postbacks", keywords: "callback postback unknown user review manual credit reverse take money back", tab: "postbacks" },
  { label: "Partner Callbacks", keywords: "partner callback postback url secret", tab: "callbacks" },
  { label: "Settings", keywords: "settings money pools amounts", tab: "settings" },
  { label: "Site Controls", keywords: "dashboard sections show hide rename menu links layout", tab: "sitecontrols" },
  { label: "Redeem Codes", keywords: "redeem code coupon social links facebook trustpilot proof", tab: "redeem" },
  { label: "Proof Rewards", keywords: "proof rewards facebook follow trustpilot review approve", tab: "proof" },
  { label: "Face verification", keywords: "face verification scan withdraw approve photos", tab: "face" },
  { label: "Team", keywords: "team helper helpers staff roles permissions tick add helper password on off activity", tab: "team" },
  { label: "Audit Log", keywords: "audit log record history changes who changed admin activity", tab: "audit-log" },

  // ---- Overview ----
  { label: "Database backup", keywords: "overview backup download zip database photos safety copy save data", tab: "overview", anchor: "ov-backup" },
  { label: "Restore backup", keywords: "overview restore backup zip database upload recover safety copy", tab: "overview", anchor: "ov-backup" },
  { label: "Daily Contest", keywords: "overview daily contest standings pool", tab: "overview", anchor: "ov-daily-contest" },
  { label: "Affiliate Contest", keywords: "overview affiliate contest standings pool", tab: "overview", anchor: "ov-affiliate-contest" },

  // ---- Users ----
  { label: "Adjust balance", keywords: "users adjust balance add reduce zero", tab: "users" },
  { label: "Check-in & contests", keywords: "users check-in contests adjust daily affiliate lifetime", tab: "users" },
  { label: "Message a user", keywords: "users message send email bell", tab: "users" },
  { label: "Block a user", keywords: "users block unblock account", tab: "users" },
  { label: "Reset a user's login", keywords: "users reset login email password forgot lost google account recovery", tab: "users" },

  // ---- Withdraw Methods ----
  { label: "Add a withdraw method", keywords: "methods withdraw payment add logo image", tab: "methods", anchor: "wm-label" },

  // ---- Content ----
  { label: "Add an offerwall / survey / game", keywords: "content add offerwall survey game partner feed", tab: "content", anchor: "ct-title" },

  // ---- Countries ----
  { label: "Ban a country", keywords: "countries ban block country code", tab: "countries", anchor: "ban-code" },
  { label: "Countries your users come from", keywords: "countries list users from", tab: "countries", anchor: "countries-list" },

  // ---- Partner Callbacks ----
  { label: "Add a partner callback", keywords: "callbacks partner callback add postback url", tab: "callbacks", anchor: "pc-name" },

  // ---- Settings: Money ----
  { label: "Minimum withdrawal ($)", keywords: "settings money minimum withdraw payout threshold cashout", tab: "settings", anchor: "set-min" },
  { label: "Daily Contest total prize per day ($)", keywords: "settings money daily contest pool prize per day", tab: "settings", anchor: "set-contest" },
  { label: "Affiliate Contest total prize per week ($)", keywords: "settings money affiliate contest pool prize per week", tab: "settings", anchor: "set-affiliate-contest" },
  { label: "Contest unlock amount ($)", keywords: "settings money contest unlock gate amount lifetime earnings unlock daily affiliate threshold", tab: "settings", anchor: "set-contest-unlock" },
  { label: "Facebook follow reward ($)", keywords: "settings money facebook follow proof reward", tab: "settings", anchor: "set-fb-proof" },
  { label: "Trustpilot review reward ($)", keywords: "settings money trustpilot review proof reward", tab: "settings", anchor: "set-tp-proof" },
  { label: "Proof invite message", keywords: "settings money proof invite notification message", tab: "settings", anchor: "set-proof-msg" },
  { label: "Check-in daily goal ($)", keywords: "settings money checkin daily goal earnings", tab: "settings", anchor: "set-checkin-goal" },
  { label: "User share (%)", keywords: "settings money user share percent revenue split", tab: "settings", anchor: "set-share" },
  { label: "Click Ads gross per click ($)", keywords: "settings money click ads gross per click popunder smartlink adsterra", tab: "settings", anchor: "set-click-ads" },
  { label: "First withdrawal commission (%)", keywords: "settings money affiliate first withdrawal commission percent inviter", tab: "settings", anchor: "set-aep" },
  { label: "Lifetime withdrawal commission (%)", keywords: "settings money affiliate lifetime repeat withdrawal commission percent", tab: "settings", anchor: "set-asp" },

  // ---- Settings: other sections ----
  { label: "Google sign-in client ID", keywords: "settings google sign-in client id oauth", tab: "settings", anchor: "set-gcid" },
  { label: "Welcome bonus amount ($)", keywords: "settings welcome bonus new user popup amount", tab: "settings", anchor: "set-welcome-bonus" },
  { label: "Welcome bonus on/off", keywords: "settings welcome bonus toggle on off popup", tab: "settings", anchor: "set-welcome-bonus-enabled" },
  { label: "New signups on/off", keywords: "settings new signups emergency switch stop signup on off", tab: "settings", anchor: "set-signups-enabled" },
  { label: "Sign ups in the last 24 hours", keywords: "settings signup count 24 hours signups line", tab: "settings", anchor: "set-signup-count-24h" },
  { label: "Sign-in page games", keywords: "settings sign-in page games carousel picker", tab: "settings", anchor: "set-many-ways" },
  { label: "Earnings per level ($)", keywords: "settings levels earnings per level", tab: "settings", anchor: "set-per-level" },
  { label: "Levels & Title Rewards", keywords: "settings levels titles rewards", tab: "settings", anchor: "set-levels" },
  { label: "TheoremReach secret", keywords: "settings theoremreach secret api key", tab: "settings", anchor: "set-tr-secret" },
  { label: "PubScale secret", keywords: "settings pubscale secret key s2s", tab: "settings", anchor: "set-ps-secret" },
  { label: "GemiAd secret key", keywords: "settings gemiad secret key games api", tab: "settings", anchor: "set-gm-secret" },
  { label: "Admin login username & password", keywords: "settings admin login username password change", tab: "settings", anchor: "set-admuser" },
  { label: "Route words (Admin + panel links)", keywords: "settings route words admin link panel link secret word change", tab: "settings", anchor: "set-route-words" },
  { label: "Health link word", keywords: "settings health link word check website running down status change end word", tab: "settings", anchor: "set-health-link" },
  { label: "Create a promoter panel", keywords: "promoter panel create search user panel id password", tab: "promoter-panels", anchor: "promoter-create" },

  // ---- Site Controls ----
  { label: "Dashboard sections", keywords: "site controls dashboard sections show hide rename", tab: "sitecontrols", anchor: "sc-sections" },
  { label: "Dashboard home blocks", keywords: "site controls dashboard home blocks", tab: "sitecontrols", anchor: "sc-blocks" },
  { label: "Custom menu links", keywords: "site controls custom menu links", tab: "sitecontrols", anchor: "sc-links" },

  // ---- Team ----
  { label: "Add a helper", keywords: "team add helper username password permissions sections tick", tab: "team", anchor: "team-create" },

  // ---- Redeem Codes ----
  { label: "Create a code", keywords: "redeem create code", tab: "redeem", anchor: "redeem-create" },
  { label: "All codes", keywords: "redeem codes list", tab: "redeem", anchor: "redeem-codes" },
  { label: "Redemptions", keywords: "redeem redemptions used", tab: "redeem", anchor: "redeem-redemptions" },
];

/**
 * Case-insensitive substring match on label + keywords. Every word
 * in the query must match somewhere. Rank: the whole query in the
 * label first, then every word in the label, then keyword-only
 * matches — so typing "withdraw" shows the Withdrawals tab before
 * the fields that merely mention withdrawing. Empty query → no
 * results (the dropdown stays closed).
 */
export function searchAdmin(query: string, limit = 8): AdminSearchEntry[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  const words = q.split(/\s+/).filter(Boolean);
  const scored: { entry: AdminSearchEntry; rank: number }[] = [];
  for (const entry of ADMIN_SEARCH_ENTRIES) {
    const label = entry.label.toLowerCase();
    const hay = `${label} ${entry.keywords.toLowerCase()}`;
    if (!words.every((w) => hay.includes(w))) continue;
    const rank = label.includes(q)
      ? 0
      : words.every((w) => label.includes(w))
        ? 1
        : 2;
    scored.push({ entry, rank });
  }
  scored.sort((a, b) => a.rank - b.rank);
  return scored.slice(0, limit).map((s) => s.entry);
}
