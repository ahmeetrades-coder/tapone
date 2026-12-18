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
  "users_view",
  "users_manage",
  "withdrawals_view",
  "withdrawals_approve",
  "content",
  "reports",
  "face_verify",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

/** Plain labels for the Admin -> Team tick boxes. */
export const ADMIN_PERMISSION_LABELS: Record<AdminPermission, string> = {
  inbox: "Inbox + Live Chat (read, reply, moderate)",
  users_view: "Users — view only",
  users_manage: "Users — block / unblock (no balance change)",
  withdrawals_view: "Withdrawals — view only",
  withdrawals_approve: "Withdrawals — approve / reject",
  content: "Announcements, notifications + offerwalls/games catalogue (no secrets)",
  reports: "Overview, contests, postbacks + Click Ads reports (view only)",
  face_verify: "Face verification (photos + approve / reject)",
};

export function isAdminPermission(v: unknown): v is AdminPermission {
  return (
    typeof v === "string" &&
    (ADMIN_PERMISSIONS as readonly string[]).includes(v)
  );
}

/** Stored permissions JSON -> clean list (unknown entries dropped). */
export function parseAdminPermissions(json: string | null | undefined): AdminPermission[] {
  try {
    const v = JSON.parse(json ?? "[]") as unknown;
    if (!Array.isArray(v)) return [];
    return [...new Set(v.filter(isAdminPermission))];
  } catch {
    return [];
  }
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
  adminCreateHelper: null,
  adminUpdateHelper: null,
  adminResetHelperPassword: null,
  adminDeleteHelper: null,

  // Reports (view only).
  adminGetOverview: "reports",
  adminGetDailyContest: "reports",
  adminGetAffiliateContest: "reports",
  adminListClickAds: "reports",
  adminListPostbacks: "reports",
  adminMarkPostbacksReviewed: "reports",

  // Click Ads network codes + money reconcile: owner-only.
  adminUpdateClickAdsCodes: null,
  adminSaveClickAdsReconcile: null,

  // Catalogue content (secrets redacted/preserved server-side).
  adminListManyWaysGames: "content",
  adminListInventory: "content",
  adminListContent: "content",
  adminUpsertContent: "content",
  adminSetContentActive: "content",
  adminDeleteContent: "content",
  adminListAnnouncements: "content",
  adminCreateAnnouncement: "content",
  adminUpdateAnnouncement: "content",
  adminDeleteAnnouncement: "content",
  adminListNotifications: "content",
  adminMarkNotificationsRead: "content",

  // Users.
  adminListUsers: "users_view",
  adminGetUserStats: "users_view",
  adminSetUserBlocked: "users_manage",
  adminBackfillVpnFlags: null,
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
  adminDecideWithdrawal: "withdrawals_approve",

  // Withdraw methods: owner-only.
  adminListWithdrawMethods: null,
  adminSetBuiltinWithdrawMethods: null,
  adminAddWithdrawMethod: null,
  adminUpdateWithdrawMethod: null,
  adminRemoveWithdrawMethod: null,

  // Inbox + Live Chat.
  adminListSupportMessages: "inbox",
  adminMarkSupportRead: "inbox",
  adminListThreads: "inbox",
  adminGetThread: "inbox",
  adminReply: "inbox",
  adminMessageUser: "inbox",
  adminApproveHelpMessage: "inbox",
  adminGetLiveChat: "inbox",
  adminMarkLiveChatRead: "inbox",
  adminSendChatMessage: "inbox",
  adminBlockChatUser: "inbox",
  adminUnblockChatUser: "inbox",
  adminDeleteChatMessage: "inbox",
  adminSetChatManager: null,

  // Postback money moves: owner-only.
  adminGetManualCreditUser: null,
  adminManualCreditPostback: null,
  adminReversePostback: null,

  // Partner callbacks carry secrets: owner-only.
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
  adminDeleteFaceVerification: "face_verify",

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
