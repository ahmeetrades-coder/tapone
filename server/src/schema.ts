// TapOne data model. All money is integer cents; the UI shows dollars only.
//
// users        — one row per account (Google or email +
//                password sign-up); country/IP locked at sign-in
//                (VPN connections are allowed since 2026-11-27 —
//                owner order: a VPN sign-up must create the account;
//                the offerwalls reject such users' offers themselves).
// sessions     — opaque session tokens issued at sign-in
// contentItems — offerwalls / surveys / games the admin manages; every
//                client reads these rows, so admin edits reach everyone
// transactions — the earnings ledger (offer credits, affiliate commissions)
// withdrawals  — user requests the admin approves or rejects
// messages     — help requests and admin mailbox replies (one thread table)
// chatMessages — the public Live Chat inside Help (one shared room)
// chatBlocks   — Live Chat send blocks (permanent or timed); a blocked
//                user can still read the chat, just not send
// postbacks    — offerwall conversion log; txn_id unique = idempotent credit
// settings     — key/value site settings (Google client id, admin login,
//                contest pools, minimum withdrawal)
// redeemCodes  — owner-created redeem codes for the Redeem Code section:
//                code text (unique), dollar amount, max uses, used count,
//                active flag. A code stops working when its max uses are
//                reached or the owner deactivates it.
// redeemRedemptions — one row per successful code redemption: who, which
//                code, how much, when. UNIQUE (code_id, user_id) = one
//                user can redeem the same code only once, ever. The code
//                text is stored on the row too, so the history survives
//                even if the owner later deletes the code itself.
// proofSubmissions — one-time proof rewards (owner order 2026-11-28):
//                a user proves they followed TapOne on Facebook
//                (kind facebook_follow: Facebook username + screenshot)
//                or reviewed TapOne on Trustpilot (kind
//                trustpilot_review: screenshot only, no username).
//                status pending until the owner Approves or Rejects it
//                in Admin → Proof Rewards. Approve credits the reward
//                (amount read fresh from Admin → Settings at approve
//                time) in full; Reject credits nothing and the user may
//                send a new proof. One approved row per (user, kind),
//                ever — an approved task disappears from the user's
//                Redeem Code section and never comes back.
// bannedCountries — countries the owner has banned; no new account may be
//                created from a banned country (checked server-side at sign-up)
// withdrawMethods — EXTRA withdraw payment methods the owner adds per
//                country from the admin panel; they appear on the
//                Withdraw page of every user whose locked country
//                matches, alongside the built-in per-country methods
// adminNotifications — owner alerts, e.g. every new registration with the
//                user's name, email, country, flag and IP
// partnerCallbacks — owner-configured reward callbacks for partners that
//                do NOT match the built-in generic postback or the
//                TheoremReach callback: for each partner the owner sets
//                which query parameter carries the user ID, the
//                transaction ID and the payout, and how the call is
//                authenticated (no secret / a shared secret parameter /
//                HMAC-SHA1 / HMAC-SHA256). Adding a partner is then pure
//                admin data — no code change or redeploy.

import { desc, sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userCode: text("user_code").notNull().unique(),
  name: text("name").notNull(),
  // Username changes in the current yearly window (owner order
  // 2026-12-18: 3 changes per year, then the window resets).
  nameChanges: integer("name_changes").notNull().default(0),
  nameChangeWindowStart: integer("name_change_window_start", { mode: "timestamp_ms" }),
  email: text("email").notNull().unique(),
  // Email + password accounts only: scrypt hash of the password
  // ("scrypt$v1$<salt hex>$<hash hex>"), null for Google accounts,
  // which never have a password. Never a plain password.
  passwordHash: text("password_hash"),
  // Email + password accounts only: 0 until the owner of the address
  // proves it with the 6-digit code sent to that email. Google
  // accounts are 1 — the provider already verified the
  // address. Default 1 so the existing Google rows stay verified.
  emailVerified: integer("email_verified").notNull().default(1),
  pictureUrl: text("picture_url"),
  // "google" | "email" — how the account was created.
  // Shown in Admin → Users. A later sign-in with another method for
  // the same verified email signs into the SAME account and does not
  // change this label.
  loginMethod: text("login_method").notNull().default("google"),
  // Retest #32: Google's stable subject id (sub). Email can change
  // on the Google account; sub never does, so sign-in matches this
  // first and the same TapOne account is found after an email
  // change. Unique when present; null for email-only accounts and
  // legacy Google rows until their next Google sign-in binds it.
  googleSub: text("google_sub"),
  ip: text("ip"),
  countryCode: text("country_code"),
  countryName: text("country_name"),
  flagEmoji: text("flag_emoji"),
  isp: text("isp"),
  // VPN flag (owner order 2026-12-11): 1 if the sign-up connection
  // looked like a VPN (lookupGeo keyword check on the ISP/org name).
  // Display-only in Admin → Users — VPN sign-ups are allowed and the
  // account works normally. Set at sign-up; old rows are backfilled
  // by adminBackfillVpnFlags.
  vpnSuspected: integer("vpn_suspected").notNull().default(0),
  // Detection version that produced a KNOWN verdict (3 = org/ASN
  // keywords + proxycheck strong check, 2026-12-18). Below the
  // current version = pending: the strong check never ran (free
  // quota exhausted / provider down) or an older detection ran.
  // Pending is shown as pending in Admin, never as "No VPN", and
  // the recheck button picks these users up until remaining is 0.
  vpnChecked: integer("vpn_checked").notNull().default(0),
  balanceCents: integer("balance_cents").notNull().default(0),
  totalEarnedCents: integer("total_earned_cents").notNull().default(0),
  // Click Ads (owner order 2026-12-12): whole cents already paid
  // out to this user from Click Ads. The per-click user share is
  // SUB-CENT ($0.001 at the default gross), so clicks accumulate
  // in thousandths of a cent (millicents) on click_ad_clicks and
  // only whole cents ever move into the balance — this column is
  // the high-water mark so the same millicents are never paid
  // twice.
  clickAdsPaidCents: integer("click_ads_paid_cents").notNull().default(0),
  // Nayi2: sub-cent partner kamai ka accumulator high-water mark
  // (whole cents jo balance mein ja chuke), microcents postbacks par.
  subcentPaidCents: integer("subcent_paid_cents").notNull().default(0),
  // Contest unlock gate (owner order 2026-12-04): 1 once the user has
  // unlocked the Daily + Affiliate contests by reaching the Admin-set
  // lifetime amount (default $1.00). Stays 1 forever — raising the
  // gate later never re-locks a user who already unlocked. Set by
  // checkLevelUps at crossing time, lazily by getDailyContest /
  // getAffiliateContest, and once by migration 0043 for users whose
  // lifetime already reached $1.00. Never cleared, not even by a
  // chargeback. The welcome bonus does NOT set it — it only raises
  // the balance, never lifetime earnings.
  contestUnlocked: integer("contest_unlocked").notNull().default(0),
  // Current level: every $1 of lifetime earnings = 1 level.
  // One-time per-title Level Rewards are paid by checkLevelUps
  // in actions.ts.
  level: integer("level").notNull().default(0),
  // Highest 10-level milestone whose Title Bonus has been settled.
  // Legacy: the per-10-levels Title Bonus was replaced by the one-time
  // per-title Level Rewards (owner scheme 2026-11-21); the column is
  // kept so old rows keep parsing, but nothing pays from it any more.
  titleBonusPaidLevel: integer("title_bonus_paid_level").notNull().default(0),
  // JSON array of title names whose one-time Level Reward this user
  // has already been paid (e.g. ["Bronze","Silver"]). A title is paid
  // at most once per user, ever — checkLevelUps in actions.ts is the
  // only writer.
  titleRewardsPaidJson: text("title_rewards_paid_json").notNull().default("[]"),
  // Welcome bonus popup (owner order 2026-12-02): 1 while a NEW
  // user's one-time bonus is still waiting to be claimed — set at
  // account creation by both signup paths (Google + email). Old rows
  // default to 0, so old users never see the popup. claimWelcomeBonus
  // flips pending to 0 and claimed to 1 in the same atomic UPDATE, so
  // the bonus can never be credited twice.
  welcomeBonusPending: integer("welcome_bonus_pending").notNull().default(0),
  welcomeBonusClaimed: integer("welcome_bonus_claimed").notNull().default(0),
  // Dark/light choice, saved per user so it persists across devices.
  theme: text("theme").notNull().default("light"),
  // App language, saved per user so it persists across devices and
  // sessions. Default "en" — every account opens in English until
  // the user picks their country's main language from Profile
  // (owner order 2026-11-30). Only values in SUPPORTED_LANGUAGES
  // (server/src/languages.ts) are ever honoured; anything else
  // reads back as "en".
  language: text("language").notNull().default("en"),
  // Display currency, saved per user so it persists across devices
  // and sessions. Default "USD" — every account opens in USD until
  // the user picks their account country's currency from Profile →
  // Currency (owner order 2026-12-02). Only "USD" or the locked
  // signup-country currency (server/src/currencies.ts) is ever
  // honoured; anything else reads back as "USD". Amounts are always
  // STORED in USD cents — this only changes how they are DISPLAYED.
  currency: text("currency").notNull().default("USD"),
  referralCode: text("referral_code").notNull().unique(),
  // Offer Token shown on the user's own Profile. Every user gets their
  // OWN unique token (generated at sign-up, unique in the DB) — no two
  // users share one. Nullable only so pre-existing rows could be
  // backfilled by migration 0010; new rows always set it.
  offerToken: text("offer_token").unique(),
  referredById: integer("referred_by_id"),
  blocked: integer("blocked").notNull().default(0),
  // Face verification at withdrawal (owner order 2026-12-02): 1 once
  // the owner approves a face scan — then the user is verified forever
  // and never asked again. faceVerificationStatus is 'none' |
  // 'required' (Continue clicked, scan owed) | 'pending' (scan sent,
  // waiting for the owner).
  faceVerified: integer("face_verified").notNull().default(0),
  faceVerificationStatus: text("face_verification_status")
    .notNull()
    .default("none"),
  // Live Chat manager: the owner can make a user a chat manager from the
  // Admin panel. A manager's chat messages carry a Manager tick, and a
  // manager can also block / unblock chat users. Only the owner can
  // appoint or remove a manager.
  isChatManager: integer("is_chat_manager").notNull().default(0),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #35: usernames unique case-insensitively at the DB
  // level too, so concurrent sign-up/rename cannot create a
  // duplicate. The standalone server ensures this index at boot
  // (renaming any legacy duplicates first) — see
  // ensureUsernameUniqueIndex in server.ts.
  uniqueIndex("users_name_lower_unique_idx").on(sql`lower(${table.name})`),
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("users_offer_token_unique").on(table.offerToken),
  uniqueIndex("users_google_sub_idx").on(table.googleSub).where(sql`${table.googleSub} IS NOT NULL`),
  index("users_verified_blocked_idx").on(table.emailVerified, table.blocked),
  index("users_referred_by_idx").on(table.referredById),
  index("users_total_earned_idx").on(table.totalEarnedCents),
  index("users_created_idx").on(table.createdAt),
  index("users_verified_country_idx").on(table.emailVerified, table.countryCode),
  // Scale (2026-12-18): Admin users page order + VPN pending count
  // without sorting/scanning the whole users table.
  index("users_verified_id_idx").on(table.emailVerified, table.id),
  index("users_vpn_pending_idx").on(table.vpnChecked, table.vpnSuspected),
]);

export const sessions = sqliteTable("sessions", {
  // SHA-256 hash of the bearer token (2026-12-18): a DB leak no
  // longer hands out usable sessions. Legacy plaintext rows are
  // migrated to the hash on first use.
  token: text("token").primaryKey(),
  userId: integer("user_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  // Idle logout (owner order 2026-12-18): 1 month without a visit
  // ends the session. Touched at most hourly.
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
  // Admin helper roles (retest #24, migration 0068): an Admin
  // session is user_id -1; helper_id NULL = the owner, a helper id
  // = that helper (permissions re-read from admin_helpers on every
  // request). Disabling/resetting/deleting a helper deletes these
  // rows, so his sign-in dies at once.
  helperId: integer("helper_id"),
}, (table) => [
  index("sessions_user_idx").on(table.userId),
  index("sessions_last_seen_idx").on(table.lastSeenAt),
  index("sessions_helper_idx").on(table.helperId),
]);

// email_verifications — one row per 6-digit code sent to an email
// address (email sign-up verification and password reset). The code
// itself is never stored — only a salted scrypt hash bound to the
// email + purpose (fix #12) — and a row is good
// for 15 minutes and 5 wrong attempts; issuing a new code deletes
// every older row for that email + purpose, so only one code is ever
// live. purpose is "signup" or "reset".
export const emailVerifications = sqliteTable("email_verifications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull(),
  codeHash: text("code_hash").notNull(),
  purpose: text("purpose", { enum: ["signup", "reset"] })
    .notNull()
    .default("signup"),
  attempts: integer("attempts").notNull().default(0),
  // Re-signup pending credentials (fix #12): typed password hash +
  // username for an unverified account, applied ONLY when the code
  // is verified — never on the unauthenticated re-signup request.
  pendingPasswordHash: text("pending_password_hash"),
  pendingName: text("pending_name"),
  // Invite code typed at (re-)signup (fresh audit #54), resolved
  // to referredById only at activation.
  pendingReferralCode: text("pending_referral_code"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("email_verifications_email_idx").on(table.email),
]);

export const contentItems = sqliteTable("content_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["offerwall", "survey", "game"] }).notNull(),
  title: text("title").notNull(),
  provider: text("provider").notNull().default(""),
  description: text("description").notNull().default(""),
  rewardCents: integer("reward_cents"),
  url: text("url").notNull().default(""),
  // Optional JSON feed address for this partner's INDIVIDUAL items
  // (Admin → Content → Items feed URL). When set on a survey or game
  // row, the server fetches it per user — {user_id} / {ip} /
  // {country} placeholders — and lists the partner's own surveys or
  // games in the Surveys / Games tabs. Server-only: never sent to
  // user clients (a feed URL can carry a partner API key).
  feedUrl: text("feed_url"),
  // Generic feed controls (Admin -> Content, per survey/game row).
  // feed_auth_kind: "none" or "bearer" — when "bearer" the server
  // sends `Authorization: Bearer <feed_secret>` when fetching this
  // row's feed. feed_secret is server-only, never sent to clients.
  // feed_category: when set, only raw feed items in that category
  // are listed (e.g. "game" or "survey"); feed_category_mode is
  // "include" (keep only that category) or "exclude" (drop it).
  // Empty feed_category = no category filtering (as before).
  feedAuthKind: text("feed_auth_kind").notNull().default("none"),
  feedSecret: text("feed_secret").notNull().default(""),
  feedCategory: text("feed_category").notNull().default(""),
  feedCategoryMode: text("feed_category_mode").notNull().default("include"),
  imageUrl: text("image_url"),
  // Optional small badge on the Offerwalls card (e.g. "+20%"), set by
  // the owner in Admin → Content. Null = no badge.
  badge: text("badge"),
  // Games only: which devices the game runs on ("android" | "ios" |
  // "both"). The Games tab's Android/iOS pills filter on this and the
  // pill defaults to the visitor's own device.
  platform: text("platform").notNull().default("android"),
  // Games only: JSON array of { event, amountCents } — the milestone
  // table in the game's detail popup; the amounts add up to the total
  // payout shown on the game card. Edited in Admin → Content.
  milestonesJson: text("milestones_json").notNull().default("[]"),
  // Where this wall's card shows (owner order 2026-11-30 — the owner
  // picks per wall in Admin → Content): "offerwalls" (Offerwalls tab
  // only), "partners" (Survey Partners tab only), "both" (both tabs),
  // or "games" (game rows only; the Games tab lists games by kind,
  // not by showIn). Backfilled from kind by 0038; the admin save
  // action defaults it from kind when unset.
  showIn: text("show_in", {
    enum: ["offerwalls", "partners", "both", "games"],
  })
    .notNull()
    .default("offerwalls"),
  // Comma-separated ISO country codes, or "ALL".
  countries: text("countries").notNull().default("ALL"),
  featured: integer("featured").notNull().default(0),
  active: integer("active").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: migration index declared here too.
  index("content_items_kind_sort_idx").on(table.kind, table.sortOrder, table.id),
]);

export const transactions = sqliteTable("transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  kind: text("kind", {
    enum: [
      "offer_credit",
      "affiliate_earning",
      "affiliate_spending",
      "withdrawal_hold",
      "withdrawal_refund",
      // Withdrawal approved (owner order 2026-12-06): amount 0 by
      // design — the money already left as the withdrawal_hold at
      // request time. Shown in History via a targeted getHistory
      // exception; never counts toward any total.
      "withdrawal_approved",
      "admin_adjust",
      "checkin_bonus",
      "contest_prize",
      "affiliate_contest_prize",
      "level_reward",
      "redeem_code",
      "proof_reward",
      // Click Ads whole-cent payout (#35): internal ledger row so
      // the cent counts toward weekly check-in and Daily Contest.
      // Never shown in History / dashboard recent (getHistory and
      // getDashboard exclude this kind) — sub-cent clicks still
      // create no row at all.
      "click_ads",
      // Welcome bonus popup (owner order 2026-12-02): the one-time
      // new-user bonus. Deliberately NOT in CHECKIN_EARNING_KINDS or
      // DAILY_CONTEST_EARNING_KINDS — it never counts toward
      // check-in or Daily Contest.
      "welcome_bonus",
      // Face-verification approval (Demo 7 patch, owner order
      // 2026-12-07): amount 0 by design — approving must never
      // change any total. Shown in History via a targeted
      // getHistory exception, same pattern as withdrawal_approved.
      "face_verification",
      // Rejection rows (owner order 2026-12-09): Admin rejecting a
      // proof submission, a face verification, or a withdrawal
      // writes a 0-amount History row so the user sees what
      // happened. Same pattern as face_verification — amount 0,
      // shown via a targeted getHistory exception, never counts
      // toward any total.
      "proof_rejected",
      "face_verification_rejected",
      "withdrawal_rejected",
    ],
  }).notNull(),
  amountCents: integer("amount_cents").notNull(),
  note: text("note").notNull().default(""),
  refId: integer("ref_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("transactions_user_created_idx").on(table.userId, table.createdAt),
  index("transactions_kind_created_idx").on(table.kind, table.createdAt),
  index("transactions_user_kind_created_idx").on(table.userId, table.kind, table.createdAt),
  // Retest #62: History keyset paging + contest period aggregates.
  index("transactions_history_idx").on(table.userId, desc(table.createdAt), desc(table.id), table.kind, table.amountCents),
  index("transactions_kind_created_user_amount_idx").on(table.kind, table.createdAt, table.userId, table.amountCents),
]);

// click_ad_clicks — one row per Click Ads click (owner order
// 2026-12-12, Adsterra pop-under). The server mints a session when
// the user taps "Click Ad" and flips it to "credited" when the
// user returns after 10+ seconds — the flip is the idempotency
// guard: a refresh, double tap or replayed request can never
// credit the same click twice. Returning sooner flips it to
// "rejected" (terminal, no credit). ip is the connection IP the
// click started from — the 20-completed-clicks-per-hour cap is
// counted by IP, not account. Amounts are in MILLICENTS
// (thousandths of a cent): the per-click user share is sub-cent
// ($0.001 at the default gross), so whole cents are only ever
// paid into the balance once 1,000 millicents have accumulated
// (see users.click_ads_paid_cents). grossMillicents is the
// Admin-set gross value at click time, so a later Admin change
// never rewrites history.
export const clickAdClicks = sqliteTable("click_ad_clicks", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull(),
  ip: text("ip").notNull().default(""),
  grossMillicents: integer("gross_millicents").notNull().default(0),
  userMillicents: integer("user_millicents").notNull().default(0),
  status: text("status", { enum: ["pending", "credited", "rejected"] }).notNull().default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  creditedAt: integer("credited_at", { mode: "timestamp_ms" }),
  // Server-stamped moment the tab first went away (2026-12-18):
  // credit needs a full server-timed 10s after this, never a
  // client-reported away duration.
  awayStartedAt: integer("away_started_at", { mode: "timestamp_ms" }),
  // Proof sequence (#18, 2026-12-18): server-issued one-time
  // challenge (only its SHA-256 hash is stored; rotated at every
  // proof step so a captured value can never be replayed),
  // server-observed ad-open stamp (smartlink redirect hit),
  // mid-away heartbeat stamp, monotonic proof step
  // (0 minted, 1 ad opened, 2 away, 3 heartbeat) and a hash of
  // the browser user-agent the click was minted from.
  challengeHash: text("challenge_hash").notNull().default(""),
  adOpenedAt: integer("ad_opened_at", { mode: "timestamp_ms" }),
  awayHeartbeatAt: integer("away_heartbeat_at", { mode: "timestamp_ms" }),
  proofStep: integer("proof_step").notNull().default(0),
  deviceHash: text("device_hash").notNull().default(""),
}, (table) => [
  index("click_ad_clicks_ip_idx").on(table.ip, table.status, table.creditedAt),
  index("click_ad_clicks_user_idx").on(table.userId, table.status),
  index("click_ad_clicks_status_user_idx").on(table.status, table.userId),
  index("click_ad_clicks_user_status_credited_idx").on(table.userId, table.status, table.creditedAt),
]);

export const withdrawals = sqliteTable("withdrawals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  amountCents: integer("amount_cents").notNull(),
  method: text("method").notNull(),
  detailsJson: text("details_json").notNull().default("{}"),
  status: text("status", { enum: ["pending", "approved", "rejected", "awaiting_verification"] })
    .notNull()
    .default("pending"),
  adminNote: text("admin_note").notNull().default(""),
  // Missing D / retest #46: the external payment reference (PayPal
  // transaction id, bank/JazzCash receipt number...) the owner
  // records when approving — proof the money was actually sent,
  // and the guard against paying the same withdrawal twice.
  paymentReference: text("payment_reference").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("withdrawals_status_created_idx").on(table.status, table.createdAt),
  index("withdrawals_user_created_idx").on(table.userId, table.createdAt),
  uniqueIndex("withdrawals_one_held_per_user_idx").on(table.userId).where(sql`${table.status} = 'awaiting_verification'`),
  index("withdrawals_status_user_idx").on(table.status, table.userId),
  index("withdrawals_status_amount_idx").on(table.status, table.amountCents),
  // One external payment can settle exactly one withdrawal.
  uniqueIndex("withdrawals_payment_reference_idx").on(table.paymentReference).where(sql`${table.paymentReference} <> ''`),
]);

export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  sender: text("sender", { enum: ["user", "admin"] }).notNull(),
  subject: text("subject").notNull().default(""),
  body: text("body").notNull(),
  // Optional screenshot / photo the user attached to a help appeal
  // (blob URL, same storage as profile pictures).
  imageUrl: text("image_url"),
  // Offer Token the user typed into the Help form (owner order
  // 2026-11-30): required at send time, shown to the admin in the
  // Inbox thread next to the sender's details. NULL for appeals sent
  // before this field existed, and for admin replies.
  offerToken: text("offer_token"),
  // Help-appeal status: "pending" until the admin approves the appeal
  // in the Inbox; admin replies are stored as "approved".
  status: text("status").notNull().default("pending"),
  readByAdmin: integer("read_by_admin").notNull().default(0),
  readByUser: integer("read_by_user").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("messages_user_id_idx").on(table.userId, table.id),
  index("messages_sender_read_idx").on(table.sender, table.readByAdmin),
  index("messages_user_sender_read_idx").on(table.userId, table.sender, table.readByAdmin),
]);

// support_messages — PUBLIC Support form (owner order 2026-12-13):
// anyone can send from the footer Support link, no sign-up/log-in,
// no Offer Token, no live chat — just email + message + optional
// image. Shown in Admin → Inbox under "Public Support" and emailed
// to info@tapone.store. user_id is set only when a signed-in user
// sends it (for the owner's reference); null for guests.
export const supportMessages = sqliteTable("support_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id"),
  countryCode: text("country_code").notNull().default(""),
  countryName: text("country_name").notNull().default(""),
  email: text("email").notNull(),
  body: text("body").notNull(),
  readByAdmin: integer("read_by_admin").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("support_messages_read_idx").on(table.readByAdmin, table.id),
  index("support_messages_id_idx").on(table.id),
]);

// chat_messages — the public Live Chat inside Help: one shared room for
// all signed-in users. role is "user", "manager" (a user the owner made
// a chat manager) or "owner" (the owner replying from the Admin panel,
// stored with user_id -1). Bodies are plain text, max 1000 chars.
export const chatMessages = sqliteTable("chat_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  role: text("role", { enum: ["user", "manager", "owner"] })
    .notNull()
    .default("user"),
  body: text("body").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("chat_messages_created_idx").on(table.createdAt),
  index("chat_messages_role_id_idx").on(table.role, table.id),
]);

// chat_blocks — Live Chat send blocks: one active row per user.
// expires_at null = blocked permanently; set = blocked until that time.
// A blocked user can still READ the chat, just not send. Unblocking
// deletes the row. blocked_by is the admin (-1 = owner) or the manager's
// user id.
export const chatBlocks = sqliteTable("chat_blocks", {
  userId: integer("user_id").primaryKey(),
  blockedBy: integer("blocked_by").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Retest #63: active-block filter on every chat load.
  index("chat_blocks_expires_idx").on(table.expiresAt),
]);

// announcements — the notification bell. Most rows are owner broadcasts
// (userId null): every row is shown to ALL users. kind is "announcement"
// (news, e.g. "withdraw will be late") or "event" (an upcoming event).
// "withdrawal", "contest", "help" and "message" are per-user kinds
// created server-side only: a withdraw approve/reject notice, a contest
// winner prize notice (auto-settle, 2026-11-29), a help-request accepted
// notice (owner order 2026-11-30), and an admin-to-one-user message
// (owner order 2026-12-01: bell + email to that user only) — never
// created from Admin, and never listed in the admin Announcements
// panel (the admin create / update request enums still accept
// announcement / event only).
// NOTE: this enum is TypeScript-only — the SQLite column is plain
// text with no CHECK constraint (see drizzle/0021), so adding a kind
// needs NO migration; the getAnnouncements / adminListAnnouncements
// response enums in actions.ts must list it too, or the bell fails
// response validation on such a row and shows nothing at all.
// The admin creates, edits and deletes them from Admin → Announcements;
// posting one needs no code change or redeploy — it reaches every user
// immediately. Rows with a userId set are PER-USER notifications, not
// broadcasts: only that one user sees them in their bell. They are
// created server-side only (e.g. a withdraw approve/reject notice from
// adminDecideWithdrawal) and are never listed, edited or deleted from
// the admin Announcements panel.
export const announcements = sqliteTable("announcements", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", {
    enum: ["announcement", "event", "withdrawal", "contest", "help", "message", "face_verification"],
  })
    .notNull()
    .default("announcement"),
  // NULL = broadcast to every user; set = only this user sees it.
  userId: integer("user_id"),
  title: text("title").notNull(),
  body: text("body").notNull(),
  // Deep-link target (owner order 2026-11-28): the dashboard tab the
  // bell opens when the user taps this notification — a DashboardTab
  // id ("contact" = Redeem Code, "withdraw" = Withdraw). NULL =
  // no destination: tapping only marks it read, as before. Set
  // server-side when the notification is created (proof invite →
  // "contact"; withdraw approve/reject → "withdraw"; contest prize →
  // "contest" / "affiliate-contest"; help accepted → "help").
  // Broadcasts and older rows have NULL.
  target: text("target"),
  // Optional expiry for owner broadcasts (owner order 2026-12-16):
  // NULL = shows forever (as before); set = the announcement leaves
  // every user's bell after this time. Per-user rows stay NULL.
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("announcements_user_idx").on(table.userId),
]);

// announcementReads — per-user read state for announcements; a row means
// this user has seen that announcement (the bell badge counts the rest).
export const announcementReads = sqliteTable("announcement_reads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  announcementId: integer("announcement_id").notNull(),
  readAt: integer("read_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("announcement_reads_user_announcement_idx").on(table.userId, table.announcementId),
]);

export const partnerReceipts = sqliteTable("partner_receipts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  partner: text("partner").notNull(),
  amountCents: integer("amount_cents").notNull(),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at").notNull().default(0),
  idempotencyKey: text("idempotency_key").notNull().default(""),
}, (table) => [
  index("partner_receipts_partner_idx").on(table.partner, table.createdAt),
  uniqueIndex("partner_receipts_idempotency_idx").on(table.idempotencyKey).where(sql`${table.idempotencyKey} <> ''`),
]);
export const postbacks = sqliteTable("postbacks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  txnId: text("txn_id").notNull().unique(),
  network: text("network").notNull().default(""),
  userId: integer("user_id"),
  payout: real("payout").notNull().default(0),
  creditedCents: integer("credited_cents").notNull().default(0),
  // Nayi2: 1 cent se kam share microcents mein (1 cent = 1,000,000).
  subcentMicrocents: integer("subcent_microcents").notNull().default(0),
  status: text("status", {
    // "reversed" (fix #44, owner order 2026-12-16): Admin manually
    // took a credited postback's money back from Admin → Postbacks.
    // credited_cents keeps the original amount for the record; the
    // live feed / overview sums only count status "credited", so a
    // reversed row drops out of both by itself. Text column, no
    // migration needed for the new value.
    // "expired" (retest #54): a held/unknown row unreviewed for
    // 180 days; raw JSON scrubbed, deleted after 365 days.
    enum: ["credited", "duplicate", "unknown_user", "reversed", "held", "expired"],
  }).notNull(),
  rawJson: text("raw_json").notNull().default("{}"), offerTitle: text("offer_title"), offerImageUrl: text("offer_image_url"), kind: text("kind"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("postbacks_live_idx").on(table.status, table.creditedCents, table.createdAt),
  index("postbacks_user_status_idx").on(table.userId, table.status),
  index("postbacks_status_id_idx").on(table.status, table.id),
  index("postbacks_network_status_idx").on(table.network, table.status),
]);

// redeem_codes — owner-created codes for the Redeem Code section
// (replaces Contact Us, owner order 2026-11-27). code is the text the
// user types (stored uppercase, unique); amountCents is the full
// amount credited to the user's balance on redeem — no 70/30 split,
// no affiliate commission, the owner pays it in full. maxUses is how
// many different users may redeem it; usedCount tracks redemptions
// so far. active = 0 deactivates it without deleting its history.
export const redeemCodes = sqliteTable("redeem_codes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull().unique(),
  amountCents: integer("amount_cents").notNull(),
  maxUses: integer("max_uses").notNull(),
  usedCount: integer("used_count").notNull().default(0),
  active: integer("active").notNull().default(1),
  // Nayi16: expiry (null = purana code, kabhi expire nahi).
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// redeem_redemptions — audit trail of every successful redemption.
// UNIQUE (codeId, userId) enforces "one user, one redeem per code" at
// the database level. code is denormalised here so the row still reads
// correctly if the owner deletes the code itself later.
export const redeemRedemptions = sqliteTable("redeem_redemptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  codeId: integer("code_id").notNull(),
  code: text("code").notNull(),
  userId: integer("user_id").notNull(),
  amountCents: integer("amount_cents").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("redeem_redemptions_code_user_idx").on(table.codeId, table.userId),
  index("redeem_redemptions_created_idx").on(table.createdAt),
  index("redeem_redemptions_user_idx").on(table.userId),
]);

// proof_submissions — see the header comment above. kind is one of
// "facebook_follow" (username required) or "trustpilot_review"
// (username is always null — screenshot only). imageUrl is the blob
// URL of the proof screenshot (same blob storage as Help images).
// amountCents is set only on Approve, from the Admin → Settings
// amount in force at that moment. decidedAt is set on Approve or
// Reject. A user may have several rows per kind (a Rejected proof
// can be re-sent), but at most one "approved" row per (user, kind) —
// enforced in the decide handler, which only ever approves a
// "pending" row and refuses when an approved row already exists.
export const proofSubmissions = sqliteTable("proof_submissions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  kind: text("kind", {
    enum: ["facebook_follow", "trustpilot_review"],
  }).notNull(),
  username: text("username"),
  imageUrl: text("image_url").notNull(),
  imageHash: text("image_hash"),
  perceptualHash: text("perceptual_hash"),
  status: text("status", {
    enum: ["pending", "approved", "rejected"],
  })
    .notNull()
    .default("pending"),
  amountCents: integer("amount_cents"),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("proof_submissions_user_kind_idx").on(table.userId, table.kind),
  index("proof_submissions_status_idx").on(table.status),
  index("proof_submissions_created_idx").on(table.createdAt),
  index("proof_submissions_image_hash_idx").on(table.imageHash),
]);

// face_verifications — one row per face scan submitted for the
// withdrawal check (owner order 2026-12-02). The owner reviews each
// scan in Admin and approves (user verified forever) or rejects (user
// can send a new scan). image_hash is the SHA-256 of the uploaded
// picture bytes: when it matches a scan from ANOTHER account, the new
// row carries that account's name + email + picture in
// duplicate_of_* so Admin can compare both pictures side by side.
// This catches the EXACT same picture file sent again — it does NOT
// detect the same face in a different photo; that stays the owner's
// visual check.
//
// photos_json (added 2026-12-02, migration 0041) holds FOUR photos —
// one per direction step (left, right, up, down) — as a JSON array of
// { direction, imageUrl, imageHash, duplicateOfUserId,
// duplicateOfUsername, duplicateOfEmail, duplicateOfImageUrl }.
// The legacy image_url / image_hash / duplicate_of_* columns mirror
// the FIRST photo (left) so rows written before 0041 still display.
export const facePhotoHashes = sqliteTable("face_photo_hashes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  verificationId: integer("verification_id").notNull(),
  userId: integer("user_id").notNull(),
  direction: text("direction").notNull().default("photo"),
  imageUrl: text("image_url").notNull().default(""),
  imageHash: text("image_hash"),
  perceptualHash: text("perceptual_hash"),
  b0: text("b0").notNull().default(""), b1: text("b1").notNull().default(""),
  b2: text("b2").notNull().default(""), b3: text("b3").notNull().default(""),
  b4: text("b4").notNull().default(""), b5: text("b5").notNull().default(""),
  b6: text("b6").notNull().default(""), b7: text("b7").notNull().default(""),
  b8: text("b8").notNull().default(""), b9: text("b9").notNull().default(""),
  b10: text("b10").notNull().default(""), b11: text("b11").notNull().default(""),
  b12: text("b12").notNull().default(""),
  createdAt: integer("created_at").notNull().default(0),
}, (table) => [
  index("face_photo_hashes_image_hash_idx").on(table.imageHash),
  index("face_photo_hashes_user_idx").on(table.userId),
  index("face_photo_hashes_verification_idx").on(table.verificationId),
  index("face_photo_hashes_b0_idx").on(table.b0), index("face_photo_hashes_b1_idx").on(table.b1),
  index("face_photo_hashes_b2_idx").on(table.b2), index("face_photo_hashes_b3_idx").on(table.b3),
  index("face_photo_hashes_b4_idx").on(table.b4), index("face_photo_hashes_b5_idx").on(table.b5),
  index("face_photo_hashes_b6_idx").on(table.b6), index("face_photo_hashes_b7_idx").on(table.b7),
  index("face_photo_hashes_b8_idx").on(table.b8), index("face_photo_hashes_b9_idx").on(table.b9),
  index("face_photo_hashes_b10_idx").on(table.b10), index("face_photo_hashes_b11_idx").on(table.b11),
  index("face_photo_hashes_b12_idx").on(table.b12),
]);
export const retentionArchiveLog = sqliteTable("retention_archive_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull(),
  rowsDeleted: integer("rows_deleted").notNull().default(0),
  createdAt: integer("created_at").notNull().default(0),
}, (table) => [index("retention_archive_log_created_idx").on(table.createdAt)]);
export const faceVerifications = sqliteTable("face_verifications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  withdrawalId: integer("withdrawal_id"),
  imageUrl: text("image_url").notNull(),
  imageHash: text("image_hash"),
  photosJson: text("photos_json"),
  status: text("status", {
    enum: ["pending", "approved", "rejected"],
  })
    .notNull()
    .default("pending"),
  duplicateOfUserId: integer("duplicate_of_user_id"),
  duplicateOfUsername: text("duplicate_of_username"),
  duplicateOfEmail: text("duplicate_of_email"),
  duplicateOfImageUrl: text("duplicate_of_image_url"),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("face_verifications_user_idx").on(table.userId),
  index("face_verifications_status_idx").on(table.status),
  index("face_verifications_hash_idx").on(table.imageHash),
  index("face_verifications_status_id_idx").on(table.status, table.id),
]);

// face_scan_challenges (#19, 2026-12-18): one server-issued
// liveness challenge per scan attempt. The direction order is
// randomised server-side, every step is recorded here as it
// happens (server timestamps + pose proof), and the final photo
// submission must match the recorded steps and consume the
// challenge exactly once. Only the challenge hash is stored.
// Level reward exactly-once claim (#26): UNIQUE(user, title).
export const levelRewardClaims = sqliteTable("level_reward_claims", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  titleName: text("title_name").notNull(),
  titleLevel: integer("title_level").notNull().default(0),
  amountCents: integer("amount_cents").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("level_reward_claims_user_title_idx").on(table.userId, table.titleName),
]);

export const faceScanChallenges = sqliteTable("face_scan_challenges", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull(),
  challengeHash: text("challenge_hash").notNull().default(""),
  stepOrder: text("step_order").notNull().default("[]"),
  stepsJson: text("steps_json").notNull().default("[]"),
  baselineJson: text("baseline_json").notNull().default(""),
  status: text("status", { enum: ["pending", "consumed", "expired"] })
    .notNull()
    .default("pending"),
  ip: text("ip").notNull().default(""),
  deviceHash: text("device_hash").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  index("face_scan_challenges_user_idx").on(table.userId, table.status),
]);

// proof_notification_sends — once-only delivery record for the
// one-time-rewards invite notification (owner order 2026-11-28): one
// row per (user, message version). A user gets the invite bell
// notification once per version of the admin-edited message; editing
// the message bumps the version, so users who still have an
// incomplete task get the new text once, and nobody gets the same
// version twice. The UNIQUE index on (user_id, version) makes the
// send itself the lock — the invite insert and this row land in one
// batch, so a repeat login (or two logins at the same instant) can
// never create a second copy.
export const proofNotificationSends = sqliteTable(
  "proof_notification_sends",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id").notNull(),
    version: integer("version").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  }, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("proof_notification_sends_user_version_idx").on(table.userId, table.version),
  index("proof_notification_sends_user_idx").on(table.userId),
]);

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const bannedCountries = sqliteTable("banned_countries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  countryCode: text("country_code").notNull().unique(),
  countryName: text("country_name").notNull().default(""),
  flagEmoji: text("flag_emoji"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: migration index declared here too.
  index("banned_countries_name_idx").on(table.countryName),
]);

export const withdrawMethods = sqliteTable("withdraw_methods", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  countryCode: text("country_code").notNull(),
  countryName: text("country_name").notNull().default(""),
  label: text("label").notNull(),
  // Optional logo image link the owner pastes in Admin → Withdraw
  // Methods; shown next to the method's name on the Withdraw page.
  imageUrl: text("image_url"),
  // JSON array of { key, label } — the detail fields the user fills in
  // when withdrawing with this method (all required).
  fieldsJson: text("fields_json").notNull().default("[]"),
  // Removal is a soft delete (active = 0) so past withdrawals made
  // with the method keep resolving its label.
  active: integer("active").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: migration index declared here too.
  index("withdraw_methods_active_country_idx").on(table.active, table.countryCode, table.id),
]);

export const checkins = sqliteTable("checkins", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  // Calendar day the bonus was claimed for, "YYYY-MM-DD" (server day).
  dayKey: text("day_key").notNull(),
  amountCents: integer("amount_cents").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("checkins_user_day_unique").on(table.userId, table.dayKey),
  index("checkins_user_idx").on(table.userId),
]);

export const adminNotifications = sqliteTable("admin_notifications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  type: text("type", { enum: ["registration", "face_verification", "geo_alert", "partner_alert", "feed_alert", "health_alert", "email_alert"] }).notNull().default("registration"),
  userId: integer("user_id"),
  userName: text("user_name").notNull().default(""),
  userEmail: text("user_email").notNull().default(""),
  userCode: text("user_code").notNull().default(""),
  countryCode: text("country_code"),
  countryName: text("country_name"),
  flagEmoji: text("flag_emoji"),
  ip: text("ip"),
  read: integer("read").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("admin_notifications_read_idx").on(table.read, table.id),
]);

export const partnerCallbacks = sqliteTable("partner_callbacks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Short URL-safe key the partner's callback address ends with:
  // /partner-callback/<key>. Unique — one config per partner.
  key: text("key").notNull().unique(),
  // Partner display name; also the network name written on postback
  // log rows and the user's history note.
  name: text("name").notNull(),
  // Names of the query parameters THIS partner sends: which one holds
  // the user ID (the user's Offer Token / user code), which one the
  // unique transaction ID, and which one the payout amount.
  userParam: text("user_param").notNull().default("user_id"),
  txnParam: text("txn_param").notNull().default("txn_id"),
  payoutParam: text("payout_param").notNull().default("payout"),
  // 1 = the payout parameter arrives in cents (divided by 100 before
  // crediting); 0 = it arrives in dollars.
  payoutInCents: integer("payout_in_cents").notNull().default(0),
  // How an HMAC signature is computed (HMAC partners only):
  //   params — hex HMAC of every other parameter, sorted by name and
  //            joined as name=value&name=value (the original scheme)
  //   colon  — hex HMAC of "{user}:{txn}:{payout}" — the user ID,
  //            transaction ID and payout values joined with colons, in
  //            that order.
  //   custom — hex HMAC of the admin-typed sig_template, with
  //            {user} {tx} {amount} {status} (or any configured
  //            parameter name in braces) replaced by the values
  //            exactly as received. This is how a future partner
  //            with a new hash order is added from Admin alone.
  sigFormat: text("sig_format", { enum: ["params", "colon", "custom"] })
    .notNull()
    .default("params"),
  // Admin-typed template for sigFormat "custom" (see above). Null
  // for every other format.
  sigTemplate: text("sig_template"),
  // Name of the parameter carrying the conversion status ("" = the
  // partner sends no status). When set, only statusCreditValue
  // credits; any other value the partner actually sends is rejected
  // with no credit and no debit.
  statusParam: text("status_param").notNull().default(""),
  statusCreditValue: text("status_credit_value").notNull().default("1"),
  // Units of the partner's payout that make $1 (1 = the payout already
  // arrives in dollars; e.g. 1000 for a partner whose wall prices in
  // 1000 units per $1). Applied after the cents conversion.
  payoutDivisor: real("payout_divisor").notNull().default(1),
  // How the partner proves the callback is genuine:
  //   none        — no check (not recommended for live partners)
  //   secret      — a parameter (secretParam) must equal the secret
  //   hmac_sha1   — a parameter (secretParam) must equal the hex
  //   hmac_sha256   HMAC of every other parameter, sorted by name and
  //                 joined as name=value&name=value, keyed by the secret
  authMethod: text("auth_method", {
    enum: ["none", "secret", "hmac_sha1", "hmac_sha256", "md5", "sha1", "sha256"],
  })
    .notNull()
    .default("none"),
  // Name of the parameter that carries the secret / signature.
  secretParam: text("secret_param").notNull().default(""),
  secret: text("secret").notNull().default(""),
  // Salt for signing this partner's wall link per user ("" = the
  // wall link is sent unsigned, as today). Server-only: never sent
  // to the client. When set, listContent appends
  // &<linkHashParam>=HMAC-SHA256(salt, user Offer Token) to the
  // personalised wall URL, so the partner's hash check can stay ON.
  linkHashSalt: text("link_hash_salt").notNull().default(""),
  linkHashParam: text("link_hash_param").notNull().default("hash"),
  linkTemplate: text("link_template").notNull().default(""),
  prevSecret: text("prev_secret").notNull().default(""),
  prevSecretUntil: integer("prev_secret_until").notNull().default(0),
  active: integer("active").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("partner_callbacks_key_unique").on(table.key),
  index("partner_callbacks_name_idx").on(table.name),
]);

// dailyContestSettlements — one row per settled day of the NEW Daily
// Contest (owner-approved 2026-11-26; NOT the old Leaderboard daily /
// affiliate contests removed 2026-11-22 — their old tables are dead
// leftovers in the database and this feature does not use them). day_key is the UTC
// calendar day ("YYYY-MM-DD"); the UNIQUE index on it is the
// idempotency key — a day can be settled at most once, so a redeploy
// or a repeated settle call can never double-pay. winners_json is the
// settled ladder [{ userId, rank, earnedCents, prizeCents }] (the
// audit trail; each prize is also a transactions row of kind
// "contest_prize" so it shows in the winner's History).
export const dailyContestSettlements = sqliteTable(
  "daily_contest_settlements",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    dayKey: text("day_key").notNull(),
    totalCents: integer("total_cents").notNull().default(0),
    winnersJson: text("winners_json").notNull().default("[]"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  }, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("daily_contest_settlements_day_unique").on(table.dayKey),
]);

// affiliateContestSettlements — one row per settled week of the NEW
// Affiliate Contest (owner-approved 2026-11-28). week_key is the UTC
// Monday that starts the week ("YYYY-MM-DD"); the UNIQUE index on it
// is the idempotency key — a week can be settled at most once, so a
// redeploy or a repeated settle call can never double-pay.
// winners_json is the settled ladder
// [{ userId, rank, validInvites, prizeCents }] (the audit trail; each
// prize is also a transactions row of kind
// "affiliate_contest_prize" so it shows in the winner's History).
export const affiliateContestSettlements = sqliteTable(
  "affiliate_contest_settlements",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    weekKey: text("week_key").notNull(),
    totalCents: integer("total_cents").notNull().default(0),
    winnersJson: text("winners_json").notNull().default("[]"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  }, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("affiliate_contest_settlements_week_unique").on(table.weekKey),
]);

// backfillRuns — one row per one-time backfill job that has run
// (owner order 2026-11-30, contest prize backfill). key is the job
// name (e.g. "contest_prize_lifetime_v1"); the row is the once-only
// marker — a second boot sees it and runs nothing — and the audit
// summary (how many users, how many cents, per-user detail_json).
// ran_at is the run's cutoff: only prize rows created at or before
// it are backfilled, so a prize paid by the new forward-fix code
// after the run can never be counted twice.
export const backfillRuns = sqliteTable("backfill_runs", {
  key: text("key").primaryKey(),
  ranAt: integer("ran_at", { mode: "timestamp_ms" }).notNull(),
  totalCents: integer("total_cents").notNull().default(0),
  userCount: integer("user_count").notNull().default(0),
  detailJson: text("detail_json").notNull().default("[]"),
});

// contestPrizeBackfill — one audit row per user the contest-prize
// backfill moved. Written in the SAME batch as that user's
// totalEarnedCents update, so the two can never drift apart — and
// so a re-run after an interrupted first run can skip users who
// are already done instead of adding their prize twice. amountCents
// is the user's total old prizes (Daily + Affiliate contests).
// Balance is never touched here: the prizes were already paid in
// full when they were won; only the lifetime total was missing.
export const contestPrizeBackfill = sqliteTable("contest_prize_backfill", {
  userId: integer("user_id").primaryKey(),
  amountCents: integer("amount_cents").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// affiliateWithdrawalCommissions — one row per referral commission
// paid on an approved withdrawal (owner-approved 2026-11-28: the
// inviter earns 8% of an invitee's FIRST approved withdrawal and 5%
// of every later approved withdrawal, for life). withdrawal_id is
// UNIQUE — the idempotency key: an approved withdrawal can pay its
// inviter at most once, so a retry or a repeated approve can never
// double-pay.
export const affiliateWithdrawalCommissions = sqliteTable(
  "affiliate_withdrawal_commissions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    withdrawalId: integer("withdrawal_id").notNull(),
    referrerId: integer("referrer_id").notNull(),
    inviteeId: integer("invitee_id").notNull(),
    pct: integer("pct").notNull(),
    commissionCents: integer("commission_cents").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  }, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("affiliate_withdrawal_commissions_withdrawal_unique").on(table.withdrawalId),
  index("affiliate_commissions_referrer_idx").on(table.referrerId),
  index("affiliate_commissions_invitee_idx").on(table.inviteeId),
]);

// admin_adjustments — durable manual adjustments the owner makes from
// Admin → Users (owner order 2026-11-29, "Admin adjust" patch). ONE
// row per admin action — never edited, never deleted, so the full
// history of what the owner added / reduced / zeroed for a user is
// always auditable from Admin. A row is a DELTA against the section
// total, not a new total: positive = added, negative = reduced; a
// "set to zero" is recorded as minus the whole current total at that
// moment. Each consumer reads ONLY its own kind, so an adjustment
// counts in exactly one section and never leaks into the others:
//   - "checkin_cents": cents added to / removed from the user's
//     CURRENT open 24h check-in window progress. Read by the
//     check-in replay (loadRollingCheckinState) as a timestamped
//     earning event at created_at — inside the window it counts
//     toward the $1 goal exactly like an offer credit, outside it
//     (the 24h wait) it is ignored exactly like an offer credit.
//     period_key is the UTC day the admin made it (audit only; the
//     replay keys on created_at, not on period_key).
//   - "daily_cents": cents added to / removed from the user's Daily
//     Contest earnings for the UTC day in period_key ("YYYY-MM-DD").
//     Read by dailyContestStandings (merged with real offer_credit
//     for that day, clamped at $0.00). Nothing else reads it.
//   - "affiliate_cents": cents added to the user's affiliate
//     earnings total (adminAdjustBalance with "Affiliate earnings"
//     chosen). Read only by the affiliate-earnings totals in
//     getDashboard / getAffiliate — never by the check-in replay
//     (it is NOT an affiliate_earning transaction) and never by
//     either contest. period_key is the UTC week Monday (audit only).
//   - "affiliate_invites": valid invites added to / removed from the
//     user's Affiliate Contest count for the UTC week in period_key
//     (Monday "YYYY-MM-DD"). Read by affiliateContestStandings
//     (merged with real valid invites for that week, clamped at 0).
//     NO fake invitee account and NO fake withdrawal is ever
//     created — the count lives only here.
//   - "balance_cents": cents added to / removed from the user's
//     dollar balance by "Adjust balance" (owner order 2026-11-30).
//     Written whenever the balance actually moves — an add (any
//     "counts in" choice) or a Balance-only debit. Read by NOTHING:
//     audit only, shown in Admin → Users → "Check-in & contests"
//     → Recent adjustments. period_key is the UTC day (audit only).
//   - "lifetime_cents": cents added to / removed from the user's
//     lifetime earnings (Top 100 total) by "Lifetime earnings"
//     (owner order 2026-11-30). period_key is always "lifetime".
//     Read by NOTHING: audit only, shown in the same Recent
//     adjustments list. The lifetime total itself lives on the user
//     row (total_earned_cents), not in these rows.
// A negative delta may offset real earnings / real invites (that is
// how "reduce" and "set to zero" work on a user who already earned
// or invited), but every consumer clamps the merged total at zero,
// so an adjustment can never show a negative progress, negative
// daily earnings, or negative invite count.
export const adminAdjustments = sqliteTable("admin_adjustments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  kind: text("kind", {
    enum: [
      "checkin_cents",
      "daily_cents",
      "affiliate_cents",
      "affiliate_invites",
      "balance_cents",
      "lifetime_cents",
    ],
  }).notNull(),
  periodKey: text("period_key").notNull().default(""),
  deltaCents: integer("delta_cents").notNull().default(0),
  deltaCount: integer("delta_count").notNull().default(0),
  note: text("note").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("admin_adjustments_user_kind_period_idx").on(table.userId, table.kind, table.periodKey),
  index("admin_adjustments_user_kind_created_idx").on(table.userId, table.kind, table.createdAt),
]);

// promoterPanels — owner-created statistics panels for users who bring
// many invites (owner order 2026-12-12). The owner picks any existing
// user (old or new) in Admin → Promoter Panels and sets the panel
// login ID + password himself; the promoter opens the one shared
// panel link (/#/panel by default — the word is owner-changeable in
// Admin → Settings), enters that ID + password, and sees ONLY his own
// invite tree: direct invites with the valid / not-valid scene (valid
// = first approved withdrawal, same as Invite Friends), their total
// earning and withdrawals, plus each direct invitee's own invitees
// shown for information but NEVER counted (no commission, not in any
// total). One panel per user (user_id UNIQUE), one unique login ID
// across panels (login_id UNIQUE + a lower(login_id) unique index in
// migration 0050, so "Ali" and "ali" cannot both exist). The password
// is stored ONLY as a scrypt hash (same scheme as user passwords) and
// is never returned to any client.
export const promoterPanels = sqliteTable("promoter_panels", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull().unique(),
  loginId: text("login_id").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // Emergency ON/OFF (owner fix #42, migration 0056): 1 = suspended
  // by the owner — panel sign-in is refused and live panel sessions
  // are deleted. The TapOne account/invites/commission never change.
  suspended: integer("suspended").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  uniqueIndex("promoter_panels_login_id_lower_idx").on(sql`lower(${table.loginId})`),
  index("promoter_panels_user_idx").on(table.userId),
]);

// promoterPanelSessions — sign-in sessions for promoter panels, kept
// in their OWN table on purpose: a panel token must never work as a
// TapOne user session (requireUser reads `sessions` only). Changing a
// panel's password or deleting the panel deletes its sessions, so an
// old sign-in can never outlive the owner's change.
export const promoterPanelSessions = sqliteTable("promoter_panel_sessions", {
  token: text("token").primaryKey(),
  panelId: integer("panel_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" }),
}, (table) => [
  index("promoter_panel_sessions_panel_idx").on(table.panelId),
  index("promoter_panel_sessions_last_seen_idx").on(table.lastSeenAt),
]);

// adminAuditLog — one row per change made from the Admin panel
// (fix #40, owner order 2026-12-16): what changed (action +
// plain-English summary + redacted detail JSON — secrets are
// replaced with "[hidden]" before insert, see auditLog.ts), who
// did it (the Admin username), from which IP, and when. Written by
// the standalone server's /actions dispatch after every successful
// Admin change (plus Admin login, backup download, restore
// staging); read only in Admin → Audit Log (search + pagination).
// Rows are never edited or deleted from the panel.
export const adminAuditLog = sqliteTable("admin_audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  action: text("action").notNull(),
  summary: text("summary").notNull().default(""),
  detailJson: text("detail_json").notNull().default("{}"),
  adminUsername: text("admin_username").notNull().default(""),
  ip: text("ip"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
}, (table) => [
  // Audit fix #23: every index the migrations create is declared
  // here too, so a database rebuilt from schema.ts keeps them.
  index("admin_audit_log_created_idx").on(desc(table.createdAt), desc(table.id)),
  index("admin_audit_log_action_idx").on(table.action, desc(table.id)),
  // Retest #63: login-failure coalescing window lookup.
  index("admin_audit_log_action_created_idx").on(table.action, desc(table.createdAt), desc(table.id)),
]);

// adminHelpers — Admin helper roles (retest #24, owner order
// 2026-12-18, migration 0068). The owner creates helpers in
// Admin -> Team with their own username + password (scrypt hash
// only, never returned) and ticked permission groups (JSON list,
// see adminPermissions.ts; empty = no section). A helper signs in
// at the same Admin link; his session row carries helper_id.
// active 0 = switched off by the owner: sign-in refused and live
// sessions deleted. The activity record is admin_audit_log (actor
// "Helper: <username> (<id>)"), written by the server dispatch.
export const adminHelpers = sqliteTable("admin_helpers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  permissionsJson: text("permissions_json").notNull().default("[]"),
  active: integer("active").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  lastLoginAt: integer("last_login_at", { mode: "timestamp_ms" }),
  totpSecret: text("totp_secret").notNull().default(""),
  totpEnabled: integer("totp_enabled").notNull().default(0),
  totpLastStep: integer("totp_last_step").notNull().default(-1),
  // Audit #8: helper ka apna TapOne account — owner Team mein
  // email se link karta hai, taake helper apna withdrawal/face
  // khud decide na kar sakay chahe naam/email alag ho.
  linkedUserId: integer("linked_user_id"),
}, (table) => [
  uniqueIndex("admin_helpers_username_lower_idx").on(sql`lower(${table.username})`),
  index("admin_helpers_linked_user_idx").on(table.linkedUserId),
]);

// abuseLimits — persistent login lockouts + rate-limit buckets
// (fresh audit #32, migration 0062). One row per limit key; the
// payload is the same small JSON the in-memory maps in actions.ts
// hold (a login-failure record or an array of hit timestamps).
// The standalone server preloads live rows at boot and every change
// is written through synchronously, so a restart/redeploy no longer
// resets a lockout. Rows older than the longest window (24h) are
// pruned and the table is capped. Never user-visible, never in a
// CSV; an older backup without this table still restores (boot
// recreates it empty).
export const abuseLimits = sqliteTable("abuse_limits", {
  key: text("key").primaryKey(),
  payloadJson: text("payload_json").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, (table) => [
  index("abuse_limits_updated_idx").on(table.updatedAt),
]);

// Email delivery record (owner order 2026-12-18 #13).
export const emailDeliveries = sqliteTable("email_deliveries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull().default("other"),
  toEmail: text("to_email").notNull(),
  subject: text("subject").notNull().default(""),
  status: text("status", { enum: ["sent", "failed", "queued", "sending"] }).notNull().default("failed"),
  error: text("error").notNull().default(""),
  attempts: integer("attempts").notNull().default(1),
  bodyText: text("body_text").notNull().default(""),
  bodyHtml: text("body_html").notNull().default(""),
  priority: integer("priority").notNull().default(2),
  dedupeHash: text("dedupe_hash").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (table) => [
  index("email_deliveries_status_idx").on(table.status, table.id),
  index("email_deliveries_dedupe_idx").on(table.dedupeHash, table.createdAt),
  index("email_deliveries_queue_idx").on(table.status, table.priority, table.id),
]);

// #44 account delete requests: user reason + 1 month wait, owner decides.
export const accountDeleteRequests = sqliteTable("account_delete_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  userId: integer("user_id").notNull(),
  reason: text("reason").notNull(),
  status: text("status", { enum: ["pending", "cancelled", "suspended", "deleted", "rejected"] }).notNull().default("pending"),
  requestedAt: integer("requested_at", { mode: "timestamp_ms" }).notNull(),
  deleteAfter: integer("delete_after", { mode: "timestamp_ms" }).notNull(),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
  adminNote: text("admin_note").notNull().default(""),
}, (table) => [
  uniqueIndex("account_delete_requests_pending_user_idx").on(table.userId).where(sql`${table.status} = 'pending'`),
  index("account_delete_requests_status_idx").on(table.status, table.deleteAfter),
]);

// Nayi10: Live Chat report — snapshot lazmi, chat 24 ghantay baad
// delete ho jati hai, report us ke baad bhi Admin ko dikhe.
export const chatReports = sqliteTable("chat_reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  messageId: integer("message_id").notNull(),
  reporterId: integer("reporter_id").notNull(),
  reportedUserId: integer("reported_user_id").notNull(),
  bodySnapshot: text("body_snapshot").notNull().default(""),
  senderNameSnapshot: text("sender_name_snapshot").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (table) => [
  uniqueIndex("chat_reports_message_reporter_idx").on(table.messageId, table.reporterId),
  index("chat_reports_created_idx").on(table.createdAt),
]);
