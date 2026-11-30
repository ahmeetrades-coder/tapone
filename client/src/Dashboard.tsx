import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import type { Actions } from "../../server/src/actions";
import { Icons, MethodLogo, applyThemeMode, fmt, fmtDate, fmtDateTime, getThemeMode, isAuthError } from "./lib"; import { LiveCashoutTab } from "./LiveFeed";
import { CONTEST_UNLOCK_CENTS, contestUnlockProgress, isContestUnlocked } from "./contestGate";
import { homeVisible, normalizeSiteControls, tabLabel, tabVisible, type SiteControls } from "./siteControls";
import { fileToBase64 } from "@hatch/space-sdk/client";
import { FooterThemePill, Wordmark } from "./App";
import gemBlockPuzzleClean from "./assets/gem-block-puzzle-clean.webp";

const FIELDS = actionFields<typeof Actions>();

export type DashboardTab =
  | "dashboard"
  | "offers"
  | "surveys"
  | "playtime"
  | "partners"
  | "level"
  | "cashout"
  | "contest"
  | "affiliate-contest"
  | "withdraw"
  | "invite"
    | "history"
  | "profile"
  | "help"
  | "contact";

const TABS: { id: DashboardTab; label: string; icon: (c?: string) => ReactNode }[] = [
  { id: "dashboard", label: "Dashboard", icon: Icons.home },
  { id: "offers", label: "Offers", icon: Icons.grid },
  { id: "surveys", label: "Surveys", icon: Icons.survey },
  { id: "playtime", label: "Playtime", icon: Icons.game },
  { id: "partners", label: "Surveys partners", icon: Icons.users },
  { id: "level", label: "Level & Privileges", icon: Icons.chart },
  { id: "cashout", label: "Live Cashout", icon: Icons.clock },
  { id: "contest", label: "Daily Contest", icon: Icons.trophy },
  { id: "affiliate-contest", label: "Affiliate Contest", icon: Icons.trophy },
  { id: "withdraw", label: "Withdraw", icon: Icons.wallet },
  { id: "invite", label: "Invite Friends", icon: Icons.users },
  { id: "history", label: "History", icon: Icons.history },
  { id: "profile", label: "Profile", icon: Icons.user },
  { id: "help", label: "Help", icon: Icons.mail },
  { id: "contact", label: "Redeem Code", icon: Icons.gift },
];

type MeData = ApiResponse<typeof api, "getMe">;
type User = MeData["user"];

const KIND_LABELS: Record<string, string> = {
  offer_credit: "Offer earning",
  affiliate_earning: "Affiliate commission",
  affiliate_spending: "Affiliate spending commission",
  withdrawal_hold: "Withdrawal requested",
  withdrawal_refund: "Withdrawal refund",
  admin_adjust: "Adjustment",
  checkin_bonus: "Check-in bonus",
  contest_prize: "Daily contest prize",
  affiliate_contest_prize: "Affiliate Contest prize",
  level_reward: "Level reward",
  redeem_code: "Redeem code reward",
  proof_reward: "Proof reward",
};

function StatusChip({ status }: { status: "pending" | "approved" | "rejected" }) {
  const styles = {
    pending: "bg-[var(--gold)]/15 text-[#9a6200] dark:text-[var(--gold)]",
    approved: "bg-[var(--brand)]/15 text-[var(--brand-deep)] dark:text-[var(--brand)]",
    rejected: "bg-red-500/10 text-red-600 dark:text-red-400",
  } as const;
  const labels = { pending: "Pending", approved: "Approved", rejected: "Rejected" } as const;
  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${styles[status]}`}>
      {labels[status]}
    </span>
  );
}

export function Dashboard({
  token,
  onSignOut,
}: {
  token: string;
  onSignOut: () => void;
}) {
  const [tab, setTab] = useState<DashboardTab>(() => {
    try {
      const saved = window.localStorage.getItem("tapone3.tab");
      if (saved && TABS.some((t) => t.id === saved)) return saved as DashboardTab;
    } catch {
      /* ignore */
    }
    return "dashboard";
  });
  const [menuOpen, setMenuOpen] = useState(false);
  const [avatarOpen, setAvatarOpen] = useState(false);
  const [themeMode, setThemeMode] = useState<"light" | "dark">(() => getThemeMode());
  const queryClient = useQueryClient();

  const me = useQuery({
    queryKey: ["me", token],
    queryFn: () => api.getMe({ token }),
    // Transient failures (a phone connection hiccup while the
    // dashboard is opening) are retried — the session is still valid.
    // Only a dead session fails fast. An earlier version used
    // retry:false + sign-out on ANY error, so one hiccup right after
    // signing in silently threw the visitor back to the homepage and
    // the sign-in looked like it did nothing.
    retry: (count, err) => !isAuthError(err) && count < 2,
  });

  const home = useQuery({
    queryKey: ["public-home"],
    queryFn: () => api.getPublicHome({}),
  });
  const socialLinks = home.data?.socialLinks ?? [];

  // Site Controls (Admin → Site Controls): which dashboard sections
  // show, what they are called, and the owner's custom menu links.
  // No saved config yet = the built-in layout (everything visible).
  const controls: SiteControls = useMemo(
    () => normalizeSiteControls(home.data?.siteControls),
    [home.data?.siteControls],
  );
  const displayTabs = TABS.map((t) => ({ ...t, label: tabLabel(controls, t.id, t.label) }));
  const visibleTabs = displayTabs.filter((t) => tabVisible(controls, t.id));
  // If the section the user is on was just hidden from Admin, fall
  // back to the Dashboard instead of showing a blank page.
  const effectiveTab = visibleTabs.some((t) => t.id === tab) ? tab : "dashboard";
  const customLinks = controls.customLinks;
  // Mobile bottom bar: the 4 favourite sections first, filled from
  // the rest so the bar always has 4 buttons + More — even when some
  // are hidden from Admin.
  const BOTTOM_PREFERRED: DashboardTab[] = [
    "dashboard", "offers", "playtime", "withdraw",
    "surveys", "cashout", "contest", "invite",
    "level", "history", "profile", "help", "contact",
    "partners", "affiliate-contest",
  ];
  const bottomTabs = BOTTOM_PREFERRED.map((id) =>
    displayTabs.find((t) => t.id === id),
  )
    .filter((t): t is (typeof displayTabs)[number] => t !== undefined && tabVisible(controls, t.id))
    .slice(0, 4);
  const bottomCols =
    ({ 1: "grid-cols-2", 2: "grid-cols-3", 3: "grid-cols-4", 4: "grid-cols-5" })[
      bottomTabs.length
    ] ?? "grid-cols-5";
  // Mobile "More" sheet: only the sections NOT already in the bottom
  // bar — Dashboard, Offers, Playtime and Withdraw sit in the bar, so
  // listing them again in More showed each of them twice on mobile.
  // (Desktop sidebar lists every section once; it is untouched.)
  const moreTabs = visibleTabs.filter(
    (t) => !bottomTabs.some((b) => b.id === t.id),
  );

  // Sign out ONLY when the session itself is dead (signed out /
  // account gone / blocked). A network error keeps the session and
  // shows the retry panel below instead of ejecting the user.
  const bouncedRef = useRef(false);
  useEffect(() => {
    if (me.isError && isAuthError(me.error) && !bouncedRef.current) {
      bouncedRef.current = true;
      onSignOut();
    }
  }, [me.isError, me.error, onSignOut]);

  const user = me.data?.user;

  // Fix round 1 (2026-11-28): the proof invite used to fire only
  // on sign-in, so a user who stays logged in never got it. Check
  // once per dashboard load too — the server sends it at most once
  // per message version, so repeated loads never spam. Then refresh
  // the bell so a fresh invite shows its badge right away.
  const inviteCheckedRef = useRef(false);
  useEffect(() => {
    if (inviteCheckedRef.current) return;
    inviteCheckedRef.current = true;
    void api
      .ensureProofInvite({ token })
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ["announcements", token] });
      })
      .catch(() => {
        // Best-effort: the bell simply gets the invite on a later load.
      });
  }, [token, queryClient]);

  // The dark/light choice saved on the account wins over the device copy.
  const savedTheme = user?.theme;
  useEffect(() => {
    if (savedTheme) {
      applyThemeMode(savedTheme === "dark" ? "dark" : "light");
      setThemeMode(savedTheme === "dark" ? "dark" : "light");
    }
  }, [savedTheme]);

  const pick = (t: DashboardTab) => {
    // A section hidden from Admin cannot be opened — not from the
    // menu, not from a shortcut, not from a saved tab.
    if (!tabVisible(controls, t)) return;
    setTab(t);
    setMenuOpen(false);
    try {
      window.localStorage.setItem("tapone3.tab", t);
    } catch {
      /* ignore */
    }
    void queryClient.invalidateQueries();
  };

  const navButton = (t: (typeof TABS)[number]) => (
    <button
      key={t.id}
      type="button"
      onClick={() => pick(t.id)}
      aria-current={tab === t.id ? "page" : undefined}
      className={`flex w-full items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-semibold transition ${
        tab === t.id
          ? "bg-[var(--brand)] text-white shadow-md shadow-[var(--brand)]/25"
          : "text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
      }`}
    >
      {t.icon("h-5 w-5")}
      {t.label}
    </button>
  );

  return (
    <div className="min-h-screen bg-[var(--dash-bg)] text-[var(--text)] lg:flex">
      {/* desktop sidebar — light grey, orange active pill */}
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col overflow-y-auto bg-[var(--surface-2)] p-4 lg:flex">
        <Wordmark />
        {user && (
          <div className="mt-5 flex items-center gap-3 rounded-2xl bg-[var(--surface)] p-3 ring-1 ring-[var(--border)]">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--avatar)] font-display font-extrabold text-white">
              {user.pictureUrl ? (
                <img src={user.pictureUrl} alt="" className="h-full w-full object-cover" />
              ) : (
                user.name.charAt(0).toUpperCase()
              )}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-bold">{user.name}</span>
              <span className="block truncate text-xs text-[var(--dim)]">{user.email}</span>
            </span>
          </div>
        )}
        <nav className="mt-5 flex-1 space-y-1" aria-label="Dashboard">
          {visibleTabs.map((t) => navButton(t))}
        </nav>
        {customLinks.length > 0 && (
          <div className="mt-4 space-y-1 border-t border-[var(--border)] pt-4" aria-label="Custom links">
            {customLinks.map((l) => (
              <a
                key={l.id}
                href={l.url}
                target="_blank"
                rel="noreferrer"
                className="flex w-full items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-semibold text-[var(--dim)] transition hover:bg-[var(--surface)] hover:text-[var(--text)]"
              >
                {Icons.globe("h-5 w-5")}
                <span className="truncate">{l.label}</span>
              </a>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={onSignOut}
          className="flex items-center gap-3 rounded-full px-3.5 py-2.5 text-sm font-semibold text-[var(--dim)] transition hover:bg-[var(--surface)] hover:text-[var(--text)]"
        >
          {Icons.logout("h-5 w-5")} Sign out
        </button>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* top bar — white on mobile and desktop */}
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 pb-3 pt-safe lg:py-3">
          <span className="lg:hidden">
            <Wordmark />
          </span>
          <span className="hidden font-display text-base font-bold lg:block">
            {displayTabs.find((t) => t.id === effectiveTab)?.label ?? "Dashboard"}
          </span>
          <span className="flex items-center gap-2.5">
            {user && (
              <span className="rounded-full bg-[var(--pill)] px-3.5 py-1.5 font-display text-sm font-bold text-[var(--text)] ring-1 ring-[var(--border)]">
                Balance {fmt(user.balanceCents)}
              </span>
            )}
            {user && <NotificationBell token={token} onOpenTab={pick} />}
            {user && (
              <span className="relative">
                <button
                  type="button"
                  aria-label="Profile menu"
                  aria-haspopup="menu"
                  aria-expanded={avatarOpen}
                  onClick={() => setAvatarOpen((v) => !v)}
                  className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-full bg-[var(--avatar)] font-display text-base font-extrabold text-white ring-2 ring-[var(--border)]"
                >
                  {user.pictureUrl ? (
                    <img src={user.pictureUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    user.name.charAt(0).toUpperCase()
                  )}
                </button>
                {avatarOpen && (
                  <>
                    <button
                      type="button"
                      aria-label="Close profile menu"
                      className="fixed inset-0 z-10 cursor-default"
                      onClick={() => setAvatarOpen(false)}
                    />
                    <span
                      role="menu"
                      className="absolute right-0 z-20 mt-2 block w-60 overflow-hidden rounded-2xl bg-[var(--surface)] text-left shadow-xl ring-1 ring-[var(--border)]"
                    >
                      <span className="block border-b border-[var(--border)] px-4 py-3">
                        <span className="block truncate text-sm font-bold">{user.name}</span>
                        <span className="block truncate text-xs text-[var(--dim)]">{user.email}</span>
                      </span>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setAvatarOpen(false); pick("profile"); }}
                        className="flex w-full items-center gap-3 px-4 py-3 text-sm font-semibold hover:bg-[var(--surface-2)]"
                      >
                        {Icons.user("h-5 w-5")} Account
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setAvatarOpen(false); pick("history"); }}
                        className="flex w-full items-center gap-3 px-4 py-3 text-sm font-semibold hover:bg-[var(--surface-2)]"
                      >
                        {Icons.history("h-5 w-5")} History
                      </button>
                      <span className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3">
                        <span className="text-sm font-semibold">Currency</span>
                        <span className="font-display text-sm font-bold">$ USD</span>
                      </span>
                      <span className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3">
                        <span className="flex items-center gap-2 text-sm font-semibold">
                          Interface
                          <span className="rounded-full bg-[var(--gold)] px-2 py-0.5 text-[10px] font-extrabold text-[var(--ink)]">NEW</span>
                        </span>
                        <span className="flex overflow-hidden rounded-full ring-1 ring-[var(--border)]">
                          {(["light", "dark"] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              aria-pressed={themeMode === m}
                              onClick={() => { applyThemeMode(m); setThemeMode(m); void api.setThemePreference({ token, mode: m }).catch(() => undefined); }}
                              className={`px-3 py-1.5 text-xs font-bold capitalize ${
                                themeMode === m
                                  ? "bg-[var(--brand)] text-white"
                                  : "bg-[var(--surface)] text-[var(--dim)]"
                              }`}
                            >
                              {m}
                            </button>
                          ))}
                        </span>
                      </span>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setAvatarOpen(false); onSignOut(); }}
                        className="flex w-full items-center gap-3 border-t border-[var(--border)] px-4 py-3 text-sm font-semibold text-red-600 hover:bg-[var(--surface-2)] dark:text-red-400"
                      >
                        {Icons.logout("h-5 w-5")} Logout
                      </button>
                    </span>
                  </>
                )}
              </span>
            )}
          </span>
        </header>

        <main className="mx-auto w-full max-w-5xl flex-1 px-3 pb-28 pt-4 sm:px-4 sm:pt-5 lg:pb-10 lg:pt-8">
          {me.isError && !isAuthError(me.error) ? (
            <div className="py-16 text-center">
              <p className="font-display text-lg font-bold text-[var(--text)]">
                Couldn't load your dashboard
              </p>
              <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
                The connection hiccuped while loading your account. Your
                sign-in is still saved — try again.
              </p>
              <button
                type="button"
                onClick={() => void me.refetch()}
                disabled={me.isFetching}
                className="mt-5 rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
              >
                {me.isFetching ? "Trying again…" : "Try again"}
              </button>
            </div>
          ) : me.isPending || !user ? (
            <p className="py-16 text-center text-sm text-[var(--dim)]">Loading your account…</p>
          ) : (
            <>
              {effectiveTab === "dashboard" && (
                <DashboardHome token={token} user={user} go={pick} controls={controls} />
              )}
              {effectiveTab === "offers" && <ContentSection token={token} kind="offerwall" includeSurveyWalls controls={controls} />}
              {effectiveTab === "surveys" && <SurveysSection token={token} controls={controls} />}
              {effectiveTab === "playtime" && <GamesSection token={token} />}
              {effectiveTab === "partners" && <ContentSection token={token} kind="survey" heading="Surveys partners" controls={controls} />}
              {effectiveTab === "cashout" && <LiveCashoutTab onWithdraw={() => pick("withdraw")} />}
              {effectiveTab === "contest" && <DailyContestTab token={token} />}
              {effectiveTab === "affiliate-contest" && <AffiliateContestTab token={token} />}
              {effectiveTab === "withdraw" && <WithdrawTab token={token} />}
              {effectiveTab === "history" && <HistoryTab token={token} />}
              {effectiveTab === "level" && <LevelTab token={token} go={pick} />}
              {effectiveTab === "invite" && <AffiliateTab token={token} />}
              {effectiveTab === "profile" && <ProfileTab token={token} user={user} go={pick} onSignOut={onSignOut} />}
              {effectiveTab === "help" && <HelpTab token={token} />}
              {effectiveTab === "contact" && <RedeemTab token={token} />}
            </>
          )}
        </main>

        <footer className="bg-[var(--ink-soft)] px-4 py-5 pb-24 text-center text-xs text-white/60 lg:pb-5">
          {/* Follow Us row — social links only. NO RSS/WiFi icon
              here (owner order 2026-11-20): the hidden owner entry
              lives ONLY in the pre-login homepage footer; inside a
              signed-in account nothing may open the admin panel. */}
          <div className="mb-4 flex flex-wrap items-center justify-center gap-2" aria-label="Follow us">
            <span className="font-display text-sm font-bold text-white">Follow us</span>
            {socialLinks.map((s) => (
              <a
                key={s.platform}
                href={s.url}
                target="_blank"
                rel="noreferrer"
                className="rounded-full bg-white/10 px-4 py-2 text-sm font-bold text-white ring-1 ring-white/15 transition hover:bg-[var(--brand)]"
              >
                {s.label}
              </a>
            ))}
          </div>
          <span className="flex flex-wrap items-center justify-center gap-3 lg:justify-start">
            <FooterThemePill token={token} />
            <span>© 2026 TapOne. All rights reserved. · Launched 19 November 2026 · All amounts in USD.</span>
          </span>
        </footer>

        {/* mobile bottom nav — white bar, orange active */}
        <nav
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe text-[var(--text)] lg:hidden"
          aria-label="Dashboard"
        >
          <div className={`grid ${bottomCols}`}>
            {bottomTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => pick(t.id)}
                aria-current={effectiveTab === t.id ? "page" : undefined}
                className={`flex flex-col items-center gap-1 py-2.5 text-[11px] font-semibold ${
                  effectiveTab === t.id ? "text-[var(--brand-deep)]" : "text-[var(--dim)]"
                }`}
              >
                {t.icon("h-6 w-6")}
                {t.label}
              </button>
            ))}
            <button
              key="more"
              type="button"
              onClick={() => setMenuOpen(true)}
              className="flex flex-col items-center gap-1 py-2.5 text-[11px] font-semibold text-[var(--dim)]"
            >
              {Icons.grid("h-6 w-6")}
              More
            </button>
          </div>
        </nav>

        {/* mobile "more" sheet */}
        {menuOpen && (
          <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" role="dialog" aria-label="All sections">
            <div className="absolute inset-x-0 bottom-0 rounded-t-3xl bg-[var(--surface)] p-5 pb-safe">
              <div className="mb-4 flex items-center justify-between">
                <p className="font-display text-lg font-bold">All sections</p>
                <button
                  type="button"
                  aria-label="Close menu"
                  onClick={() => setMenuOpen(false)}
                  className="rounded-full bg-[var(--surface-2)] p-2"
                >
                  {Icons.x("h-5 w-5")}
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {moreTabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => pick(t.id)}
                    className={`flex items-center gap-2.5 rounded-xl px-3.5 py-3 text-sm font-semibold ${
                      effectiveTab === t.id
                        ? "bg-[var(--brand)] text-white"
                        : "bg-[var(--surface-2)] text-[var(--text)]"
                    }`}
                  >
                    {t.icon("h-5 w-5")}
                    {t.label}
                  </button>
                ))}
              </div>
              {customLinks.length > 0 && (
                <div className="mt-2 space-y-2">
                  {customLinks.map((l) => (
                    <a
                      key={l.id}
                      href={l.url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-2)] px-3.5 py-3 text-sm font-semibold text-[var(--text)]"
                    >
                      {Icons.globe("h-5 w-5")}
                      {l.label}
                    </a>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={onSignOut}
                className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-red-500/10 px-4 py-3 text-sm font-bold text-red-600 dark:text-red-400"
              >
                {Icons.logout("h-5 w-5")} Sign out
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------ dashboard tab

function DashboardHome({
  token,
  user,
  go,
  controls,
}: {
  token: string;
  user: User;
  go: (t: DashboardTab) => void;
  controls: SiteControls;
}) {
  const dash = useQuery({
    queryKey: ["dashboard", token],
    queryFn: () => api.getDashboard({ token }),
  });
  // Earn shortcuts follow the same visibility as their tabs — a
  // shortcut to a hidden section never shows.
  const earnShortcuts = [
    { tab: "offers" as DashboardTab, icon: Icons.grid("h-6 w-6"), label: "Offers" },
    { tab: "surveys" as DashboardTab, icon: Icons.survey("h-6 w-6"), label: "Surveys" },
    { tab: "playtime" as DashboardTab, icon: Icons.game("h-6 w-6"), label: "Playtime" },
  ].filter((s) => tabVisible(controls, s.tab));
  return (
    <div>
      <p className="text-sm font-semibold text-[var(--dim)]">Welcome</p>
      <h1 className="mt-0.5 font-display text-2xl font-extrabold sm:text-3xl">
        Hi, {user.name.split(" ")[0]}
      </h1>

      {/* balance hero */}
      {homeVisible(controls, "balance") && (
      <section className="mt-5 overflow-hidden rounded-3xl bg-[var(--pill)] p-5 ring-1 ring-[var(--border)] sm:p-7" aria-label="Balance">
        <p className="text-sm font-semibold text-[var(--dim)]">Available balance</p>
        <p className="mt-1 font-display text-4xl font-extrabold tracking-tight text-[var(--text)] sm:text-5xl">
          {fmt(user.balanceCents)}
        </p>
        <p className="mt-2 text-sm text-[var(--dim)]">
          Total earned: <span className="font-bold text-[var(--text)]">{fmt(user.totalEarnedCents)}</span>
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => go("withdraw")}
            className="rounded-full bg-[var(--brand)] px-6 py-3 font-display text-base font-bold text-white transition hover:bg-[var(--brand-deep)]"
          >
            Withdraw
          </button>
          <button
            type="button"
            onClick={() => go("offers")}
            className="rounded-full bg-[var(--surface)] px-6 py-3 font-display text-base font-bold text-[var(--text)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
          >
            Earn more
          </button>
        </div>
      </section>
      )}

      {/* level progress — real level from lifetime earnings */}
      {homeVisible(controls, "level") && <LevelCard token={token} go={go} />}

      {/* quick stats */}
      {homeVisible(controls, "quickstats") && (
      <section className="mt-4 grid grid-cols-3 gap-2 sm:gap-3" aria-label="Quick stats">
        <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          <p className="font-display text-xl font-extrabold">{dash.data?.pendingWithdrawals ?? "–"}</p>
          <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Pending withdrawals</p>
        </div>
        <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          <p className="font-display text-xl font-extrabold">{dash.data?.referralCount ?? "–"}</p>
          <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Referrals</p>
        </div>
        <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          <p className="font-display text-xl font-extrabold">
            {dash.data ? fmt(dash.data.affiliateEarnedCents) : "–"}
          </p>
          <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Affiliate earned</p>
        </div>
      </section>
      )}

      {/* earn shortcuts */}
      {homeVisible(controls, "earn") && earnShortcuts.length > 0 && (
      <section className="mt-4 grid grid-cols-3 gap-3" aria-label="Earn">
        {earnShortcuts.map((s) => (
          <button
            key={s.tab}
            type="button"
            onClick={() => go(s.tab)}
            className="flex flex-col items-center gap-2 rounded-2xl bg-[var(--surface)] px-3 py-5 ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--pill)] text-[var(--brand)]">
              {s.icon}
            </span>
            <span className="text-sm font-bold">{tabLabel(controls, s.tab, s.label)}</span>
          </button>
        ))}
      </section>
      )}

    </div>
  );
}

// ---------------------------------------------------------- check-in bonus

/** Live countdown text for the check-in timer ("23h 14m 32s" / "14m 32s"). */
function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return h > 0 ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
}

function CheckinBonus({ token }: { token: string }) {
  const checkin = useQuery({
    queryKey: ["checkin", token],
    queryFn: () => api.getCheckin({ token }),
  });
  const d = checkin.data;
  const todayPct = d
    ? Math.min(100, Math.round((d.todayEarnedCents / d.goalCents) * 100))
    : 0;
  // Live countdown to the next 24h window. Ticks every second while a
  // wait is running; when it hits zero the check-in state is refetched
  // once so the newly opened window shows immediately.
  const nextStartsAt =
    d?.waitingForNext && d.nextDayStartsAt
      ? Date.parse(d.nextDayStartsAt)
      : null;
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (nextStartsAt === null) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [nextStartsAt]);
  const remainingMs = nextStartsAt === null ? 0 : Math.max(0, nextStartsAt - nowMs);
  const refetchRef = useRef(checkin.refetch);
  refetchRef.current = checkin.refetch;
  const refetchedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (
      d?.waitingForNext &&
      d.nextDayStartsAt !== null &&
      d.nextDayStartsAt !== undefined &&
      nextStartsAt !== null &&
      remainingMs <= 0 &&
      refetchedForRef.current !== d.nextDayStartsAt
    ) {
      refetchedForRef.current = d.nextDayStartsAt;
      void refetchRef.current();
    }
  }, [d?.waitingForNext, d?.nextDayStartsAt, nextStartsAt, remainingMs]);
  return (
    <section className="mb-6 rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-6" aria-label="Weekly check-in">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-extrabold">
            📅 Weekly Check-in{d ? ` — earn up to ${fmt(d.weekTotalCents)} per 7-day streak` : ""}
          </h2>
          <p className="mt-1 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            Earn {d ? fmt(d.goalCents) : "$1.00"} within 24 hours — from
            offers, surveys, games or friends you invited — and that
            day's check-in completes by itself. The bonus lands in your
            balance right away; there is no button to press. Each next
            day starts exactly 24 hours after the previous day
            completes, and the timer below counts down to it. Complete
            7 days in a row to earn all 7 rewards
            {d
              ? ` — Day 1 ${fmt(d.scheduleCents[0] ?? 0)} up to Day 7 ${fmt(d.scheduleCents[6] ?? 0)} —`
              : ""}{" "}
            and miss a day and the streak restarts at Day 1.
          </p>
        </div>
        <span className="rounded-full bg-[var(--pill)] px-3.5 py-1.5 font-display text-sm font-bold text-[var(--text)] ring-1 ring-[var(--border)]">
          📅 Day {d ? d.todayPosition : 1} of 7
        </span>
      </div>

      {/* Mobile fix (2026-11-26): the 7 day boxes overflowed the card on
          phones. Each box's min content width ("$0.65" at 13px + padding)
          was ~44px, so 7 boxes + gaps needed ~356px but a 360px phone
          only gives the row ~296px. min-w-0 lets every box shrink below
          its content width, and the smaller mobile sizes keep "$0.65" /
          "Missed" inside the box down to a 320px screen. Laptop
          (sm: and up) is unchanged. */}
      <div className="mt-4 flex gap-1 sm:gap-2" aria-label="Your check-in streak, Day 1 to Day 7">
        {(d?.days ?? []).map((day) => (
          <span
            key={day.dayKey}
            className={`flex h-16 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-xl px-0.5 text-center sm:px-1 ${
              day.completed
                ? "bg-[var(--brand)] text-white"
                : day.isToday
                  ? "bg-[var(--pill)] text-[var(--brand-deep)] ring-2 ring-[var(--brand)]"
                  : day.missed
                    ? "bg-[var(--surface-2)] text-[var(--dim)] opacity-60"
                    : "bg-[var(--surface-2)] text-[var(--dim)]"
            }`}
          >
            <span className="max-w-full truncate text-xs font-extrabold tracking-wide">{day.label}</span>
            <span className="max-w-full truncate font-display text-[11px] font-extrabold leading-none sm:text-[13px]">
              {fmt(day.rewardCents)}
            </span>
            <span className="max-w-full truncate text-[9px] font-bold leading-none sm:text-[10px]" aria-hidden="true">
              {day.completed
                ? "✓ Done"
                : day.missed
                  ? "Missed"
                  : day.isToday
                    ? d?.waitingForNext
                      ? "Next"
                      : "Today"
                    : ""}
            </span>
          </span>
        ))}
      </div>

      {checkin.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading your streak…</p>
      ) : d ? (
        <div className="mt-5 border-t border-[var(--border)] pt-4">
          {d.todayCompleted ? (
            <>
              <p role="status" className="text-sm font-semibold text-[var(--brand-deep)] dark:text-[var(--brand)]">
                ✓ Day {d.lastCompletedPosition ?? d.todayPosition} check-in is
                complete — {fmt(d.todayRewardCents)} was added to your
                balance.
              </p>
              {d.waitingForNext && d.nextDayPosition !== null && nextStartsAt !== null ? (
                <>
                  <p className="mt-2 font-display text-base font-extrabold text-[var(--text)]">
                    ⏳ Day {d.nextDayPosition} starts in{" "}
                    {formatCountdown(remainingMs)}
                  </p>
                  <p className="mt-1 text-xs font-semibold text-[var(--dim)]">
                    Earnings until then don&apos;t count toward the next
                    day — the next 24-hour window opens when the timer ends.
                  </p>
                </>
              ) : null}
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-display text-sm font-bold">
                  Day {d.todayPosition}: {fmt(d.todayEarnedCents)} of{" "}
                  {fmt(d.goalCents)} earned
                </p>
                <span className="text-xs font-bold text-[var(--dim)]">
                  {fmt(Math.max(0, d.goalCents - d.todayEarnedCents))} to go —
                  completes for {fmt(d.todayRewardCents)}
                </span>
              </div>
              <div className="mt-2.5 h-2.5 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <div
                  className="h-full rounded-full bg-[var(--brand)]"
                  style={{ width: `${todayPct}%` }}
                />
              </div>
              <p className="mt-1.5 text-xs font-semibold text-[var(--dim)]">
                Every dollar you earn in this 24-hour window counts —
                offers, surveys, games and invite commissions all add up.
              </p>
            </>
          )}
          <p className="mt-3 text-xs font-semibold text-[var(--dim)]">
            Check-in bonuses earned in this streak: {fmt(d.weekBonusCents)}
            {d.totalCheckinCents > 0
              ? ` · All time: ${fmt(d.totalCheckinCents)}`
              : ""}
          </p>
        </div>
      ) : null}
    </section>
  );
}

// ------------------------------------------------------------ section stats

function SectionStats({ token, kind }: { token: string; kind: "offerwall" | "survey" | "game" }) {
  const stats = useQuery({
    queryKey: ["my-stats", token],
    queryFn: () => api.getMyStats({ token }),
  });
  const d = stats.data;
  const cells: [string, string][] =
    kind === "survey"
      ? [
          ["Surveys Completed", d ? String(d.surveysCompleted) : "–"],
          ["Survey Earnings", d ? fmt(d.surveyEarningsCents) : "–"],
          ["Pending Earnings", d ? fmt(d.pendingCents) : "–"],
        ]
      : kind === "game"
        ? [
            ["Challenges Completed", d ? String(d.challengesCompleted) : "–"],
            ["Challenge Earnings", d ? fmt(d.challengeEarningsCents) : "–"],
            ["Pending Earnings", d ? fmt(d.pendingCents) : "–"],
          ]
        : [
            ["Offers Completed", d ? String(d.offersCompleted) : "–"],
            ["Offer Earnings", d ? fmt(d.offerEarningsCents) : "–"],
            ["Pending Earnings", d ? fmt(d.pendingCents) : "–"],
          ];
  return (
    <section className="mb-6 grid grid-cols-3 gap-2 sm:gap-3" aria-label="Your stats in this section">
      {cells.map(([label, value]) => (
        <div key={label} className="rounded-2xl bg-[var(--surface)] p-3 ring-1 ring-[var(--border)] sm:p-4">
          <p className="font-display text-lg font-extrabold text-[var(--brand)] sm:text-xl">{value}</p>
          <p className="mt-0.5 text-[11px] font-semibold text-[var(--dim)] sm:text-xs">{label}</p>
        </div>
      ))}
    </section>
  );
}

// ------------------------------------------------------------ content tabs

type ContentListItem = ApiResponse<typeof api, "listContent">["items"][number];

/**
 * Collapses duplicate rows for the same partner to a single card,
 * preferring the featured row (the server dedupes within each kind
 * too; this covers the Offers tab merging offerwalls + survey walls).
 */
function dedupePartners(items: ContentListItem[]): ContentListItem[] {
  const kept: ContentListItem[] = [];
  const indexByPartner = new Map<string, number>();
  for (const item of items) {
    const key =
      (item.provider || "").trim().toLowerCase() ||
      (item.title || "").trim().toLowerCase();
    const at = indexByPartner.get(key);
    if (at === undefined) {
      indexByPartner.set(key, kept.length);
      kept.push(item);
    } else {
      const existing = kept[at];
      if (existing && !existing.featured && item.featured) kept[at] = item;
    }
  }
  return kept;
}

/**
 * Offerwalls card (owner order 2026-11-21, TimeBucks model): ONLY the
 * partner's logo centred on a white card with its name below — no
 * payout, no description, no other text. A small badge (e.g. "+20%")
 * shows when the admin set one for that wall. Tapping the card opens
 * the partner's own wall website in a new tab — that IS the intended
 * behaviour on this tab; the wall itself is the partner's own page
 * with its own offers, TapOne only links to it. Individual surveys
 * and games live on their own tabs, never as wall cards.
 */
function OfferwallCard({ item }: { item: ContentListItem }) {
  const [imgOk, setImgOk] = useState(true);
  const name = item.provider || item.title;
  const inner = (
    <>
      {item.badge && (
        <span className="absolute right-3 top-3 rounded-full bg-green-500 px-2 py-0.5 text-xs font-extrabold text-white">
          {item.badge}
        </span>
      )}
      <span className="flex h-16 items-center justify-center sm:h-20">
        {item.imageUrl && imgOk ? (
          <img
            src={item.imageUrl}
            alt={name}
            className="max-h-16 max-w-[75%] object-contain sm:max-h-20"
            loading="lazy"
            onError={() => setImgOk(false)}
          />
        ) : (
          <span
            className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface-2)] font-display text-xl font-extrabold text-[var(--brand)]"
            aria-hidden="true"
          >
            {name.slice(0, 1).toUpperCase()}
          </span>
        )}
      </span>
      <span className="mt-3 block truncate text-center font-display text-sm font-bold text-[var(--text)] sm:text-base">
        {name}
      </span>
    </>
  );
  const cls =
    "relative block rounded-2xl bg-[var(--surface)] px-4 py-6 ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]";
  return item.url ? (
    <a
      href={item.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`Open ${name}`}
      className={cls}
    >
      {inner}
    </a>
  ) : (
    <div className={cls} aria-label={name}>
      {inner}
    </div>
  );
}

function ContentSection({
  token,
  kind,
  heading,
  includeSurveyWalls,
  controls,
}: {
  token: string;
  kind: "offerwall" | "survey" | "game";
  heading?: string;
  /**
   * Offerwalls tab only (owner order 2026-11-21): survey partner
   * WALLS — TheoremReach, CPX and the like — are offerwalls and their
   * cards belong here, next to the offerwall rows. Individual surveys
   * never appear as cards anywhere: the Surveys tab lists them from
   * the partners' own feeds.
   */
  includeSurveyWalls?: boolean;
  controls: SiteControls;
}) {
  const query = useQuery({
    queryKey: ["content", kind, token],
    queryFn: () => api.listContent({ token, kind }),
  });
  const wallsQuery = useQuery({
    queryKey: ["content", "survey", token],
    queryFn: () => api.listContent({ token, kind: "survey" }),
    enabled: includeSurveyWalls === true,
  });
  const meta = {
    offerwall: {
      title: "Offerwalls",
      icon: Icons.grid("h-10 w-10"),
      empty:
        "No offerwalls are live yet. Our partners are reviewing TapOne — as soon as one approves us, its offers will appear here for you.",
    },
    survey: {
      title: "Surveys",
      icon: Icons.survey("h-10 w-10"),
      empty:
        "No survey partners are live yet. When a survey network approves TapOne, surveys for you will appear here.",
    },
    game: {
      title: "Games",
      icon: Icons.game("h-10 w-10"),
      empty:
        "No games are live yet. Game partners are reviewing TapOne — approved games will appear here, with the best ones featured on the home page.",
    },
  }[kind];
  // One card per partner (owner order 2026-11-21): the merged lists
  // can hold the same partner twice — TheoremReach showed two cards
  // in Offers — so duplicates collapse here as well as server-side.
  const allItems = dedupePartners([
    ...(query.data?.items ?? []),
    ...(includeSurveyWalls ? (wallsQuery.data?.items ?? []) : []),
  ]);
  const loading =
    query.isPending || (includeSurveyWalls === true && wallsQuery.isPending);
  return (
    <div>
      {kind === "survey" && homeVisible(controls, "checkin") && <CheckinBonus token={token} />}
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">{heading ?? meta.title}</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Showing what's available for your account. This space fills as
        partners are approved and added.
      </p>
      <div className="mt-5">
        <SectionStats token={token} kind={kind} />
      </div>
      {loading ? (
        <p className="mt-8 text-sm text-[var(--dim)]">Loading…</p>
      ) : allItems.length > 0 ? (
        <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
          {allItems.map((item) => (
            <OfferwallCard key={item.id} item={item} />
          ))}
        </div>
      ) : (
        <div className="mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <span className="text-[var(--brand)]">{meta.icon}</span>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--dim)]">{meta.empty}</p>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------- surveys tab

type FeedSurvey = ApiResponse<typeof api, "listSurveyFeed">["surveys"][number];
type FeedGame = ApiResponse<typeof api, "listGameFeed">["games"][number];

/**
 * Surveys tab (owner order 2026-11-21, TimeBucks model): ONE merged
 * list of INDIVIDUAL surveys from EVERY survey partner the admin has
 * added — the server pulls each partner's own survey feed for this
 * user (listSurveyFeed), so the surveys are the ones matched to the
 * user's IP/account, each with its picture, its price and its
 * minutes. There are NO partner cards and NO partner website links
 * here: tapping a survey card opens THAT survey directly.
 */
function SurveysSection({ token, controls }: { token: string; controls: SiteControls }) {
  // Surveys are matched per user AND per device by the panels, so
  // the visitor's device + user agent ride along (same as Games).
  // No popup here: tapping a survey card opens that survey
  // directly in a new tab (SurveyCard), never a detail view.
  const device = detectDevicePlatform();
  const query = useQuery({
    queryKey: ["survey-feed", token, device],
    queryFn: () =>
      api.listSurveyFeed({
        token,
        device: device === "ios" ? "iphone" : "android",
        userAgent:
          typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      }),
    staleTime: 60_000,
  });
  const surveys = query.data?.surveys ?? [];
  const [provider, setProvider] = useState("all");
  const providers = Array.from(new Set(surveys.map((s) => s.provider)));
  const shown =
    provider === "all"
      ? surveys
      : surveys.filter((s) => s.provider === provider);
  const totalPotential = surveys.reduce((sum, s) => sum + s.payoutCents, 0);
  return (
    <div>
      {homeVisible(controls, "checkin") && <CheckinBonus token={token} />}
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Surveys</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        The latest surveys matched to your account from every survey
        partner — tap a survey to start it.
      </p>
      <div className="mt-5">
        <SectionStats token={token} kind="survey" />
      </div>
      {query.isPending ? (
        <p className="mt-8 text-sm text-[var(--dim)]">Loading surveys…</p>
      ) : query.isError ? (
        <div className="mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--dim)]">
            Surveys could not be loaded just now.
          </p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            className="mt-4 rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {query.isFetching ? "Trying again…" : "Try again"}
          </button>
        </div>
      ) : surveys.length === 0 ? (
        <div className="mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <span className="text-[var(--brand)]">{Icons.survey("h-10 w-10")}</span>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            No surveys are available for your account right now. Survey
            partners match new surveys to accounts through the day —
            check back soon.
          </p>
        </div>
      ) : (
        <>
          <div className="mt-6 flex flex-wrap items-center gap-x-8 gap-y-2 rounded-2xl bg-[var(--surface)] px-5 py-4 ring-1 ring-[var(--border)]">
            <p className="font-display text-lg font-extrabold sm:text-xl">
              {surveys.length} Available Surveys
            </p>
            <p className="text-sm font-semibold text-[var(--dim)]">
              Total Potential Earnings{" "}
              <span className="font-display text-lg font-extrabold text-green-600 dark:text-green-400">
                {fmt(totalPotential)}
              </span>
            </p>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <label htmlFor="survey-provider-filter" className="text-sm font-bold">
              Filter by Provider
            </label>
            <select
              id="survey-provider-filter"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              className="rounded-xl bg-[var(--surface)] px-3.5 py-2.5 text-sm font-semibold ring-1 ring-[var(--border)] outline-none focus:ring-[var(--brand)]"
            >
              <option value="all">All Providers</option>
              {providers.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            {provider !== "all" && (
              <button
                type="button"
                onClick={() => setProvider("all")}
                className="rounded-full bg-red-600 px-4 py-2 text-sm font-bold text-white transition hover:bg-red-700"
              >
                Show All
              </button>
            )}
          </div>
          {shown.length > 0 ? (
            <div className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
              {shown.map((s) => (
                <SurveyCard key={s.key} survey={s} />
              ))}
            </div>
          ) : (
            <p className="mt-6 text-sm text-[var(--dim)]">
              No surveys from {provider} right now — pick another
              provider or press Show All.
            </p>
          )}
        </>
      )}
    </div>
  );
}

/**
 * One survey, TimeBucks style: big payout top-left, green arrow
 * button top-right, clock + minutes under the payout, the provider's
 * logo bottom-right — no title, no description. The whole card is the
 * survey's own entry link: tapping opens that one survey directly,
 * never the partner's website.
 */
function SurveyCard({ survey }: { survey: FeedSurvey }) {
  const logo = survey.imageUrl ?? survey.providerImageUrl;
  return (
    <a
      href={survey.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`Survey from ${survey.provider} paying ${fmt(survey.payoutCents)}${survey.minutes != null ? `, about ${survey.minutes} minutes` : ""}`}
      className="relative flex min-h-[132px] flex-col rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
    >
      <span className="flex items-start justify-between gap-2">
        <span className="font-display text-2xl font-extrabold text-[var(--text)]">
          {fmt(survey.payoutCents)}
        </span>
        <span
          className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-green-500 text-white"
          aria-hidden="true"
        >
          {Icons.chevronRight("h-5 w-5")}
        </span>
      </span>
      {survey.minutes != null && (
        <span className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold text-[var(--dim)]">
          {Icons.clock("h-4 w-4")} {survey.minutes} min
        </span>
      )}
      <span className="mt-auto flex items-end justify-between gap-2 pt-3">
        <span className="min-w-0 truncate text-xs font-semibold text-[var(--dim)]">
          {survey.title ?? ""}
        </span>
        {logo ? (
          <img
            src={logo}
            alt={survey.provider}
            className="h-6 max-w-[76px] flex-none object-contain"
            loading="lazy"
          />
        ) : (
          <span className="flex-none text-xs font-bold uppercase tracking-wide text-[var(--dim)]">
            {survey.provider}
          </span>
        )}
      </span>
    </a>
  );
}

// -------------------------------------------------------------- games tab

type GameItem = ContentListItem;

/** A game's total payout: its milestones added up, else its set reward. */
function gameTotalCents(item: GameItem): number {
  if (item.milestones.length > 0)
    return item.milestones.reduce((sum, m) => sum + m.amountCents, 0);
  return item.rewardCents ?? 0;
}

/** The visitor's own device platform — the Games toggle's default. */
function detectDevicePlatform(): "android" | "ios" {
  if (
    typeof navigator !== "undefined" &&
    /iphone|ipad|ipod/i.test(navigator.userAgent)
  )
    return "ios";
  return "android";
}

function PlatformIcon({
  platform,
  className,
}: {
  platform: string;
  className?: string;
}) {
  if (platform === "ios") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <rect x="7" y="2.5" width="10" height="19" rx="2" />
        <path d="M11 18.5h2" />
      </svg>
    );
  }
  if (platform === "both") return Icons.globe(className);
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M8.5 9 7 5.5M15.5 9 17 5.5" />
      <rect x="5" y="9" width="14" height="10" rx="2" />
      <circle cx="9.5" cy="14" r="0.5" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="14" r="0.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * One carousel row: scrolls left/right with arrow buttons. Each game
 * is rendered exactly once — an earlier version duplicated the row's
 * content so scrolling wrapped around seamlessly (the TimeBucks
 * loop), which made every game appear twice; removed 2026-11-25
 * (owner order: no duplicates).
 */
function LoopRow<T,>({
  items,
  renderCard,
  label,
  keyOf,
}: {
  items: T[];
  renderCard: (item: T, key: string) => ReactNode;
  label: string;
  keyOf: (item: T) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const nudge = (dir: 1 | -1) =>
    ref.current?.scrollBy({ left: dir * 340, behavior: "smooth" });
  return (
    <div>
      <div className="mb-2 flex justify-end gap-2">
        <button
          type="button"
          onClick={() => nudge(-1)}
          aria-label={`Scroll ${label} left`}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
        >
          {Icons.chevronLeft("h-5 w-5")}
        </button>
        <button
          type="button"
          onClick={() => nudge(1)}
          aria-label={`Scroll ${label} right`}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
        >
          {Icons.chevronRight("h-5 w-5")}
        </button>
      </div>
      <div
        ref={ref}
        className="flex gap-3 overflow-x-auto pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        role="list"
        aria-label={label}
      >
        {items.map((item) => renderCard(item, `a-${keyOf(item)}`))}
      </div>
    </div>
  );
}

// Card price, reference-picture style: "$20.8", not "$20.80". The
// shared fmt() always keeps two decimals, but the Playtime card shows
// the price the way the reference card does — trailing zeros trimmed,
// so $20.80 -> $20.8, $3.00 -> $3, $2.45 stays $2.45. Only the card
// price uses this; popups, balances and everything else keep fmt().
function fmtCardPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2).replace(/\.?0+$/, "")}`;
}

// Gem Block Puzzle (owner order 2026-11-30): the supplier's own icon
// file (api.lootably.com image 81-260071, via the Offerwall.GG feed)
// has solid black corners baked in — verified pixel-by-pixel, all
// four corners pure black and opaque — so the card showed black
// triangles at all four corners. The cleaned local copy
// (gem-block-puzzle-clean.webp) has only those corner pixels made
// transparent; the art in the middle is bit-identical. Matching is
// by the supplier image id in the URL, with the title as a fallback,
// so it covers the game on both the Android and iOS tabs (same game,
// same image, different payout per platform). Every other game keeps
// its own feed image. The same helper is also used for the GamePopup /
// FeedGamePopup large thumbnails (owner order 2026-11-30), so tapping
// the card shows the cleaned image in the popup too.
const GEM_BLOCK_PUZZLE_IMAGE_ID = "81-260071";
function cleanedGameImageUrl(
  imageUrl: string | null | undefined,
  title: string | null | undefined,
): string | undefined {
  if (!imageUrl) return undefined;
  if (
    imageUrl.includes(GEM_BLOCK_PUZZLE_IMAGE_ID) ||
    title === "Gem Block Puzzle"
  )
    return gemBlockPuzzleClean;
  return imageUrl;
}

/**
 * One game card (reference-picture design, owner order 2026-11-30):
 * large square artwork on top, the title below it in dark text, and
 * the total payout in large bold orange below the title. Nothing
 * else in the card — no platform icon, no provider name, no
 * description, no rating. The card itself is the button.
 *
 * Picture fit is Fix Round 2 (2026-11-29, unchanged): the whole
 * picture sits INSIDE its box — object-contain with a small uniform
 * padding, no blurred backdrop, no crop, no white/black corners.
 */
function GameCard({
  item,
  onOpen,
}: {
  item: GameItem;
  onOpen: () => void;
}) {
  const [imgOk, setImgOk] = useState(true);
  const total = gameTotalCents(item);
  return (
    <button
      type="button"
      role="listitem"
      onClick={onOpen}
      aria-label={`${item.title} — earn up to ${fmt(total)}`}
      className="w-36 flex-none overflow-hidden rounded-2xl bg-[var(--surface)] text-left ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] sm:w-44"
    >
      <span className="relative block aspect-square w-full overflow-hidden">
        {item.imageUrl && imgOk ? (
          <img
            src={cleanedGameImageUrl(item.imageUrl, item.title)}
            alt={item.title}
            // Fix round 2 (2026-11-29, owner order — final): the
            // whole picture sits INSIDE its box — object-contain
            // with a small uniform padding (p-2), no blurred
            // backdrop, no rounding on the img, plain card
            // background. The picture fills ~95% of the box, so it
            // still looks full, but art already cut inside the
            // supplier's own file (e.g. Snake Slide) now sits
            // inside the box instead of touching its border.
            // Round 1's mistake was keeping the blurry enlarged
            // backdrop behind the inset picture — the halo read as
            // every game spilling outside. The backdrop is gone.
            className="h-full w-full object-contain p-2"
            loading="lazy"
            onError={() => setImgOk(false)}
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center bg-[var(--surface-2)] text-[var(--brand)]">
            {Icons.game("h-12 w-12")}
          </span>
        )}
      </span>
      <span className="block px-3 pb-3 pt-2">
        <span className="block truncate font-display text-sm font-bold text-[var(--text)]">
          {item.title}
        </span>
        <span className="mt-1 block font-display text-lg font-extrabold leading-none text-[var(--brand-deep)] dark:text-[var(--brand)]">
          {fmtCardPrice(total)}
        </span>
      </span>
    </button>
  );
}

/**
 * One game from a partner's own items feed (listGameFeed): the same
 * reference-picture card as an admin-added game — artwork, title,
 * orange payout — but tapping it now opens the payout popup first
 * (FeedGamePopup), exactly like an admin-added game, instead of
 * jumping straight out to the game's own link. PLAY AND EARN inside
 * the popup is what opens the link.
 */
function FeedGameCard({
  game,
  onOpen,
}: {
  game: FeedGame;
  onOpen: () => void;
}) {
  const [imgOk, setImgOk] = useState(true);
  const title = game.title ?? game.provider;
  const art = cleanedGameImageUrl(
    game.imageUrl ?? game.providerImageUrl,
    title,
  );
  return (
    <button
      type="button"
      onClick={onOpen}
      role="listitem"
      aria-label={`${title} — earn ${fmt(game.payoutCents)}`}
      className="w-36 flex-none overflow-hidden rounded-2xl bg-[var(--surface)] text-left ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] sm:w-44"
    >
      <span className="relative block aspect-square w-full overflow-hidden">
        {art && imgOk ? (
          <img
            src={art}
            alt={title}
            // Fix round 2 (2026-11-29): same as GameCard — the
            // whole picture sits INSIDE its box, object-contain
            // with a small p-2 padding, no blurred backdrop, no
            // rounding on the img, plain card background.
            className="h-full w-full object-contain p-2"
            loading="lazy"
            onError={() => setImgOk(false)}
          />
        ) : (
          <span className="flex h-full w-full items-center justify-center bg-[var(--surface-2)] text-[var(--brand)]">
            {Icons.game("h-12 w-12")}
          </span>
        )}
      </span>
      <span className="block px-3 pb-3 pt-2">
        <span className="block truncate font-display text-sm font-bold text-[var(--text)]">
          {title}
        </span>
        <span className="mt-1 block font-display text-lg font-extrabold leading-none text-[var(--brand-deep)] dark:text-[var(--brand)]">
          {fmtCardPrice(game.payoutCents)}
        </span>
      </span>
    </button>
  );
}

/**
 * Game detail popup — opens INSIDE TapOne (the page never navigates):
 * green header with the game name and an X, the large thumbnail, the
 * EVENT / CASH milestone table adding up to the total payout, and the
 * green PLAY AND EARN button, which opens that game offerwall's
 * game/install page directly.
 */
function GamePopup({
  item,
  onClose,
}: {
  item: GameItem;
  onClose: () => void;
}) {
  const total = gameTotalCents(item);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      onClick={onClose}
    >
      <div
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[var(--surface)] shadow-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 bg-green-600 px-5 py-4 text-white">
          <h2 className="min-w-0 truncate font-display text-lg font-extrabold">
            {item.title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-white/15 transition hover:bg-white/25"
          >
            {Icons.x("h-5 w-5")}
          </button>
        </div>
        {item.imageUrl && (
          <img
            src={cleanedGameImageUrl(item.imageUrl, item.title)}
            alt={item.title}
            className="aspect-video w-full object-cover"
          />
        )}
        <div className="px-5 py-4">
          {item.provider && (
            <p className="text-xs font-bold uppercase tracking-wide text-[var(--dim)]">
              {item.provider}
            </p>
          )}
          {item.description && (
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              {item.description}
            </p>
          )}
          {item.milestones.length > 0 ? (
            <table className="mt-4 w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-xs font-extrabold uppercase tracking-wide text-[var(--dim)]">
                  <th scope="col" className="py-2 pr-3">Event</th>
                  <th scope="col" className="py-2 text-right">Cash</th>
                </tr>
              </thead>
              <tbody>
                {item.milestones.map((m, i) => (
                  <tr
                    key={`${m.event}-${i}`}
                    className="border-b border-[var(--border)]/60"
                  >
                    <td className="py-2.5 pr-3 font-semibold text-[var(--text)]">
                      {m.event}
                    </td>
                    <td className="py-2.5 text-right font-display font-extrabold text-green-600 dark:text-green-400">
                      {fmt(m.amountCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="py-2.5 pr-3 font-display font-extrabold text-[var(--text)]">
                    Total
                  </td>
                  <td className="py-2.5 text-right font-display font-extrabold text-green-600 dark:text-green-400">
                    {fmt(total)}
                  </td>
                </tr>
              </tfoot>
            </table>
          ) : total > 0 ? (
            <p className="mt-4 text-sm font-semibold text-[var(--dim)]">
              Complete this game to earn{" "}
              <span className="font-display font-extrabold text-green-600 dark:text-green-400">
                {fmt(total)}
              </span>
              .
            </p>
          ) : null}
          {item.url ? (
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="mt-5 block rounded-full bg-green-600 px-6 py-3.5 text-center font-display text-base font-extrabold uppercase tracking-wide text-white transition hover:bg-green-700"
            >
              Play and Earn {fmt(total)}
            </a>
          ) : (
            <p className="mt-5 rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-center text-sm font-semibold text-[var(--dim)]">
              This game is not open for play yet.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Detail popup for a FEED game (listGameFeed): tapping a feed card no
 * longer jumps straight out to the game's link. It opens this popup
 * INSIDE TapOne first — the same green header / thumbnail / PLAY AND
 * EARN shell as GamePopup — with the payout ladder fetched live from
 * Offerwall.GG (getOfferwallGgGameDetail → goals): one row per step,
 * each with the dollars the user earns for it, and a Total row. A
 * single-step game has no goals, so the popup shows the total only —
 * no levels are ever invented. PLAY AND EARN opens the game's link.
 */
function FeedGamePopup({
  game,
  token,
  onClose,
}: {
  game: FeedGame;
  token: string;
  onClose: () => void;
}) {
  const title = game.title ?? game.provider;
  const hasDetail = game.offerId != null;
  const detail = useQuery({
    queryKey: ["game-detail", game.key],
    queryFn: () =>
      api.getOfferwallGgGameDetail({
        token,
        offerId: game.offerId ?? "",
        // The card's own total: the server uses it as a last resort
        // to recover the placement exchange rate, because the detail
        // endpoint returns no currency block of its own.
        totalCents: game.payoutCents,
      }),
    enabled: hasDetail,
    staleTime: 60_000,
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const d = detail.data;
  const goals = d?.found ? d.goals : [];
  // Steps this user already completed for this game (from their
  // credited Offerwall.GG postbacks): ticked in the table below.
  // The set is empty until a goal actually pays — ticks are never
  // shown from guesswork. Requires the Offerwall.GG dashboard
  // callback URL to carry &offerId={offerId}&goalId={goalId}.
  const completed = new Set(d?.completedGoalIds ?? []);
  const total = d?.found ? d.totalCents : game.payoutCents;
  const art = cleanedGameImageUrl(
    d?.imageUrl ?? game.imageUrl ?? game.providerImageUrl,
    title,
  );
  const playUrl = d?.url ?? game.url;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-[var(--surface)] shadow-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 bg-green-600 px-5 py-4 text-white">
          <h2 className="min-w-0 truncate font-display text-lg font-extrabold">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 flex-none items-center justify-center rounded-full bg-white/15 transition hover:bg-white/25"
          >
            {Icons.x("h-5 w-5")}
          </button>
        </div>
        {art && (
          <img
            src={art}
            alt={title}
            className="aspect-video w-full object-cover"
          />
        )}
        <div className="px-5 py-4">
          <p className="text-xs font-bold uppercase tracking-wide text-[var(--dim)]">
            {game.provider}
          </p>
          {d?.description && (
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              {d.description}
            </p>
          )}
          {d?.requirements && (
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              <span className="font-bold text-[var(--text)]">
                Requirements:{" "}
              </span>
              {d.requirements}
            </p>
          )}
          {hasDetail && detail.isPending ? (
            <p className="mt-4 text-sm font-semibold text-[var(--dim)]">
              Loading payout steps…
            </p>
          ) : hasDetail && (detail.isError || (d && !d.found)) ? (
            <p className="mt-4 text-sm font-semibold text-[var(--dim)]">
              Couldn&apos;t load the payout steps for this game — the total
              below is still what you can earn.
            </p>
          ) : null}
          {goals.length > 0 ? (
            <table className="mt-4 w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-xs font-extrabold uppercase tracking-wide text-[var(--dim)]">
                  <th scope="col" className="py-2 pr-3">Event</th>
                  <th scope="col" className="py-2 text-right">Cash</th>
                </tr>
              </thead>
              <tbody>
                {goals.map((m, i) => {
                  const done = m.goalId !== "" && completed.has(m.goalId);
                  return (
                  <tr
                    key={`${m.event}-${i}`}
                    className="border-b border-[var(--border)]/60"
                  >
                    <td className="py-2.5 pr-3 font-semibold text-[var(--text)]">
                      {m.event}
                      {m.optional && (
                        <span className="ml-2 rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-bold text-[var(--dim)]">
                          Bonus
                        </span>
                      )}
                      {done && (
                        <span className="ml-2 rounded-full bg-green-600 px-2 py-0.5 text-[11px] font-bold text-white">
                          ✓ Done
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 text-right font-display font-extrabold text-green-600 dark:text-green-400">
                      {fmt(m.amountCents)}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td className="py-2.5 pr-3 font-display font-extrabold text-[var(--text)]">
                    Total
                  </td>
                  <td className="py-2.5 text-right font-display font-extrabold text-green-600 dark:text-green-400">
                    {fmt(total)}
                  </td>
                </tr>
              </tfoot>
            </table>
          ) : total > 0 ? (
            <p className="mt-4 text-sm font-semibold text-[var(--dim)]">
              Complete this game to earn{" "}
              <span className="font-display font-extrabold text-green-600 dark:text-green-400">
                {fmt(total)}
              </span>
              .
            </p>
          ) : null}
          <a
            href={playUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-5 block rounded-full bg-green-600 px-6 py-3.5 text-center font-display text-base font-extrabold uppercase tracking-wide text-white transition hover:bg-green-700"
          >
            Play and Earn {fmt(total)}
          </a>
        </div>
      </div>
    </div>
  );
}

type GameEntry =
  | { source: "admin"; name: string; platform: string; item: GameItem }
  | { source: "feed"; name: string; platform: string; item: FeedGame };

/**
 * Games tab (owner order 2026-11-21, TimeBucks model): ONE merged
 * list of every game from every game partner — the games the admin
 * added one by one (listContent) AND the individual games pulled
 * live from game walls that expose an items feed (listGameFeed).
 * Both lists are already matched to the user's country (login IP)
 * server-side; here the Android/iOS pills filter by device, with
 * the visitor's own device selected by default (feed games carry no
 * platform, so they show on both). Nothing is copied from anywhere:
 * games appear only from partners the admin added after approval.
 */
function GamesSection({ token }: { token: string }) {
  const query = useQuery({
    queryKey: ["content", "game", token],
    queryFn: () => api.listContent({ token, kind: "game" }),
  });
  // The toggle's platform is sent to the server so device-aware
  // feeds (Offerwall.GG games) are asked for this device's games.
  const [platform, setPlatform] = useState<"android" | "ios">(() =>
    detectDevicePlatform(),
  );
  const feedQuery = useQuery({
    queryKey: ["game-feed", token, platform],
    queryFn: () =>
      api.listGameFeed({
        token,
        device: platform === "ios" ? "iphone" : "android",
        userAgent:
          typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      }),
    staleTime: 60_000,
  });
  const adminGames = query.data?.items ?? [];
  const entries: GameEntry[] = [
    ...adminGames.map(
      (item): GameEntry => ({
        source: "admin",
        name: item.provider || item.title,
        platform: item.platform,
        item,
      }),
    ),
    ...(feedQuery.data?.games ?? []).map(
      (item): GameEntry => ({
        source: "feed",
        name: item.provider,
        platform: "both",
        item,
      }),
    ),
  ];
  const [openId, setOpenId] = useState<number | null>(null);
  const [openFeed, setOpenFeed] = useState<FeedGame | null>(null);

  // No partner filter: the Games tab shows individual games only
  // (owner order 2026-11-25) — there is no "Gaming Partners"
  // section and no per-partner filtering any more.
  const forPlatform = entries.filter(
    (e) => e.platform === platform || e.platform === "both",
  );
  const visible = forPlatform;
  const rowA = visible.filter((_, i) => i % 2 === 0);
  const rowB = visible.filter((_, i) => i % 2 === 1);
  const openItem = adminGames.find((g) => g.id === openId) ?? null;

  const renderCard = (entry: GameEntry, key: string) =>
    entry.source === "admin" ? (
      <GameCard
        key={key}
        item={entry.item}
        onOpen={() => setOpenId(entry.item.id)}
      />
    ) : (
      <FeedGameCard
        key={key}
        game={entry.item}
        onOpen={() => setOpenFeed(entry.item)}
      />
    );

  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Games</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Games matched to your account and your device, from every game
        partner. Tap a game to see how its payout adds up.
      </p>
      <div className="mt-5">
        <SectionStats token={token} kind="game" />
      </div>
      <div
        className="mt-2 flex gap-2"
        role="group"
        aria-label="Choose your device platform"
      >
        {(["android", "ios"] as const).map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={platform === p}
            onClick={() => setPlatform(p)}
            className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-bold ring-1 transition ${
              platform === p
                ? "bg-[var(--brand)] text-white ring-[var(--brand)]"
                : "bg-[var(--surface)] text-[var(--text)] ring-[var(--border)] hover:ring-[var(--brand)]"
            }`}
          >
            <PlatformIcon platform={p} className="h-[18px] w-[18px]" />
            {p === "android" ? "Android" : "iOS"}
          </button>
        ))}
      </div>

      {query.isPending || feedQuery.isPending ? (
        <p className="mt-8 text-sm text-[var(--dim)]">Loading games…</p>
      ) : entries.length === 0 ? (
        <div className="mt-8 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-12 text-center">
          <span className="text-[var(--brand)]">{Icons.game("h-10 w-10")}</span>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            No games are live yet. Game partners are reviewing TapOne —
            as soon as one approves us and its games are added, they
            will appear here for your device.
          </p>
        </div>
      ) : (
        <>
          {visible.length > 0 ? (
            <div className="mt-5 space-y-5">
              <LoopRow items={rowA} renderCard={renderCard} label="Games row 1" keyOf={(e) => (e.source === "admin" ? `a${e.item.id}` : e.item.key)} />
              {rowB.length > 0 && (
                <LoopRow items={rowB} renderCard={renderCard} label="Games row 2" keyOf={(e) => (e.source === "admin" ? `a${e.item.id}` : e.item.key)} />
              )}
            </div>
          ) : (
            <div className="mt-6 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center">
              <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--dim)]">
                No {platform === "ios" ? "iOS" : "Android"} games
                right now — try the other platform.
              </p>
            </div>
          )}

        </>
      )}
      {openItem && (
        <GamePopup item={openItem} onClose={() => setOpenId(null)} />
      )}
      {openFeed && (
        <FeedGamePopup
          game={openFeed}
          token={token}
          onClose={() => setOpenFeed(null)}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------- withdraw tab

function WithdrawTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const info = useQuery({
    queryKey: ["withdraw-info", token],
    queryFn: () => api.getWithdrawInfo({ token }),
  });
  const [methodId, setMethodId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [details, setDetails] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const methods = info.data?.methods ?? [];
  const selected = methods.find((m) => m.id === methodId) ?? methods[0];

  const request = useMutation({
    mutationFn: async () => {
      if (!selected) throw new Error("No payment method is available.");
      const dollars = Number.parseFloat(amount);
      if (!Number.isFinite(dollars) || dollars <= 0)
        throw new Error("Enter a valid amount.");
      return api.requestWithdrawal({
        token,
        amountCents: Math.round(dollars * 100),
        method: selected.id,
        details,
      });
    },
    onSuccess: () => {
      setSuccess("Request sent. You will receive your withdrawal within 5 days.");
      setAmount("");
      setDetails({});
      void queryClient.invalidateQueries({ queryKey: ["withdraw-info", token] });
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (error) => setFormError(error.message),
  });

  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Withdraw</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Payment methods available for your account.
        Minimum withdrawal {info.data ? fmt(info.data.minWithdrawCents) : "…"}. No fees taken by TapOne.
      </p>

      <section className="mt-5 rounded-3xl bg-[var(--pill)] p-6 ring-1 ring-[var(--border)]" aria-label="Balance">
        <p className="text-sm font-semibold text-[var(--dim)]">Available balance</p>
        <p className="mt-1 font-display text-4xl font-extrabold text-[var(--text)]">
          {info.data ? fmt(info.data.balanceCents) : "…"}
        </p>
      </section>

      <form
        className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          setFormError(null);
          setSuccess(null);
          if (!selected) {
            setFormError("No payment method is available for your account yet.");
            return;
          }
          for (const field of selected.fields) {
            if (!details[field.key]?.trim()) {
              setFormError(`Please fill in: ${field.label}.`);
              return;
            }
          }
          request.mutate();
        }}
      >
        <p className="font-display text-base font-bold">Payment method</p>
        <div className="mt-3 flex flex-wrap gap-2" role="radiogroup" aria-label="Payment method">
          {methods.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={selected?.id === m.id}
              onClick={() => {
                setMethodId(m.id);
                setDetails({});
              }}
              className={`flex items-center gap-2.5 rounded-full py-1.5 pl-1.5 pr-4 text-sm font-bold ring-1 transition ${
                selected?.id === m.id
                  ? "bg-[var(--brand)] text-white ring-[var(--brand)]"
                  : "bg-[var(--surface)] ring-[var(--border)] hover:ring-[var(--brand)]"
              }`}
            >
              <MethodLogo methodId={m.id} imageUrl={m.imageUrl} label={m.label} />
              {m.label}
            </button>
          ))}
        </div>

        {selected && (
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {selected.fields.map((field) => (
              <div key={field.key}>
                <label htmlFor={`wd-${field.key}`} className="text-sm font-semibold">
                  {field.label}
                </label>
                <input
                  id={`wd-${field.key}`}
                  value={details[field.key] ?? ""}
                  onChange={(e) =>
                    setDetails((d) => ({ ...d, [field.key]: e.target.value }))
                  }
                  autoComplete="off"
                  className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
                />
              </div>
            ))}
            <div>
              <label htmlFor="wd-amount" className="text-sm font-semibold">
                Amount (USD)
              </label>
              <input
                id="wd-amount"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                inputMode="decimal"
                placeholder="10.00"
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
              />
            </div>
          </div>
        )}

        {formError && (
          <p role="alert" className="mt-4 text-sm font-medium text-red-600 dark:text-red-400">
            {formError}
          </p>
        )}
        {success && (
          <p role="status" className="mt-4 text-sm font-medium text-[var(--brand-deep)] dark:text-[var(--brand)]">
            {success}
          </p>
        )}
        <button
          type="submit"
          disabled={request.isPending || !selected}
          className="mt-5 w-full rounded-full bg-[var(--brand)] px-6 py-3 font-display text-base font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60 sm:w-auto"
        >
          {request.isPending ? "Sending…" : "Request withdrawal"}
        </button>
      </form>

      <section className="mt-6" aria-label="My withdrawal requests">
        <h2 className="font-display text-lg font-bold">My requests</h2>
        {info.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : info.data && info.data.withdrawals.length > 0 ? (
          <ul className="mt-3 space-y-3">
            {info.data.withdrawals.map((w) => (
              <li key={w.id} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-display text-lg font-extrabold">{fmt(w.amountCents)}</span>
                  <StatusChip status={w.status} />
                </div>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-[var(--dim)]">
                  <MethodLogo
                    methodId={w.method}
                    imageUrl={methods.find((m) => m.id === w.method)?.imageUrl}
                    label={w.methodLabel}
                  />
                  <span>
                    {w.methodLabel} · Requested {fmtDateTime(w.createdAt)}
                    {w.decidedAt ? ` · Decided ${fmtDateTime(w.decidedAt)}` : ""}
                  </span>
                </p>
                {w.status === "pending" && (
                  <p className="mt-1.5 text-sm text-[var(--dim)]">
                    You will receive your withdrawal within 5 days.
                  </p>
                )}
                {w.adminNote && (
                  <p className="mt-1.5 text-sm">
                    <span className="font-semibold">Note:</span> {w.adminNote}
                  </p>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-[var(--dim)]">You have not requested a withdrawal yet.</p>
        )}
      </section>
    </div>
  );
}

// -------------------------------------------------------------- history tab

function HistoryTab({ token }: { token: string }) {
  const history = useQuery({
    queryKey: ["history", token],
    queryFn: () => api.getHistory({ token, limit: 100 }),
  });
  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">History</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">Every dollar in and out of your account.</p>
      {history.isPending ? (
        <p className="mt-6 text-sm text-[var(--dim)]">Loading…</p>
      ) : history.data && history.data.entries.length > 0 ? (
        <ul className="mt-5 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
          {history.data.entries.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-3 py-3.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{t.note || KIND_LABELS[t.kind] || t.kind}</p>
                <p className="text-xs text-[var(--dim)]">
                  {KIND_LABELS[t.kind] ?? t.kind} · {fmtDateTime(t.createdAt)}
                </p>
              </div>
              <span
                className={`font-display text-base font-bold ${
                  t.amountCents >= 0 ? "text-[var(--brand-deep)] dark:text-[var(--brand)]" : "text-[var(--dim)]"
                }`}
              >
                {t.amountCents >= 0 ? "+" : ""}
                {fmt(t.amountCents)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-6 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center text-sm text-[var(--dim)]">
          No history yet — your earnings and withdrawals will appear here.
        </div>
      )}
    </div>
  );
}

// --------------------------------------------------------------- daily contest

// $1 unlock gate, shared by the Daily Contest and the Affiliate Contest
// (owner order 2026-11-28). Shown while the viewer's LIFETIME total
// earnings are under $1.00. The unlock is permanent — lifetime earnings
// never reset — so a user who reaches $1 never sees this card again.
function ContestLockedCard({ earnedCents, contestName }: { earnedCents: number; contestName: string }) {
  const { remainingCents } = contestUnlockProgress(earnedCents);
  const pct = Math.min(100, Math.max(0, earnedCents));
  return (
    <div className="mt-5 rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
      <p className="font-display text-lg font-extrabold">Earn $1 to unlock</p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {fmt(earnedCents)} earned — {fmt(remainingCents)} left
      </p>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--border)]">
        <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
        Earn {fmt(CONTEST_UNLOCK_CENTS)} in total from offers, surveys and games to open the {contestName}. Your
        earnings count toward it no matter how long they take — a minute or ten days.
      </p>
    </div>
  );
}

function DailyContestTab({ token }: { token: string }) {
  const contest = useQuery({
    queryKey: ["daily-contest", token],
    queryFn: () => api.getDailyContest({ token }),
    // Standings move as users earn, so refresh every minute.
    refetchInterval: 60_000,
  });
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const d = contest.data;
  const endsMs = d ? new Date(d.endsAt).getTime() : 0;
  const leftMs = Math.max(0, endsMs - nowMs);
  const hh = Math.floor(leftMs / 3600000);
  const mm = Math.floor((leftMs % 3600000) / 60000);
  const ss = Math.floor((leftMs % 60000) / 1000);
  const countdown = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Daily Contest</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Top 30 by today&apos;s earnings from offers, surveys and games. Prizes are paid in full to the winners&apos;
        balances when the day ends at midnight UTC — then a new contest starts.
      </p>
      {contest.isPending ? (
        <p className="mt-6 text-sm text-[var(--dim)]">Loading…</p>
      ) : contest.isError || !d ? (
        <p className="mt-6 text-sm text-[var(--dim)]">Could not load the contest — pull to retry.</p>
      ) : !isContestUnlocked(d.myLifetimeEarnedCents) ? (
        <ContestLockedCard earnedCents={d.myLifetimeEarnedCents} contestName="Daily Contest" />
      ) : (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold break-words">{fmt(d.totalCents)}</p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Today&apos;s prize pool</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold tabular-nums break-words">{countdown}</p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Left until midnight UTC</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold break-words">
                {d.myRank ? `#${d.myRank}` : "—"}
              </p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Your rank today</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold break-words">{fmt(d.myEarnedCents)}</p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">
                Your earnings today{d.myPrizeCents > 0 ? ` · prize ${fmt(d.myPrizeCents)}` : ""}
              </p>
            </div>
          </div>

          {d.standings.length > 0 ? (
            <ul className="mt-5 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
              {d.standings.map((s) => (
                <li
                  key={s.rank}
                  className={`flex items-center gap-3 py-3 ${s.isMe ? "rounded-xl bg-[var(--brand)]/10 px-2" : ""}`}
                >
                  <span className="w-7 shrink-0 text-center font-display text-base font-extrabold">#{s.rank}</span>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--avatar)] font-display text-sm font-extrabold text-white">
                    {s.pictureUrl ? (
                      <img src={s.pictureUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      s.name.charAt(0).toUpperCase()
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">
                      {s.name}
                      {s.isMe ? " (you)" : ""}
                    </span>
                    <span className="block text-xs text-[var(--dim)]">Earned {fmt(s.earnedCents)} today</span>
                  </span>
                  <span className="shrink-0 font-display text-base font-bold text-[var(--brand-deep)]">
                    {fmt(s.prizeCents)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-6 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center text-sm text-[var(--dim)]">
              No earnings yet today — complete an offer, survey or game to join the contest.
            </div>
          )}

          {d.lastSettlement && (
            <p className="mt-5 text-xs leading-relaxed text-[var(--dim)]">
              Last settled day ({d.lastSettlement.dayKey}): {d.lastSettlement.winners} winner
              {d.lastSettlement.winners === 1 ? "" : "s"} paid {fmt(d.lastSettlement.totalPaidCents)} from a{" "}
              {fmt(d.lastSettlement.totalCents)} pool.
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------ affiliate contest

function AffiliateContestTab({ token }: { token: string }) {
  const contest = useQuery({
    queryKey: ["affiliate-contest", token],
    queryFn: () => api.getAffiliateContest({ token }),
    // Standings move as invitees take their first withdrawal, so refresh every minute.
    refetchInterval: 60_000,
  });
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const d = contest.data;
  const endsMs = d ? new Date(d.endsAt).getTime() : 0;
  const leftMs = Math.max(0, endsMs - nowMs);
  const dd = Math.floor(leftMs / 86400000);
  const hh = Math.floor((leftMs % 86400000) / 3600000);
  const mm = Math.floor((leftMs % 3600000) / 60000);
  const ss = Math.floor((leftMs % 60000) / 1000);
  const countdown = `${dd}d ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Affiliate Contest</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Top 30 by valid invites this week. An invite counts only when the friend you invited takes their first
        withdrawal — signups alone do not count. Prizes are paid in full to the winners&apos; balances when the week
        ends on Monday 00:00 UTC — then a new contest starts.
      </p>
      {contest.isPending ? (
        <p className="mt-6 text-sm text-[var(--dim)]">Loading…</p>
      ) : contest.isError || !d ? (
        <p className="mt-6 text-sm text-[var(--dim)]">Could not load the contest — pull to retry.</p>
      ) : !isContestUnlocked(d.myLifetimeEarnedCents) ? (
        <ContestLockedCard earnedCents={d.myLifetimeEarnedCents} contestName="Affiliate Contest" />
      ) : (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold break-words">{fmt(d.totalCents)}</p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">This week&apos;s prize pool</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold tabular-nums break-words">{countdown}</p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Left until Monday 00:00 UTC</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold break-words">
                {d.myRank ? `#${d.myRank}` : "—"}
              </p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Your rank this week</p>
            </div>
            <div className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold break-words">{d.myValidInvites}</p>
              <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">
                Your valid invites this week{d.myPrizeCents > 0 ? ` · prize ${fmt(d.myPrizeCents)}` : ""}
              </p>
            </div>
          </div>

          {d.standings.length > 0 ? (
            <ul className="mt-5 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
              {d.standings.map((s) => (
                <li
                  key={s.rank}
                  className={`flex items-center gap-3 py-3 ${s.isMe ? "rounded-xl bg-[var(--brand)]/10 px-2" : ""}`}
                >
                  <span className="w-7 shrink-0 text-center font-display text-base font-extrabold">#{s.rank}</span>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--avatar)] font-display text-sm font-extrabold text-white">
                    {s.pictureUrl ? (
                      <img src={s.pictureUrl} alt="" className="h-full w-full object-cover" />
                    ) : (
                      s.name.charAt(0).toUpperCase()
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">
                      {s.name}
                      {s.isMe ? " (you)" : ""}
                    </span>
                    <span className="block text-xs text-[var(--dim)]">
                      {s.validInvites} valid {s.validInvites === 1 ? "invite" : "invites"} this week
                    </span>
                  </span>
                  <span className="shrink-0 font-display text-base font-bold text-[var(--brand-deep)]">
                    {fmt(s.prizeCents)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-6 rounded-3xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-6 py-10 text-center text-sm text-[var(--dim)]">
              No valid invites yet this week — invite friends and help them take their first withdrawal to join the
              contest.
            </div>
          )}

          {d.lastSettlement && (
            <p className="mt-5 text-xs leading-relaxed text-[var(--dim)]">
              Last settled week (week of {d.lastSettlement.weekKey}): {d.lastSettlement.winners} winner
              {d.lastSettlement.winners === 1 ? "" : "s"} paid {fmt(d.lastSettlement.totalPaidCents)} from a{" "}
              {fmt(d.lastSettlement.totalCents)} pool.
            </p>
          )}
        </>
      )}
    </div>
  );
}

// --------------------------------------------------------------- level tab

function LevelCard({ token, go }: { token: string; go: (t: DashboardTab) => void }) {
  const lvl = useQuery({ queryKey: ["level", token], queryFn: () => api.getLevel({ token }) });
  const d = lvl.data;
  return (
    <button
      type="button"
      onClick={() => go("level")}
      className="mt-4 block w-full rounded-3xl bg-[var(--surface)] p-5 text-left ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
      aria-label="Your level and progress"
    >
      <span className="flex items-center justify-between gap-3">
        <span className="font-display text-base font-bold">
          ⭐ Lv.{d?.level ?? "–"}
          {d?.title && <span className="ml-2 text-sm font-semibold text-[var(--brand-deep)]">{d.title}</span>}
        </span>
        <span className="text-sm font-bold text-[var(--brand-deep)]">Privileges →</span>
      </span>
      <span className="mt-3 block h-3 overflow-hidden rounded-full bg-[var(--surface-2)]">
        <span className="block h-full rounded-full bg-[var(--brand)]" style={{ width: `${d?.progressPct ?? 0}%` }} />
      </span>
      <span className="mt-2 block text-xs font-semibold text-[var(--dim)]">
        {d
          ? d.nextTitle
            ? `${fmt(d.totalEarnedCents)} earned · Progress to ${d.nextTitle.name} — ${d.progressPct}%`
            : `${fmt(d.totalEarnedCents)} earned · Highest title reached`
          : "Loading your progress…"}
      </span>
    </button>
  );
}

function LevelTab({ token, go }: { token: string; go: (t: DashboardTab) => void }) {
  void go;
  const lvl = useQuery({ queryKey: ["level", token], queryFn: () => api.getLevel({ token }) });
  const d = lvl.data;
  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Level &amp; Privileges</h1>
      <p className="mt-1 max-w-xl text-sm leading-relaxed text-[var(--dim)]">
        Every $1 you earn raises you one level. The moment you reach a new
        title, its one-time Level Reward is credited to your balance
        automatically
        {d && d.titles.length > 0
          ? ` — ${fmt(d.titles.reduce((s, t) => s + t.rewardCents, 0))} in total across all ${d.titles.length} titles`
          : ""}
        {" "}— and it is saved in your history, not just shown here.
      </p>
      <section className="mt-5 rounded-3xl bg-[var(--pill)] p-6 ring-1 ring-[var(--border)]" aria-label="Your level">
        <p className="text-sm font-semibold text-[var(--dim)]">Your level</p>
        <p className="mt-1 font-display text-5xl font-extrabold text-[var(--text)]">
          {d ? `Lv.${d.level}` : "…"}
          {d?.title && (
            <span className="ml-3 align-middle font-display text-xl font-extrabold text-[var(--brand-deep)]">
              {d.title}
            </span>
          )}
        </p>
        <div className="mt-4 h-3.5 overflow-hidden rounded-full bg-white">
          <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${d?.progressPct ?? 0}%` }} />
        </div>
        <p className="mt-2 text-sm font-semibold text-[var(--dim)]">
          {d
            ? d.nextTitle
              ? `Progress to ${d.nextTitle.name} — ${d.progressPct}% · ${fmt(d.totalEarnedCents)} earned in total`
              : `${fmt(d.totalEarnedCents)} earned in total · Master title reached`
            : "Loading…"}
        </p>
        <p className="mt-3 inline-block rounded-full bg-[var(--surface)] px-3.5 py-1.5 text-sm font-bold ring-1 ring-[var(--border)]">
          {d?.nextTitle
            ? `Next reward: ${fmt(d.nextTitle.rewardCents)} when you reach ${d.nextTitle.name} (Level ${d.nextTitle.level.toLocaleString()})`
            : d
              ? `Every title reward collected — ${fmt(d.titles.reduce((s, t) => s + t.rewardCents, 0))} in total`
              : "Loading your rewards…"}
        </p>
      </section>

      <section className="mt-6" aria-label="Titles">
        <h2 className="font-display text-lg font-bold">Titles &amp; Level Rewards</h2>
        <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
          {(d?.titles ?? []).map((title) => (
            <li key={title.name} className="flex items-center gap-3 py-3">
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-display text-sm font-extrabold ${title.reached ? "bg-[var(--brand)] text-white" : "bg-[var(--surface-2)] text-[var(--dim)]"}`}>
                {title.name.charAt(0)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold">{title.name}</span>
                <span className="block text-xs text-[var(--dim)]">
                  Unlocks at Level {title.level.toLocaleString()} · One-time reward {fmt(title.rewardCents)}
                </span>
              </span>
              <span className="shrink-0 font-display text-base font-extrabold text-[var(--brand-deep)]">
                {fmt(title.rewardCents)}
              </span>
              {title.current ? (
                <span className="rounded-full bg-[var(--pill)] px-2.5 py-1 text-xs font-bold text-[var(--brand-deep)] ring-1 ring-[var(--border)]">Your title</span>
              ) : title.reached ? (
                <span className="text-sm font-bold text-[var(--brand-deep)]">✓ Paid</span>
              ) : null}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
          Each title pays its reward once, the moment you reach it — every
          user, automatically, no claiming needed.
          {d && d.titles.length > 0
            ? ` Together the ${d.titles.length} titles pay ${fmt(d.titles.reduce((s, t) => s + t.rewardCents, 0))}.`
            : ""}
          {" "}Chargebacks can reduce your level and title, but a reward
          already paid is never taken back.
        </p>
      </section>

      <section className="mt-6" aria-label="Level reward history">
        <h2 className="font-display text-lg font-bold">Level Rewards you received</h2>
        {lvl.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : d && d.rewardHistory.length > 0 ? (
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
            {d.rewardHistory.map((h) => (
              <li key={h.id} className="flex items-center justify-between gap-3 py-3">
                <span>
                  <span className="block text-sm font-semibold">{h.note}</span>
                  <span className="block text-xs text-[var(--dim)]">{fmtDateTime(h.createdAt)}</span>
                </span>
                <span className="font-display text-base font-bold text-[var(--brand)]">+{fmt(h.amountCents)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">
            {(() => {
              const first = d?.titles.find((t) => t.rewardCents > 0);
              return first
                ? `No Level Rewards yet — your first one, ${fmt(first.rewardCents)}, is credited the moment you reach ${first.name} at Level ${first.level.toLocaleString()}.`
                : "No Level Rewards yet — rewards are credited the moment you reach a title.";
            })()}
          </p>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------ affiliate tab

function AffiliateTab({ token }: { token: string }) {
  const aff = useQuery({
    queryKey: ["affiliate", token],
    queryFn: () => api.getAffiliate({ token }),
  });
  const [copied, setCopied] = useState(false);
  const link = aff.data ? `https://www.tapone.store/?r=${aff.data.referralCode}` : "";
  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Affiliate</h1>
      <p className="mt-1 max-w-xl text-sm leading-relaxed text-[var(--dim)]">
        Invite friends with your link. When someone you invite takes their first withdrawal (minimum $5), you earn{" "}
        <strong className="text-[var(--text)]">{aff.data?.firstWithdrawalPct ?? 8}% of that withdrawal</strong> — once
        per friend. After that, you earn{" "}
        <strong className="text-[var(--text)]">{aff.data?.lifetimePct ?? 5}% of every withdrawal they take</strong> —
        for life, paid in dollars.
      </p>

      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="Referral link">
        <p className="text-sm font-semibold text-[var(--dim)]">Your referral link</p>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <code className="flex-1 truncate rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm font-semibold">
            {link || "Loading…"}
          </code>
          <button
            type="button"
            disabled={!link}
            onClick={() => {
              void navigator.clipboard?.writeText(link).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              });
            }}
            className="rounded-full bg-[var(--brand)] px-5 py-3 text-sm font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {copied ? "Copied!" : "Copy link"}
          </button>
        </div>
        <p className="mt-3 text-sm text-[var(--dim)]">
          Your code: <span className="font-display font-bold text-[var(--text)]">{aff.data?.referralCode ?? "…"}</span>
        </p>
      </section>

      <section className="mt-4 grid grid-cols-2 gap-3" aria-label="Affiliate stats">
        <div className="rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
          <p className="font-display text-2xl font-extrabold">{aff.data?.referrals.length ?? "–"}</p>
          <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Total referrals</p>
        </div>
        <div className="rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
          <p className="font-display text-2xl font-extrabold">
            {aff.data ? fmt(aff.data.totalCommissionCents) : "–"}
          </p>
          <p className="mt-0.5 text-xs font-semibold text-[var(--dim)]">Lifetime commission earned</p>
        </div>
      </section>

      <section className="mt-6" aria-label="My referrals">
        <h2 className="font-display text-lg font-bold">My referrals</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Everyone who signed up with your link — every signup, what each
          of them has earned, and the commission they made for you.
        </p>
        {aff.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : aff.data && aff.data.referrals.length > 0 ? (
          <div className="mt-3 overflow-hidden rounded-2xl bg-[var(--surface)] ring-1 ring-[var(--border)]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--border)] text-left text-xs text-[var(--dim)]">
                  <th scope="col" className="px-3 py-3 font-bold sm:px-4">Name</th>
                  <th scope="col" className="px-2 py-3 font-bold">Joined</th>
                  <th scope="col" className="px-2 py-3 text-right font-bold">They earned</th>
                  <th scope="col" className="px-3 py-3 text-right font-bold sm:px-4">Your commission</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {aff.data.referrals.map((r, i) => (
                  <tr key={i}>
                    <td className="break-words px-3 py-3 font-semibold sm:px-4">
                      {r.name}
                      <span className="block text-xs font-normal text-[var(--dim)]">
                        First withdrawal: {r.firstWithdrawalDone ? "Done ✓" : "Pending"}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-3 text-xs text-[var(--dim)]">{fmtDate(r.joinedAt)}</td>
                    <td className="px-2 py-3 text-right font-semibold">{fmt(r.totalEarnedCents)}</td>
                    <td className="px-3 py-3 text-right font-display font-bold text-[var(--brand-deep)] dark:text-[var(--brand)] sm:px-4">
                      +{fmt(r.earnedForYouCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-[var(--border)] bg-[var(--surface-2)] font-bold">
                  <td className="px-3 py-3 sm:px-4" colSpan={2}>
                    Total · {aff.data.referrals.length}{" "}
                    {aff.data.referrals.length === 1 ? "referral" : "referrals"}
                  </td>
                  <td className="px-2 py-3 text-right">
                    {fmt(aff.data.referrals.reduce((s, r) => s + r.totalEarnedCents, 0))}
                  </td>
                  <td className="px-3 py-3 text-right sm:px-4">
                    +{fmt(aff.data.referrals.reduce((s, r) => s + r.earnedForYouCents, 0))}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        ) : (
          <p className="mt-3 text-sm text-[var(--dim)]">
            No referrals yet. Share your link and start earning commission.
          </p>
        )}
      </section>
    </div>
  );
}

// -------------------------------------------------------------- profile tab

function ProfileTab({
  token,
  user,
  go,
  onSignOut,
}: {
  token: string;
  user: User;
  go: (t: DashboardTab) => void;
  onSignOut: () => void;
}) {
  const queryClient = useQueryClient();
  const lvl = useQuery({ queryKey: ["level", token], queryFn: () => api.getLevel({ token }) });
  const stats = useQuery({ queryKey: ["my-stats", token], queryFn: () => api.getMyStats({ token }) });
  const [uploadError, setUploadError] = useState<string | null>(null);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const firstName = user.name.split(" ")[0] ?? user.name;

  const upload = useMutation({
    mutationFn: async (file: File) => {
      const { dataBase64, mimeType } = await fileToBase64(file);
      return api.updateProfilePicture({ token, dataBase64, mimeType });
    },
    onSuccess: () => {
      setUploadError(null);
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (e) => setUploadError(e.message),
  });
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const saveName = useMutation({
    mutationFn: async () => {
      const name = nameDraft.trim();
      if (!name) throw new Error("Type a username.");
      return api.updateDisplayName({ token, name });
    },
    onSuccess: () => {
      setNameError(null);
      setEditingName(false);
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (e) => setNameError(e.message),
  });
  const [tokenCopied, setTokenCopied] = useState(false);
  // Profile shows NO IP address, NO country and NO login method —
  // IP and country are admin-only (never even sent to this client).
  // The Offer Token IS shown: it is this user's own unique token —
  // every TapOne user has a different one.
  const rows: [string, string][] = [
    ["Email", user.email],
    ["Offer Token", user.offerToken],
    ["Member since", fmtDate(user.createdAt)],
  ];
  const d = lvl.data;
  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Profile</h1>
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <div className="flex flex-wrap items-center gap-4">
          {user.pictureUrl ? (
            <img src={user.pictureUrl} alt="" className="h-16 w-16 rounded-full object-cover" />
          ) : (
            <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--avatar)] font-display text-2xl font-extrabold text-white">
              {user.name.charAt(0).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <p className="font-display text-xl font-bold">
              {greeting}, {firstName}
            </p>
            <p className="text-sm text-[var(--dim)]">{user.email}</p>
            <label className="mt-2 inline-block cursor-pointer rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]">
              {upload.isPending ? "Uploading…" : "Choose File"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                aria-label="Choose a new profile picture"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) upload.mutate(f);
                  e.target.value = "";
                }}
              />
            </label>
            {uploadError && (
              <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{uploadError}</p>
            )}
          </div>
        </div>

        <div className="mt-6 rounded-2xl bg-[var(--surface-2)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[var(--dim)]">Username</p>
              <p className="mt-0.5 truncate font-display text-base font-bold">{user.name}</p>
            </div>
            {!editingName &&
              (user.nameChangesLeft > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setNameDraft(user.name);
                    setNameError(null);
                    setEditingName(true);
                  }}
                  className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-bold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
                >
                  Change username
                </button>
              ) : (
                <span className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-bold text-[var(--dim)] ring-1 ring-[var(--border)]">
                  Username locked
                </span>
              ))}
          </div>
          {editingName && (
            <form
              className="mt-3"
              onSubmit={(e) => {
                e.preventDefault();
                setNameError(null);
                if (!nameDraft.trim()) {
                  setNameError("Type a username.");
                  return;
                }
                saveName.mutate();
              }}
            >
              <label htmlFor="profile-display-name" className="sr-only">Username</label>
              <input
                id="profile-display-name"
                {...FIELDS.updateDisplayName.name}
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                autoComplete="off"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
                placeholder="Your username"
              />
              {nameError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{nameError}</p>
              )}
              <div className="mt-3 flex gap-2">
                <button
                  type="submit"
                  disabled={saveName.isPending}
                  className="rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                >
                  {saveName.isPending ? "Saving…" : "Save username"}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingName(false)}
                  className="rounded-full bg-[var(--surface)] px-5 py-2 text-sm font-bold ring-1 ring-[var(--border)]"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            This is the username shown to your referrals.
            Your email address stays the same. You can change your username
            3 times in total —{" "}
            <strong className="text-[var(--text)]">
              {user.nameChangesLeft}{" "}
              {user.nameChangesLeft === 1 ? "change" : "changes"} left
            </strong>
            {user.nameChangesLeft === 0
              ? ", so your username is now locked."
              : "."}
          </p>
        </div>

        <div className="mt-4 rounded-2xl bg-[var(--surface-2)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-display text-base font-bold">
              Lv.{d?.level ?? user.level}
              {d?.title && <span className="ml-2 text-[var(--brand-deep)]">{d.title}</span>}
            </p>
            <button
              type="button"
              onClick={() => go("level")}
              className="text-sm font-bold text-[var(--brand-deep)]"
            >
              Privilege →
            </button>
          </div>
          <div className="mt-3 h-3 overflow-hidden rounded-full bg-[var(--surface)]">
            <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${d?.progressPct ?? 0}%` }} />
          </div>
          <p className="mt-1.5 text-xs font-semibold text-[var(--dim)]">
            {d?.nextTitle
              ? `Progress to ${d.nextTitle.name} — ${d.progressPct}%`
              : "Highest title reached"}
          </p>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl bg-[var(--pill)] p-4 ring-1 ring-[var(--border)]">
            <p className="text-xs font-semibold text-[var(--dim)]">Main Balance</p>
            <p className="mt-1 font-display text-2xl font-extrabold">{fmt(user.balanceCents)}</p>
            <button
              type="button"
              onClick={() => go("withdraw")}
              className="mt-2 rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-bold text-white transition hover:bg-[var(--brand-deep)]"
            >
              Cashout
            </button>
          </div>
          <div className="rounded-2xl bg-[var(--surface-2)] p-4 ring-1 ring-[var(--border)]">
            <p className="text-xs font-semibold text-[var(--dim)]">Total Cashout</p>
            <p className="mt-1 font-display text-2xl font-extrabold">
              {stats.data ? fmt(stats.data.totalCashoutCents) : "…"}
            </p>
            <button
              type="button"
              onClick={() => go("history")}
              className="mt-2 rounded-full bg-[var(--surface)] px-5 py-2 text-sm font-bold ring-1 ring-[var(--border)]"
            >
              History
            </button>
          </div>
        </div>

        <dl className="mt-6 divide-y divide-[var(--border)]">
          {rows.map(([label, value]) => (
            <div key={label} className="flex items-center justify-between gap-4 py-3">
              <dt className="text-sm font-semibold text-[var(--dim)]">{label}</dt>
              <dd className="text-right font-display text-sm font-bold">
                {label === "Offer Token" ? (
                  <span className="flex items-center justify-end gap-2">
                    <span className="break-all">{value}</span>
                    <button
                      type="button"
                      aria-label="Copy your Offer Token"
                      onClick={() => {
                        void navigator.clipboard?.writeText(value).then(() => {
                          setTokenCopied(true);
                          window.setTimeout(() => setTokenCopied(false), 2000);
                        });
                      }}
                      className="shrink-0 rounded-full bg-[var(--pill)] px-3 py-1.5 font-sans text-xs font-bold text-[var(--brand-deep)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
                    >
                      {tokenCopied ? "Copied!" : "Copy"}
                    </button>
                  </span>
                ) : (
                  value
                )}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 rounded-xl bg-[var(--surface-2)] px-4 py-3 text-xs leading-relaxed text-[var(--dim)]">
          Your Offer Token is unique to your account — every TapOne user
          has a different one. Offers, surveys, games and payment methods
          are matched to your account automatically.
        </p>
      </section>

      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="Settings">
        <h2 className="font-display text-lg font-bold">Settings</h2>
        <div className="mt-3 divide-y divide-[var(--border)]">
          <div className="flex items-center justify-between gap-4 py-3">
            <span>
              <span className="block text-sm font-bold">Wallet</span>
              <span className="block text-xs text-[var(--dim)]">Your balance and cashout methods</span>
            </span>
            <button
              type="button"
              onClick={() => go("withdraw")}
              className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold ring-1 ring-[var(--border)]"
            >
              Open
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="mt-5 flex items-center gap-2 rounded-full bg-red-500/10 px-5 py-2.5 text-sm font-bold text-red-600 dark:text-red-400"
        >
          {Icons.logout("h-4 w-4")} Sign out
        </button>
      </section>
    </div>
  );
}

// ------------------------------------------------------------ redeem tab
//
// Redeem Code (replaces Contact Us, owner order 2026-11-27): the
// owner's social channels, read live from the admin Social Links
// settings (getPublicHome) — only the links the owner switched ON in
// Admin show here, each WITH its logo image. Below them, the code
// box: the user types a code the owner shared on those channels and
// its full amount lands in their balance at once. Only Facebook is
// switched on by default; the owner adds or shows the rest himself.
const REDEEM_BLURBS: Record<string, string> = {
  youtube: "Watch our videos and updates",
  tiktok: "Short videos and announcements",
  facebook: "Follow our page and message us",
  twitter: "Follow us on X (Twitter)",
  instagram: "Photos and updates",
  discord: "Join our community",
  telegram: "Announcements and updates",
};

// Trustpilot review page for TapOne — owner-verified 2026-11-29 by
// opening the link: "Tapone Reviews | Be the first to review
// tapone.store", 0 reviews yet. Clean link on purpose: the link the
// owner sent carried long _gl/_ga tracking parameters, which are
// stripped here. The Trustpilot task below opens this page.
const TRUSTPILOT_REVIEW_URL = "https://www.trustpilot.com/review/tapone.store";

// A link's logo image, with a first-letter fallback when the image
// link is empty or fails to load — a card never shows a broken image.
function SocialLogo({ imageUrl, label }: { imageUrl: string; label: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !imageUrl) {
    return (
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] font-display text-lg font-extrabold text-[var(--brand)] ring-1 ring-[var(--border)]">
        {label.slice(0, 1).toUpperCase()}
      </span>
    );
  }
  return (
    <img
      src={imageUrl}
      alt=""
      className="h-11 w-11 shrink-0 rounded-full bg-white object-contain p-1.5 ring-1 ring-[var(--border)]"
      onError={() => setFailed(true)}
    />
  );
}

// Small brand mark for the one-time reward task cards (fix round 1,
// 2026-11-28): the Facebook card reuses the owner's own Facebook
// logo image from the social link (the same picture as the top
// card), the Trustpilot card uses a small green star (Trustpilot's
// mark). Both are SMALL icons next to the title — never a second
// big Facebook logo card/button (owner order).
function TaskBrandIcon({
  kind,
  imageUrl,
}: {
  kind: "facebook" | "trustpilot";
  imageUrl?: string;
}) {
  if (kind === "facebook") {
    if (imageUrl) {
      return (
        <img
          src={imageUrl}
          alt=""
          aria-hidden="true"
          className="h-6 w-6 shrink-0 rounded-full bg-white object-contain p-0.5 ring-1 ring-[var(--border)]"
        />
      );
    }
    return (
      <span
        aria-hidden="true"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#1877f2] font-display text-sm font-extrabold text-white"
      >
        f
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#00b67a]"
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4 fill-white">
        <path d="M12 2.5l2.95 6.3 6.9.8-5.1 4.7 1.35 6.8L12 17.9l-6.1 3.2 1.35-6.8-5.1-4.7 6.9-.8L12 2.5z" />
      </svg>
    </span>
  );
}

function RedeemTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const home = useQuery({
    queryKey: ["public-home"],
    queryFn: () => api.getPublicHome({}),
  });
  // Only the links the owner switched ON in Admin → Settings show
  // here. The public footer is different: it lists every link that
  // has a URL, as before.
  const links = (home.data?.socialLinks ?? []).filter(
    (s) => s.active === 1 && s.url !== "",
  );
  const [code, setCode] = useState("");
  const [redeemed, setRedeemed] = useState<{ code: string; amountCents: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const redeem = useMutation({
    mutationFn: async () => api.redeemCode({ token, code: code.trim() }),
    onSuccess: (r) => {
      setRedeemed({ code: r.code, amountCents: r.amountCents });
      setError(null);
      setCode("");
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
      void queryClient.invalidateQueries({ queryKey: ["history", token] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard", token] });
    },
    onError: (e) => {
      setRedeemed(null);
      setError(e.message);
    },
  });

  // One-time proof rewards (owner order 2026-11-28) — two tasks below
  // the code box. Each is once per user: an Approved task disappears
  // from this section forever; a Pending task shows as Pending and
  // cannot be re-sent; a Rejected task shows again and may be sent
  // again. The top Facebook social card and the code box above are
  // NOT part of this: they stay exactly as-is, always visible.
  // Each task title carries ONE small brand icon (fix round 1) — a
  // second big Facebook logo card would still look bad, so there
  // is none.
  const proofs = useQuery({
    queryKey: ["proof-rewards", token],
    queryFn: () => api.getProofRewards({ token }),
  });
  const facebookUrl = links.find((l) => l.platform === "facebook")?.url ?? "";
  const facebookImageUrl =
    links.find((l) => l.platform === "facebook")?.imageUrl ?? "";
  const [fbUsername, setFbUsername] = useState("");
  const [fbImage, setFbImage] = useState<{
    fileName: string;
    preview: string;
    dataBase64: string;
    mimeType: string;
  } | null>(null);
  const [tpImage, setTpImage] = useState<{
    fileName: string;
    preview: string;
    dataBase64: string;
    mimeType: string;
  } | null>(null);
  const [proofError, setProofError] = useState<string | null>(null);
  const [proofSent, setProofSent] = useState<string | null>(null);

  const pickProofImage = async (
    kind: "facebook_follow" | "trustpilot_review",
    file: File | undefined,
  ) => {
    setProofError(null);
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setProofError("Please choose a PNG, JPG or WebP image.");
      return;
    }
    if (file.size > 2_200_000) {
      setProofError("That image is too large — please pick one under 2 MB.");
      return;
    }
    const { dataBase64, mimeType } = await fileToBase64(file);
    const shot = {
      fileName: file.name,
      preview: URL.createObjectURL(file),
      dataBase64,
      mimeType,
    };
    if (kind === "facebook_follow") setFbImage(shot);
    else setTpImage(shot);
  };

  const submitProof = useMutation({
    mutationFn: async (kind: "facebook_follow" | "trustpilot_review") => {
      const image = kind === "facebook_follow" ? fbImage : tpImage;
      if (!image) throw new Error("Attach a screenshot first.");
      if (kind === "facebook_follow" && !fbUsername.trim()) {
        throw new Error("Enter your Facebook username first.");
      }
      return api.submitProofReward({
        token,
        kind,
        ...(kind === "facebook_follow" ? { username: fbUsername.trim() } : {}),
        imageDataBase64: image.dataBase64,
        imageMimeType: image.mimeType,
      });
    },
    onSuccess: (_r, kind) => {
      if (kind === "facebook_follow") {
        setFbUsername("");
        setFbImage(null);
      } else {
        setTpImage(null);
      }
      setProofError(null);
      setProofSent(
        kind === "facebook_follow"
          ? "Facebook proof sent — waiting for review."
          : "Trustpilot proof sent — waiting for review.",
      );
      void queryClient.invalidateQueries({ queryKey: ["proof-rewards", token] });
    },
    onError: (e) => {
      setProofSent(null);
      setProofError(e.message);
    },
  });

  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Redeem Code</h1>
      <p className="mt-1 max-w-xl text-sm leading-relaxed text-[var(--dim)]">
        Daily redeem codes are shared on our social channels — join them so
        you never miss a code. Enter a code below and its full reward goes
        straight into your balance. For account questions, you can also use
        Help.
      </p>
      {links.length > 0 && (
        <section className="mt-5 grid gap-3 sm:grid-cols-2" aria-label="Redeem codes on social media">
          {links.map((link) => (
            <a
              key={link.platform}
              href={link.url}
              target="_blank"
              rel="noreferrer"
              aria-label={`Follow TapOne on ${link.label} (opens in a new tab)`}
              className="flex items-center gap-3 rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
            >
              <SocialLogo imageUrl={link.imageUrl} label={link.label} />
              <span className="min-w-0 flex-1">
                <span className="block font-display text-base font-bold">{link.label}</span>
                <span className="mt-0.5 block text-sm text-[var(--dim)]">
                  {REDEEM_BLURBS[link.platform] ?? "Follow us"}
                </span>
              </span>
              <span className="shrink-0 rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-bold text-white">
                Open
              </span>
            </a>
          ))}
        </section>
      )}
      <section
        className="mt-5 rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
        aria-label="Redeem a code"
      >
        <h2 className="font-display text-lg font-bold">Enter your code</h2>
        <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
          Type the code exactly as it was shared — for example TAPONE10.
        </p>
        <form
          className="mt-3 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setRedeemed(null);
            if (!code.trim()) {
              setError("Enter a code first.");
              return;
            }
            redeem.mutate();
          }}
        >
          <input
            {...FIELDS.redeemCode.code}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="e.g. TAPONE10"
            autoCapitalize="characters"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm font-bold uppercase outline-none focus:border-[var(--brand)]"
          />
          <button
            type="submit"
            disabled={redeem.isPending}
            className="shrink-0 rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {redeem.isPending ? "Redeeming…" : "Redeem"}
          </button>
        </form>
        {redeemed && (
          <p role="status" className="mt-3 text-sm font-bold text-[var(--brand-deep)] dark:text-[var(--brand)]">
            Redeemed! {fmt(redeemed.amountCents)} from code {redeemed.code} was
            added to your balance.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
      </section>

      {/* One-time rewards — below the code box. One SMALL brand
          icon per task title (fix round 1) — no second big
          Facebook logo card (owner order). The top Facebook social
          card and the code box above stay untouched. A task whose
          proof was Approved never renders again for that user; a
          Pending task renders as Pending with no form; a Rejected
          task renders again so the user can send a new proof. */}
      {proofs.data &&
        (proofs.data.facebook !== "approved" ||
          proofs.data.trustpilot !== "approved") && (
          <section
            className="mt-5 rounded-2xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
            aria-label="One-time rewards"
          >
            <h2 className="font-display text-lg font-bold">One-time rewards</h2>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              Complete a task once and get its reward in your balance after
              the TapOne team checks your screenshot. Each task pays only once
              per user, and it disappears here once it is approved.
            </p>

            {proofs.data.facebook !== "approved" && (
              <div className="mt-4 border-t border-[var(--border)] pt-4">
                <p className="flex items-center gap-2 font-display text-base font-bold">
                  <TaskBrandIcon kind="facebook" imageUrl={facebookImageUrl} />
                  <span>
                    Follow us on Facebook — Get {fmt(proofs.data.facebookAmountCents)}
                  </span>
                </p>
                <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                  {facebookUrl ? (
                    <>
                      <a
                        href={facebookUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="font-bold text-[var(--brand-deep)] underline dark:text-[var(--brand)]"
                      >
                        Open our Facebook Page
                      </a>{" "}
                      and follow it, then send your Facebook username and a
                      screenshot as proof.
                    </>
                  ) : (
                    "Follow our Facebook Page, then send your Facebook username and a screenshot as proof."
                  )}
                </p>
                {proofs.data.facebook === "pending" ? (
                  <p role="status" className="mt-2 text-sm font-bold text-[var(--brand-deep)] dark:text-[var(--brand)]">
                    Pending review — your proof is waiting for review.
                  </p>
                ) : (
                  <form
                    className="mt-3 space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setProofError(null);
                      setProofSent(null);
                      submitProof.mutate("facebook_follow");
                    }}
                  >
                    {proofs.data.facebook === "rejected" && (
                      <p className="text-sm text-[var(--dim)]">
                        Your last proof was not accepted — you can send a new one.
                      </p>
                    )}
                    <input
                      value={fbUsername}
                      onChange={(e) => setFbUsername(e.target.value)}
                      placeholder="Your Facebook username"
                      maxLength={120}
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
                    />
                    <label className="inline-block cursor-pointer rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]">
                      {fbImage ? fbImage.fileName : "Choose screenshot"}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        onChange={(e) => void pickProofImage("facebook_follow", e.target.files?.[0])}
                      />
                    </label>
                    {fbImage && (
                      <img
                        src={fbImage.preview}
                        alt="Facebook follow proof"
                        className="mt-1 max-h-40 rounded-xl object-contain ring-1 ring-[var(--border)]"
                      />
                    )}
                    <div>
                      <button
                        type="submit"
                        disabled={submitProof.isPending}
                        className="rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                      >
                        {submitProof.isPending ? "Sending…" : "Send proof"}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {proofs.data.trustpilot !== "approved" && (
              <div className="mt-4 border-t border-[var(--border)] pt-4">
                <p className="flex items-center gap-2 font-display text-base font-bold">
                  <TaskBrandIcon kind="trustpilot" />
                  <span>
                    Review us on Trustpilot — Get {fmt(proofs.data.trustpilotAmountCents)}
                  </span>
                </p>
                <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                  <a
                    href={TRUSTPILOT_REVIEW_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="font-bold text-[var(--brand-deep)] underline dark:text-[var(--brand)]"
                  >
                    Open our Trustpilot page
                  </a>{" "}
                  and write a review, then send a screenshot of it as proof.
                  No username needed — just the screenshot.
                </p>
                {proofs.data.trustpilot === "pending" ? (
                  <p role="status" className="mt-2 text-sm font-bold text-[var(--brand-deep)] dark:text-[var(--brand)]">
                    Pending review — your proof is waiting for review.
                  </p>
                ) : (
                  <form
                    className="mt-3 space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      setProofError(null);
                      setProofSent(null);
                      submitProof.mutate("trustpilot_review");
                    }}
                  >
                    {proofs.data.trustpilot === "rejected" && (
                      <p className="text-sm text-[var(--dim)]">
                        Your last proof was not accepted — you can send a new one.
                      </p>
                    )}
                    <label className="inline-block cursor-pointer rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]">
                      {tpImage ? tpImage.fileName : "Choose screenshot"}
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        onChange={(e) => void pickProofImage("trustpilot_review", e.target.files?.[0])}
                      />
                    </label>
                    {tpImage && (
                      <img
                        src={tpImage.preview}
                        alt="Trustpilot review proof"
                        className="mt-1 max-h-40 rounded-xl object-contain ring-1 ring-[var(--border)]"
                      />
                    )}
                    <div>
                      <button
                        type="submit"
                        disabled={submitProof.isPending}
                        className="rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                      >
                        {submitProof.isPending ? "Sending…" : "Send proof"}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {proofError && (
              <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
                {proofError}
              </p>
            )}
            {proofSent && (
              <p role="status" className="mt-3 text-sm font-medium text-[var(--brand-deep)] dark:text-[var(--brand)]">
                {proofSent}
              </p>
            )}
          </section>
        )}
    </div>
  );
}

// ------------------------------------------------- notification bell
//
// Owner broadcasts (announcements + events) land here for every user:
// the bell sits next to Balance, shows the unread count, and opens the
// list. Read rules (owner order 2026-11-28, verified in code, fix
// round 1 only finished the missing parts — see below):
// - Every notification STAYS in the list until marked read; nothing
//   disappears when it is read, it just loses the NEW badge and the
//   highlight. Read state lives in announcement_reads (one row per
//   user per announcement, written onConflictDoNothing), so a read
//   notification never comes back as unread on reload.
// - "Mark all as read" is ALWAYS visible in the panel (disabled
//   when nothing is unread) and marks every listed item read at
//   once; the badge clears but the items stay listed.
// - Opening one item marks that one read. One announcement row is
//   one list entry — the list is deduped by id here as well, so a
//   notification can never appear twice.

function NotificationBell({
  token,
  onOpenTab,
}: {
  token: string;
  // Deep-link: when a notification carries a target tab, tapping it
  // opens that section directly (owner order 2026-11-28) — the proof
  // invite opens Redeem Code ("contact"), a withdraw approve/reject
  // opens Withdraw ("withdraw"). The Dashboard passes `pick`, which
  // also respects Site Controls (a hidden section cannot be opened).
  onOpenTab?: (tab: DashboardTab) => void;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const list = useQuery({
    queryKey: ["announcements", token],
    queryFn: () => api.getAnnouncements({ token }),
  });
  const unread = list.data?.unreadCount ?? 0;

  // One row, one entry: the server returns one row per announcement
  // id, but the list is deduped here too, so a notification can
  // never appear twice in the bell (owner order 2026-11-28).
  const seenIds = new Set<number>();
  const items = (list.data?.announcements ?? []).filter((a) => {
    if (seenIds.has(a.id)) return false;
    seenIds.add(a.id);
    return true;
  });

  const mark = useMutation({
    mutationFn: async (announcementId?: number) =>
      api.markAnnouncementsRead({ token, announcementId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["announcements", token] });
    },
  });

  return (
    <span className="relative">
      <button
        type="button"
        aria-label={`Notifications${unread > 0 ? `, ${unread} unread` : ""}`}
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="relative flex h-10 w-10 items-center justify-center rounded-full bg-[var(--pill)] text-[var(--text)] ring-1 ring-[var(--border)]"
      >
        {Icons.bell("h-5 w-5")}
        {unread > 0 && (
          <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-bold text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close notifications"
            className="fixed inset-0 z-10 cursor-default"
            onClick={() => setOpen(false)}
          />
          <span className="absolute right-0 z-20 mt-2 block w-80 max-w-[85vw] overflow-hidden rounded-2xl bg-[var(--surface)] text-left shadow-xl ring-1 ring-[var(--border)]">
            <span className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
              <span className="font-display text-sm font-bold">Notifications</span>
              {/* Always visible (fix round 1): it used to render only
                  while unread > 0. Disabled when nothing is unread —
                  tapping it marks every listed item read at once, the
                  badge clears, and the items STAY in the list. */}
              <button
                type="button"
                disabled={mark.isPending || unread === 0}
                onClick={() => mark.mutate(undefined)}
                className="text-xs font-bold text-[var(--brand-deep)] disabled:opacity-40"
              >
                Mark all as read
              </button>
            </span>
            <span className="block max-h-96 overflow-y-auto">
              {list.isPending ? (
                <span className="block px-4 py-6 text-center text-sm text-[var(--dim)]">Loading…</span>
              ) : items.length > 0 ? (
                items.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      if (!a.read) mark.mutate(a.id);
                      // Deep-link: a notification with a target opens
                      // that section directly and closes the bell; one
                      // without a target only marks itself read, as
                      // before. The target is validated against the
                      // known tabs, so a stale value can never open
                      // anything strange.
                      if (a.target && onOpenTab && TABS.some((t) => t.id === a.target)) {
                        setOpen(false);
                        onOpenTab(a.target as DashboardTab);
                      }
                    }}
                    className={`block w-full border-b border-[var(--border)] px-4 py-3 text-left last:border-b-0 ${
                      a.read ? "" : "bg-[var(--pill)]"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide ${
                          a.kind === "event" || a.kind === "contest"
                            ? "bg-[var(--gold)] text-[var(--ink)]"
                            : a.kind === "withdrawal" || a.kind === "help"
                              ? "bg-[var(--brand)]/15 text-[var(--brand-deep)] dark:text-[var(--brand)]"
                              : "bg-[var(--surface-2)] text-[var(--dim)]"
                        }`}
                      >
                        {a.kind === "event"
                          ? "Event"
                          : a.kind === "withdrawal"
                            ? "Withdrawal"
                            : a.kind === "contest"
                              ? "Contest"
                              : a.kind === "help"
                                ? "Help"
                                : "Announcement"}
                      </span>
                      {!a.read && (
                        <span className="rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white">
                          NEW
                        </span>
                      )}
                      <span className="ml-auto shrink-0 text-[11px] text-[var(--dim)]">
                        {fmtDate(a.createdAt)}
                      </span>
                    </span>
                    <span className="mt-1 flex items-start gap-1.5 text-sm font-bold">
                      {/* Gift icon, fix round 1 (owner order): reward
                          notifications — the proof invite and the
                          proof approval notice, both carrying target
                          "contact" — show the same small gift icon
                          the Redeem Code menu uses, in front of the
                          message text. Contest prize notices (kind
                          "contest", auto-settle 2026-11-29) are
                          rewards too, so they get the same icon.
                          Withdrawal notices and broadcasts keep their
                          current look. */}
                      {(a.target === "contact" || a.kind === "contest") && (
                        <span
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-[var(--brand-deep)] dark:text-[var(--brand)]"
                        >
                          {Icons.gift("h-4 w-4")}
                        </span>
                      )}
                      {/* Help icon (owner order 2026-11-30): help-request
                          accepted notices (kind "help", target "help")
                          show the same mail icon the Help menu uses. */}
                      {a.kind === "help" && (
                        <span
                          aria-hidden="true"
                          className="mt-0.5 shrink-0 text-[var(--brand-deep)] dark:text-[var(--brand)]"
                        >
                          {Icons.mail("h-4 w-4")}
                        </span>
                      )}
                      <span>{a.title}</span>
                    </span>
                    {/* Title-only notifications (fix round 2): when
                        the body is empty there is no description line
                        at all — no stray blank line. */}
                    {a.body ? (
                      <span className="mt-0.5 block whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">
                        {a.body}
                      </span>
                    ) : null}
                  </button>
                ))
              ) : (
                <span className="block px-4 py-6 text-center text-sm text-[var(--dim)]">
                  No announcements yet. New events and updates from TapOne will appear here.
                </span>
              )}
            </span>
          </span>
        </>
      )}
    </span>
  );
}

// ----------------------------------------------------------------- help tab

function HelpTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState("");
  const [offerToken, setOfferToken] = useState("");
  const [body, setBody] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageData, setImageData] = useState<{
    dataBase64: string;
    mimeType: string;
  } | null>(null);

  const pickImage = async (file: File | undefined) => {
    setFormError(null);
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setFormError("Please choose a PNG, JPG or WebP image.");
      return;
    }
    if (file.size > 2_200_000) {
      setFormError("That image is too large — please pick one under 2 MB.");
      return;
    }
    const { dataBase64, mimeType } = await fileToBase64(file);
    setImageFile(file);
    setImagePreview(URL.createObjectURL(file));
    setImageData({ dataBase64, mimeType });
  };

  const send = useMutation({
    // The photo is REQUIRED (fix round 1): onSubmit already blocks
    // without one, and this guard keeps the types honest — the
    // server schema now requires both photo fields.
    mutationFn: async () => {
      if (!imageData) throw new Error("Please add a photo.");
      return api.sendHelpMessage({
        token,
        subject: subject.trim(),
        offerToken: offerToken.trim(),
        body: body.trim(),
        imageDataBase64: imageData.dataBase64,
        imageMimeType: imageData.mimeType,
      });
    },
    onSuccess: () => {
      setSubject("");
      setOfferToken("");
      setBody("");
      setImageFile(null);
      setImagePreview(null);
      setImageData(null);
      setSent(true);
      void queryClient.invalidateQueries({ queryKey: ["me", token] });
    },
    onError: (error) => setFormError(error.message),
  });

  return (
    <div>
      <h1 className="font-display text-2xl font-extrabold sm:text-3xl">Help</h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Messages go straight to the TapOne team. Your reply will be sent to your email by TapOne.
      </p>

      <LiveChatPanel token={token} />

      <form
        className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          setFormError(null);
          setSent(false);
          if (!subject.trim()) {
            setFormError("Please choose a subject.");
            return;
          }
          // Offer Token is REQUIRED (owner order 2026-11-30): the
          // message does not send without one. The word "required"
          // is deliberately NOT shown on the field or its hint.
          if (!offerToken.trim()) {
            setFormError("Please enter your Offer Token.");
            return;
          }
          if (!body.trim()) {
            setFormError("Please write your message first.");
            return;
          }
          // Fix round 1 (2026-11-28, owner order): a photo is
          // REQUIRED — a Help message cannot be sent without one.
          // The server enforces this too.
          if (!imageData) {
            setFormError("Please add a photo.");
            return;
          }
          send.mutate();
        }}
      >
        <p className="font-display text-base font-bold">✉️ Help — send a message</p>
        <div className="mt-3">
          <label htmlFor="help-subject" className="text-sm font-semibold">
            Subject
          </label>
          <select
            id="help-subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
          >
            <option value="">Choose a subject…</option>
            <option value="Withdrawal not received">Withdrawal not received</option>
            <option value="Withdrawal issue">Withdrawal issue</option>
            <option value="Withdrawal method">Withdrawal method</option>
            <option value="Reward not received">Reward not received</option>
            <option value="Offer or survey not credited">Offer or survey not credited</option>
            <option value="Account or login issue">Account or login issue</option>
            <option value="Game not working">Game not working</option>
            <option value="Offerwall not working">Offerwall not working</option>
            <option value="Other question">Other question</option>
          </select>
        </div>
        <div className="mt-3">
          <label htmlFor="help-offer-token" className="text-sm font-semibold">
            Offer Token
          </label>
          <input
            id="help-offer-token"
            type="text"
            value={offerToken}
            onChange={(e) => setOfferToken(e.target.value)}
            placeholder="e.g. OT-XXXXXXXXXX"
            autoComplete="off"
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
          />
          <p className="mt-1 text-xs text-[var(--dim)]">Your Offer Token ID is in your Profile.</p>
        </div>
        <div className="mt-3">
          <label htmlFor="help-body" className="text-sm font-semibold">
            Message
          </label>
          <textarea
            id="help-body"
            {...FIELDS.sendHelpMessage.body}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={4}
            placeholder="How can we help?"
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
          />
        </div>
        <div className="mt-3">
          <label htmlFor="help-image" className="text-sm font-semibold">
            Photo
          </label>
          <input
            id="help-image"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              void pickImage(e.target.files?.[0]);
              e.target.value = "";
            }}
            className="mt-1 block w-full text-sm text-[var(--dim)] file:mr-3 file:rounded-full file:border-0 file:bg-[var(--surface-2)] file:px-4 file:py-2 file:text-sm file:font-bold file:text-[var(--text)]"
          />
          {imagePreview && (
            <div className="mt-2 flex items-start gap-3">
              <img
                src={imagePreview}
                alt="Photo you attached"
                className="h-20 w-20 rounded-xl object-cover ring-1 ring-[var(--border)]"
              />
              <div>
                <p className="break-all text-sm font-semibold">{imageFile?.name}</p>
                <button
                  type="button"
                  onClick={() => {
                    setImageFile(null);
                    setImagePreview(null);
                    setImageData(null);
                  }}
                  className="mt-1 text-sm font-bold text-red-600 dark:text-red-400"
                >
                  Remove photo
                </button>
              </div>
            </div>
          )}
        </div>
        {formError && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
            {formError}
          </p>
        )}
        {sent && (
          <p role="status" className="mt-3 text-sm font-medium text-[var(--brand-deep)] dark:text-[var(--brand)]">
            Message sent. Your reply will be sent to your email by TapOne.
          </p>
        )}
        <button
          type="submit"
          disabled={send.isPending}
          className="mt-4 flex items-center gap-2 rounded-full bg-[var(--brand)] px-6 py-3 font-display text-sm font-bold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {Icons.send("h-4 w-4")} {send.isPending ? "Sending…" : "Send message"}
        </button>
      </form>
    </div>
  );
}

// ----------------------------------------------------------------- live chat
//
// Public Live Chat inside Help: one shared room for all signed-in
// users. It only loads when the user taps it open (lazy) and refreshes
// every 5 seconds while open. The owner replies as "Official TapOne"
// (gold verified tick); a chat manager's messages carry a "Manager"
// tick and a manager can block / unblock users from here.

type ChatMsg = ApiResponse<typeof api, "getLiveChat">["messages"][number];

function ChatRoleBadge({ role }: { role: ChatMsg["role"] }) {
  if (role === "owner")
    return (
      <span className="rounded-full bg-[var(--gold)] px-2 py-0.5 text-[11px] font-bold text-[var(--ink)]">
        ✓ Official TapOne
      </span>
    );
  if (role === "manager")
    return (
      <span className="rounded-full bg-blue-600 px-2 py-0.5 text-[11px] font-bold text-white">
        ✓ Manager
      </span>
    );
  return null;
}

function LiveChatPanel({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [blockDays, setBlockDays] = useState<Record<number, string>>({});
  const [blockBusy, setBlockBusy] = useState<number | null>(null);
  const [blockError, setBlockError] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const chat = useQuery({
    queryKey: ["live-chat", token],
    queryFn: () => api.getLiveChat({ token }),
    enabled: open,
    refetchInterval: open ? 5000 : false,
  });

  const messages = chat.data?.messages ?? [];
  const blockedByUser = new Map(
    (chat.data?.blocked ?? []).map((b) => [b.userId, b.expiresAt]),
  );

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, open]);

  const send = useMutation({
    mutationFn: async () => api.sendChatMessage({ token, body: draft.trim() }),
    onSuccess: () => {
      setDraft("");
      setSendError(null);
      void queryClient.invalidateQueries({ queryKey: ["live-chat", token] });
    },
    onError: (e) => setSendError(e.message),
  });

  const blockUser = useMutation({
    mutationFn: async (args: { userId: number; days?: number }) =>
      api.managerBlockChatUser({
        token,
        userId: args.userId,
        ...(args.days ? { days: args.days } : {}),
      }),
    onSuccess: () => {
      setBlockBusy(null);
      setBlockError(null);
      void queryClient.invalidateQueries({ queryKey: ["live-chat", token] });
    },
    onError: (e) => {
      setBlockBusy(null);
      setBlockError(e.message);
    },
  });

  const unblockUser = useMutation({
    mutationFn: async (userId: number) =>
      api.managerUnblockChatUser({ token, userId }),
    onSuccess: () => {
      setBlockBusy(null);
      setBlockError(null);
      void queryClient.invalidateQueries({ queryKey: ["live-chat", token] });
    },
    onError: (e) => {
      setBlockBusy(null);
      setBlockError(e.message);
    },
  });

  const deleteMsg = useMutation({
    mutationFn: async (messageId: number) =>
      api.managerDeleteChatMessage({ token, messageId }),
    onSuccess: () => {
      setDeleteBusy(null);
      setDeleteError(null);
      void queryClient.invalidateQueries({ queryKey: ["live-chat", token] });
    },
    onError: (e) => {
      setDeleteBusy(null);
      setDeleteError(e.message);
    },
  });

  return (
    <section
      className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
      aria-label="Live Chat"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 text-left"
      >
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--brand)] text-xl"
          aria-hidden="true"
        >
          💬
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-display text-base font-bold">Live Chat</span>
          <span className="block text-sm text-[var(--dim)]">
            Chat with TapOne team — tap to open.
          </span>
        </span>
        <span className="shrink-0 text-sm font-bold text-[var(--brand)]">
          {open ? "Close ▲" : "Open ▼"}
        </span>
      </button>

      {open && (
        <div className="mt-4">
          {chat.isPending ? (
            <p className="text-sm text-[var(--dim)]">Loading…</p>
          ) : chat.isError ? (
            <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
              {chat.error.message}
            </p>
          ) : (
            <>
              <div
                ref={listRef}
                className="max-h-96 space-y-3 overflow-y-auto rounded-2xl bg-[var(--surface-2)] p-3"
              >
                {messages.length === 0 ? (
                  <p className="py-6 text-center text-sm text-[var(--dim)]">
                    No messages yet — say hello!
                  </p>
                ) : (
                  messages.map((m) => {
                    const isBlocked = blockedByUser.has(m.userId);
                    const isMe = m.userId === chat.data?.myUserId;
                    const canModerate =
                      chat.data?.myRole === "manager" && !isMe && m.role !== "owner";
                    return (
                      <div key={m.id} className="flex items-start gap-2.5">
                        {m.pictureUrl ? (
                          <img
                            src={m.pictureUrl}
                            alt={m.name}
                            className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-[var(--border)]"
                          />
                        ) : (
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] font-display font-extrabold text-[var(--brand)] ring-1 ring-[var(--border)]">
                            {(m.name || "?").slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-center gap-1.5 text-sm">
                            <span className="font-bold">
                              {m.role === "owner" ? "TapOne" : m.name}
                            </span>
                            <ChatRoleBadge role={m.role} />
                            <span className="text-xs text-[var(--dim)]">
                              {fmtDateTime(m.createdAt)}
                            </span>
                          </p>
                          <p className="whitespace-pre-wrap text-sm leading-relaxed">
                            {m.body}
                          </p>
                          {canModerate && (
                            <span className="mt-1 flex flex-wrap items-center gap-2">
                              {isBlocked ? (
                                <button
                                  type="button"
                                  disabled={blockBusy === m.userId}
                                  onClick={() => {
                                    setBlockBusy(m.userId);
                                    unblockUser.mutate(m.userId);
                                  }}
                                  className="rounded-full bg-green-600 px-3 py-1 text-[11px] font-bold text-white disabled:opacity-60"
                                >
                                  Unblock user
                                </button>
                              ) : (
                                <>
                                  <select
                                    value={blockDays[m.userId] ?? "permanent"}
                                    onChange={(e) =>
                                      setBlockDays((prev) => ({
                                        ...prev,
                                        [m.userId]: e.target.value,
                                      }))
                                    }
                                    aria-label="Block length"
                                    className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-bold outline-none"
                                  >
                                    <option value="permanent">Permanent</option>
                                    <option value="1">1 day</option>
                                    <option value="7">7 days</option>
                                    <option value="30">30 days</option>
                                  </select>
                                  <button
                                    type="button"
                                    disabled={blockBusy === m.userId}
                                    onClick={() => {
                                      setBlockBusy(m.userId);
                                      const v = blockDays[m.userId] ?? "permanent";
                                      blockUser.mutate({
                                        userId: m.userId,
                                        ...(v === "permanent" ? {} : { days: Number(v) }),
                                      });
                                    }}
                                    className="rounded-full bg-red-600 px-3 py-1 text-[11px] font-bold text-white disabled:opacity-60"
                                  >
                                    Block user
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                disabled={deleteBusy === m.id}
                                onClick={() => {
                                  setDeleteBusy(m.id);
                                  deleteMsg.mutate(m.id);
                                }}
                                className="rounded-full bg-red-600 px-3 py-1 text-[11px] font-bold text-white disabled:opacity-60"
                              >
                                Delete
                              </button>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              {blockError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                  {blockError}
                </p>
              )}
              {deleteError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                  {deleteError}
                </p>
              )}
              {chat.data && !chat.data.canSend ? (
                <p
                  role="status"
                  className="mt-3 rounded-xl bg-amber-500/10 px-3 py-2 text-sm font-medium text-amber-700 dark:text-amber-300"
                >
                  You are blocked from sending messages in Live Chat
                  {chat.data.blockedUntil
                    ? ` until ${fmtDate(chat.data.blockedUntil)}`
                    : " permanently"}
                  . You can still read the chat.
                </p>
              ) : (
                <form
                  className="mt-3 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setSendError(null);
                    if (!draft.trim()) return;
                    send.mutate();
                  }}
                >
                  <input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="Write a message…"
                    maxLength={1000}
                    aria-label="Live Chat message"
                    className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
                  />
                  <button
                    type="submit"
                    disabled={send.isPending || !draft.trim()}
                    className="flex shrink-0 items-center gap-2 rounded-full bg-[var(--brand)] px-5 py-2.5 font-display text-sm font-bold text-white disabled:opacity-60"
                  >
                    {Icons.send("h-4 w-4")} Send
                  </button>
                </form>
              )}
              {sendError && (
                <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                  {sendError}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
