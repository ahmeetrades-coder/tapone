// Admin helper roles (retest #24, owner order 2026-12-18:
// "24 bhi isi batch mein solve karo, sab Admin se").
//
// The owner keeps the full Admin. A helper signs in at the SAME
// Admin link with his own ID + password and may only use the
// sections the owner ticked for him in Admin -> Team. Enforcement
// is server-side on every request: requireAdminPermission in
// actions.ts resolves the actor from the session + the helper row
// (fresh from the DB, so unticking a permission bites on the very
// next request) and consults ADMIN_ACTION_PERMISSIONS below.
//
// Every Admin action is classified here exactly once:
//   - a permission name  -> a helper with that tick may run it
//   - null               -> owner-only, helpers are always refused
//   - "any"              -> any signed-in Admin actor (owner/helper)
// An action missing from the map is owner-only by default, so a
// future Admin feature can never leak to helpers by accident.
// The classification test in tests/ fails if a new admin* action
// is added without an entry here.

export const ADMIN_PERMISSIONS = [
  "inbox",
  "live_chat",
  "users_view",
  "users_manage",
  "withdrawals_view",
  "withdrawals_approve",
  "announcements",
  "notifications",
  "catalogue",
  "overview",
  "contests",
  "postbacks",
  "click_ads",
  "face_verify",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export function isAdminPermission(v: unknown): v is AdminPermission {
  return (
    typeof v === "string" &&
    (ADMIN_PERMISSIONS as readonly string[]).includes(v)
  );
}

// Split ticks (owner order 2026-12-18): every section has its own
// tick. Rows saved before the split hold bundled keys
// (inbox = Inbox+Live Chat, content, reports); those expand to the
// equivalent individual keys so nobody loses access silently. Rows
// saved after the split carry a "__v2" marker so a literal new
// "inbox" tick is never mistaken for the old bundled one.
const PERMISSIONS_V2_MARKER = "__v2";
const LEGACY_PERMISSION_EXPANSION: Record<string, AdminPermission[]> = {
  inbox: ["inbox", "live_chat"],
  content: ["announcements", "notifications", "catalogue"],
  reports: ["overview", "contests", "postbacks", "click_ads"],
};

/** Stored permissions JSON -> clean list (unknown entries dropped). */
export function parseAdminPermissions(json: string | null | undefined): AdminPermission[] {
  try {
    const v = JSON.parse(json ?? "[]") as unknown;
    if (!Array.isArray(v)) return [];
    const isV2 = v.includes(PERMISSIONS_V2_MARKER);
    const out = new Set<AdminPermission>();
    for (const entry of v) {
      if (typeof entry !== "string") continue;
      if (!isV2 && LEGACY_PERMISSION_EXPANSION[entry]) {
        for (const p of LEGACY_PERMISSION_EXPANSION[entry]) out.add(p);
      } else if (isAdminPermission(entry)) {
        out.add(entry);
      }
    }
    return ADMIN_PERMISSIONS.filter((p) => out.has(p));
  } catch {
    return [];
  }
}

/** Individual ticks -> stored JSON (v2 marker + deduped keys). */
export function serializeAdminPermissions(
  permissions: readonly AdminPermission[],
): string {
  return JSON.stringify([
    PERMISSIONS_V2_MARKER,
    ...ADMIN_PERMISSIONS.filter((p) => permissions.includes(p)),
  ]);
}

/**
 * True when a helper holding `granted` may use `needed`.
 * Manage/approve ticks include their view tick, so the owner never
 * has to tick both boxes for one job.
 */
export function helperHasPermission(
  granted: readonly AdminPermission[],
  needed: AdminPermission,
): boolean {
  if (granted.includes(needed)) return true;
  if (needed === "users_view") return granted.includes("users_manage");
  if (needed === "withdrawals_view")
    return granted.includes("withdrawals_approve");
  return false;
}

export type AdminActionAccess = AdminPermission | "any" | null;

// Classification of EVERY admin* action. Owner-only (null) covers
// Team management, Settings, Admin password / 2FA / security
// question, route + health words, secrets/API keys, backup/restore
// and CSV (server.ts endpoints, also owner-only), balance/money
// adjustments, redeem codes, proof-reward decisions (money),
// withdraw methods, partner callbacks (secrets), country bans,
// promoter panels, Click Ads codes/reconcile, manual postback
// credit/reverse, user login reset and country change (account
// takeover / payout-country fraud), chat-manager appointment.
export const ADMIN_ACTION_PERMISSIONS: Record<string, AdminActionAccess> = {
  // Sign-in itself + actor info / sign-out: any Admin actor.
  adminLogin: "any",
  adminGetMe: "any",
  adminLogout: "any",

  // Owner credentials / second factors: owner-only.
  adminSetSecurityQuestion: null,
  adminRemoveSecurityQuestion: null,
  adminBeginTotpSetup: null,
  adminConfirmTotpSetup: null,
  adminDisableTotp: null,
  adminRegenerateTotpRecovery: null,
  adminStepUpVerify: null,

  // Team management: owner-only.
  adminListTeam: null,
  adminSetHelperTotp: null,
  adminCreateHelper: null,
  adminUpdateHelper: null,
  adminResetHelperPassword: null,
  adminDeleteHelper: null,

  // Overview / contests / postbacks / Click Ads (view only, own ticks).
  adminGetOverview: "overview",
  adminGetDailyContest: "contests",
  adminGetAffiliateContest: "contests",
  adminListClickAds: "click_ads",
  adminSetEmailProvider: null,
  adminSetMaintenance: null,
  adminPartnerLedger: null,
  adminAddPartnerReceipt: null,
  adminUpdatePartnerReceipt: null,
  adminDeletePartnerReceipt: null,
  adminListPostbacks: "postbacks",
  adminMarkPostbacksReviewed: null, // #21 view tick cannot clear held badge

  // Click Ads network codes + money reconcile: owner-only.
  adminUpdateClickAdsCodes: null,
  adminSaveClickAdsReconcile: null,

  // Catalogue / announcements / notifications (own ticks; secrets redacted/preserved server-side).
  adminListManyWaysGames: "catalogue",
  adminListInventory: "catalogue",
  adminListContent: "catalogue",
  // Fix19 #7: catalogue tick is view-only — a helper must never
  // hide/change a live game/offerwall/survey; edits, ON/OFF and
  // delete are owner-only.
  adminUpsertContent: null,
  adminSetContentActive: null,
  adminDeleteContent: null, // #21 delete owner-only
  adminListAnnouncements: "announcements",
  adminCreateAnnouncement: "announcements",
  // Fix19 #7: edit/delete were already owner-only in the handlers;
  // the map now says the same (helper create is capped in-handler).
  adminUpdateAnnouncement: null,
  adminDeleteAnnouncement: null,
  adminListNotifications: "notifications",
  adminMarkNotificationsRead: "notifications",

  // Users.
  adminListUsers: "users_view",
  adminGetUserStats: "users_view",
  adminSetUserBlocked: "users_manage",
  adminBackfillVpnFlags: null,
  adminClearVpnFlag: null,
  adminSetUserCountry: null,
  adminResetUserLogin: null,
  adminAdjustBalance: null,
  adminAdjustCheckin: null,
  adminAdjustDailyContest: null,
  adminAdjustAffiliateInvites: null,
  adminAdjustLifetimeEarned: null,
  adminGetUserAdjustState: null,
  adminListAdjustments: null,

  // Withdrawals.
  adminListWithdrawals: "withdrawals_view",
  adminBulkApproveWithdrawals: null,
  adminDecideWithdrawal: "withdrawals_approve",

  // Withdraw methods: owner-only.
  adminListWithdrawMethods: null,
  adminSetBuiltinWithdrawMethods: null,
  adminAddWithdrawMethod: null,
  adminUpdateWithdrawMethod: null,
  adminRemoveWithdrawMethod: null,

  // Inbox and Live Chat (own ticks).
  adminListSupportMessages: "inbox",
  adminMarkSupportRead: "inbox",
  adminListThreads: "inbox",
  adminGetThread: "inbox",
  adminReply: "inbox",
  adminEmailDeliveries: null, // Audit #9: handler owner-only hai, table bhi waisa hi
  adminResendEmail: null, // Audit #9: handler owner-only hai, table bhi waisa hi
  adminMessageUser: null, // #21 proactive TapOne message owner-only
  adminApproveHelpMessage: "inbox",
  adminGetLiveChat: "live_chat",
  adminMarkLiveChatRead: "live_chat",
  adminSendChatMessage: "live_chat",
  adminBlockChatUser: "live_chat",
  adminUnblockChatUser: "live_chat",
  adminDeleteChatMessage: "live_chat",
  adminSetChatManager: null,

  // Postback money moves: owner-only.
  adminGetManualCreditUser: null,
  adminManualCreditPostback: null,
  adminReversePostback: null,

  // Partner callbacks carry secrets: owner-only.
  adminTestPartnerCallback: null,
  adminListPartnerCallbacks: null,
  adminUpsertPartnerCallback: null,
  adminSetPartnerCallbackActive: null,
  adminRemovePartnerCallback: null,

  // Country bans: owner-only.
  adminListBannedCountries: null,
  adminBanCountry: null,
  adminUnbanCountry: null,

  // Settings (money, secrets, Admin login): owner-only.
  adminUpdateSettings: null,

  // Redeem codes are money: owner-only.
  adminListRedeemCodes: null,
  adminCreateRedeemCode: null,
  adminSetRedeemCodeActive: null,
  adminDeleteRedeemCode: null,

  // Proof rewards pay money: owner-only.
  adminListProofRewards: null,
  adminDecideProofReward: null,

  // Face verification: its own sensitive tick.
  adminListFaceVerifications: "face_verify",
  adminDecideFaceVerification: "face_verify",
  adminDeleteFaceVerification: null, // #21 photo delete owner-only

  // Secret link words: owner-only.
  adminGetRouteWords: null,
  adminUpdateRouteWords: null,
  adminGetHealthWord: null,
  adminUpdateHealthWord: null,

  // Promoter panels: owner-only.
  adminSearchPromoterUsers: null,
  adminListPromoterPanels: null,
  adminCreatePromoterPanel: null,
  adminChangePromoterPanelPassword: null,
  adminSetPromoterPanelSuspended: null,
  adminDeletePromoterPanel: null,

  // #44 delete requests: owner-only control.
  adminListDeleteRequests: null,
  adminDecideDeleteRequest: null,
};

/**
 * May a helper with `granted` run `action`? Unmapped = owner-only.
 * The owner never goes through this check.
 */
export function helperMayRunAction(
  granted: readonly AdminPermission[],
  action: string,
): boolean {
  const access = ADMIN_ACTION_PERMISSIONS[action];
  if (access === "any") return true;
  if (!access) return false;
  return helperHasPermission(granted, access);
}

/**
 * Fix19 #9: backup/CSV download step-up decision (pure, unit-tested).
 * The code is entered ONCE and then covers the whole Admin sign-in
 * session (the session itself is capped at 24h by the caller) — no
 * 10-minute re-asking on download routes. 2FA off (no stored secret)
 * keeps the old behaviour. Anything unreadable/garbage/future-dated
 * is refused: the caller also returns false on any read error, so
 * the download check can never fail open.
 */
export function adminDownloadStepUpOk(
  secretValue: string | null | undefined,
  stepUpValue: string | null | undefined,
  nowMs: number,
): boolean {
  if (!secretValue) return true; // Admin TOTP is off
  const at = Number.parseInt(stepUpValue ?? "0", 10);
  return Number.isFinite(at) && at > 0 && at <= nowMs + 60_000;
}
