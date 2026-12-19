import { useEffect, useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { FlagImg, Icons, fmt, fmtDate, languageNameFor, localeForLang, resetDisplayMoney, setDisplayLocale, fmtSigned } from "./lib";
import { Wordmark } from "./App";
import {
  LANGUAGE_META,
  LangContext,
  normalizeLang,
  dirForLang,
  useFullDict,
  useLang,
  useT,
  useTf,
  type Lang,
} from "./i18n";

// Promoter Panel (owner order 2026-12-12): one shared link for every
// promoter (/#/panel by default — the word is owner-changeable in
// Admin → Settings → Route words). The promoter signs in with the
// panel ID + password the owner set for him in Admin → Promoter
// Panels and sees ONLY his own panel: statistics (commission total /
// this month / today in UTC, invites total / valid / joined today /
// joined this month, invitees' earning + withdrawals), each direct
// invitee with the valid / not-valid scene (valid = first approved
// withdrawal), and each invitee's own invitees shown for information
// but never counted, each labelled "Invited by <invitee name>". The panel is kept generic so more options can
// be added to it later. No emails are ever shown here. Amounts are
// always USD, like Admin.
// Fix #8: the panel is no longer English-only — a language picker in
// the header (same languages/dictionaries as the signed-in app) is
// saved on the device, because a promoter has no TapOne user account
// to read a saved language from. Server errors translate via t().
const PANEL_TOKEN_KEY = "tapone3.panel";
const PANEL_LANG_KEY = "tapone3.panelLang";

function getPanelLang(): Lang {
  try {
    return normalizeLang(window.localStorage.getItem(PANEL_LANG_KEY));
  } catch {
    return "en";
  }
}

// Fix 29: the PROMOTER PANEL badge in the chosen language (same
// dictionary line as the heading), uppercased like before. On very
// small screens the last word hides, exactly as "PANEL" did.
function PromoterBadge({ className }: { className: string }) {
  const t = useT();
  const lang = useLang();
  const words = t("Promoter Panel").toLocaleUpperCase(localeForLang(lang)).split(/\s+/).filter(Boolean);
  const head = words.slice(0, -1).join(" ");
  const tail = words[words.length - 1] ?? "";
  return (
    <span className={className}>
      {head ? <>{head}<span className="hidden min-[340px]:inline"> {tail}</span></> : tail}
    </span>
  );
}

function LanguageSelect({
  lang,
  onChange,
}: {
  lang: Lang;
  onChange: (lang: Lang) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // Custom menu (not a native <select>): flag must be an IMAGE —
  // Windows laptop cannot render flag emoji in option text.
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        aria-label={t("Language")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] ring-1 ring-[var(--border)]"
      >
        <FlagImg flagEmoji={LANGUAGE_META[lang].flag} />
        {languageNameFor(lang, lang, LANGUAGE_META[lang].name)}
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div
          role="menu"
          style={{ insetInlineEnd: 0 }} className="absolute top-full z-50 mt-2 max-h-72 w-52 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-2xl bg-[var(--surface)] shadow-xl ring-1 ring-[var(--border)]"
        >
          {(Object.keys(LANGUAGE_META) as Lang[]).map((code) => (
            <button
              key={code}
              type="button"
              role="menuitemradio"
              aria-checked={lang === code}
              onClick={() => {
                onChange(code);
                setOpen(false);
              }}
              className={`flex w-full items-center gap-2 px-3 py-2 text-start text-xs font-semibold ${lang === code ? "bg-orange-50 text-[var(--brand-deep)]" : "text-[var(--text)]"}`}
            >
              <FlagImg flagEmoji={LANGUAGE_META[code].flag} />
              {languageNameFor(code, lang, LANGUAGE_META[code].name)}
              {lang === code && <span className="ms-auto" aria-hidden="true">✓</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function getPanelToken(): string | null {
  try {
    return window.localStorage.getItem(PANEL_TOKEN_KEY);
  } catch {
    return null;
  }
}

function setPanelToken(token: string | null) {
  try {
    if (token) window.localStorage.setItem(PANEL_TOKEN_KEY, "__cookie__");
    else window.localStorage.removeItem(PANEL_TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

type Dashboard = ApiResponse<typeof api, "promoterPanelDashboard">["dashboard"];
type Invitee = Dashboard["invitees"][number];
type Level2 = Invitee["invites"][number];

export function PromoterPanel() {
  const [panelToken, setToken] = useState<string | null>(() => getPanelToken());
  const [lang, setLang] = useState<Lang>(() => getPanelLang());
  // Panel amounts stay in USD (same rule as Admin).
  useEffect(() => {
    resetDisplayMoney();
    return () => resetDisplayMoney();
  }, []);
  useFullDict(lang);
  setDisplayLocale(lang);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dirForLang(lang);
    return () => { document.documentElement.lang = "en"; document.documentElement.dir = "ltr"; };
  }, [lang]);
  const changeLang = (next: Lang) => {
    setLang(next);
    try {
      window.localStorage.setItem(PANEL_LANG_KEY, next);
    } catch {
      /* storage unavailable */
    }
  };

  return (
    <LangContext.Provider value={lang}>
    <div dir={dirForLang(lang)}>
      {!panelToken ? (
        <PanelLogin
          lang={lang}
          onLangChange={changeLang}
          onLogin={(t) => {
            setPanelToken(t);
            setToken(t);
          }}
        />
      ) : (
        <PanelDashboard
          panelToken={panelToken}
          lang={lang}
          onLangChange={changeLang}
          onSignOut={() => {
            setPanelToken(null);
            setToken(null);
          }}
        />
      )}
    </div>
    </LangContext.Provider>
  );
}

function PanelLogin({
  lang,
  onLangChange,
  onLogin,
}: {
  lang: Lang;
  onLangChange: (lang: Lang) => void;
  onLogin: (token: string) => void;
}) {
  const t = useT();
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const login = useMutation({
    mutationFn: () =>
      api.promoterPanelLogin({ loginId: loginId.trim(), password }),
    onSuccess: (data) => {
      setError(null);
      queryClient.setQueryData(["promoter-panel", data.panelToken], {
        dashboard: data.dashboard,
      });
      onLogin(data.panelToken);
    },
    onError: (e) => setError(t(e.message)),
  });

  return (
    <div className="min-h-screen overflow-x-clip bg-white text-[var(--text)]">
      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3.5">
          <Wordmark compactOnSmall />
          <PromoterBadge className="whitespace-nowrap rounded-full bg-[var(--gold)] px-2 py-1 text-xs font-semibold text-[var(--ink)] sm:px-2.5" />
          <span className="ms-auto">
            <LanguageSelect lang={lang} onChange={onLangChange} />
          </span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-md px-4 py-10">
        <section className="rounded-3xl bg-[var(--surface)] p-6 ring-1 ring-[var(--border)]">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--brand)]">
            {Icons.chart("h-6 w-6")}
          </span>
          <h1 className="mt-4 font-display text-2xl font-bold">{t("Promoter Panel")}</h1>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            {t("Sign in with the panel ID and password given to you by the TapOne team to open your panel.")}
          </p>
          <form
            className="mt-5 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!loginId.trim() || !password) {
                setError(t("Enter your panel ID and password."));
                return;
              }
              login.mutate();
            }}
          >
            <label className="block">
              <span className="text-sm font-semibold">{t("Panel ID")}</span>
              <input
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                autoComplete="username"
                placeholder={t("Your panel ID")}
                className="mt-1.5 w-full rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-sm outline-none ring-1 ring-[var(--border)] focus:ring-[var(--brand)]"
              />
            </label>
            <label className="block">
              <span className="text-sm font-semibold">{t("Password")}</span>
              <input
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                type="password"
                autoComplete="current-password"
                placeholder={t("Your panel password")}
                className="mt-1.5 w-full rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-sm outline-none ring-1 ring-[var(--border)] focus:ring-[var(--brand)]"
              />
            </label>
            {error && (
              <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-100">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={login.isPending}
              className="w-full rounded-full bg-[var(--brand)] px-5 py-3.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
            >
              {login.isPending ? t("Signing in…") : t("Sign in to my panel")}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="h-full rounded-2xl bg-[var(--surface)] p-3 ring-1 ring-[var(--border)] sm:p-5">
      <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-[var(--surface-2)] text-[var(--brand)] sm:h-10 sm:w-10 sm:rounded-2xl">
        {icon}
      </span>
      <p className="mt-1.5 break-words font-display text-xl font-bold leading-tight text-[var(--brand)] [overflow-wrap:anywhere] sm:mt-3 sm:text-2xl">
        {value}
      </p>
      <p className="mt-0.5 text-xs font-normal leading-tight text-[var(--dim)]">
        {label}
      </p>
      {sub && (
        <p className="mt-0.5 text-xs font-medium leading-tight text-[var(--dim)] sm:mt-1">
          {sub}
        </p>
      )}
    </div>
  );
}

function ValidPill({ valid }: { valid: boolean }) {
  const t = useT();
  return valid ? (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-[#fff3e5] px-2.5 py-1 text-start text-xs font-semibold leading-snug text-[#f77419] ring-1 ring-[#ffd9b8]">
      <span className="shrink-0">{Icons.check("h-3.5 w-3.5")}</span> {t("Valid invite")}
    </span>
  ) : (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-start text-xs font-medium leading-snug text-[var(--dim)] ring-1 ring-[var(--border)]">
      <span className="shrink-0">{Icons.clock("h-3.5 w-3.5")}</span> {t("Not valid yet — first withdrawal pending")}
    </span>
  );
}

function InviteeRow({ invitee }: { invitee: Invitee }) {
  const t = useT();
  const tf = useTf();
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
      <div className="flex flex-wrap items-start gap-3 sm:flex-nowrap">
        <span
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--brand)] font-display text-lg font-extrabold text-white"
          aria-hidden="true"
        >
          {(invitee.name || "?").charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-semibold [overflow-wrap:anywhere]">{invitee.name}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dim)]">
            <FlagImg flagEmoji={invitee.flagEmoji} />
            <span>{invitee.countryName ?? t("Country not set")}</span>
            <span aria-hidden="true">·</span>
            <span>{tf("Joined {0}", fmtDate(invitee.joinedAt))}</span>
          </p>
          <div className="mt-2">
            <ValidPill valid={invitee.valid} />
          </div>
        </div>
        <div className="grid w-full grid-cols-2 gap-x-3 gap-y-2 ps-14 sm:block sm:w-auto sm:shrink-0 sm:ps-0 sm:text-end">
          <div>
            <p className="text-xs font-normal text-[var(--dim)]">{t("They earned")}</p>
            <p className="mt-0.5 break-all text-sm font-semibold">
              {fmt(invitee.totalEarnedCents)}
            </p>
          </div>
          <div className="sm:mt-2">
            <p className="text-xs font-normal text-[var(--dim)]">
              {t("Withdrawals")}
            </p>
            <p className="mt-0.5 break-all text-sm font-semibold">
              {invitee.withdrawalCount} · {fmt(invitee.withdrawalCents)}
            </p>
          </div>
          <div className="sm:mt-2">
            <p className="text-xs font-normal text-[var(--dim)]">
              {t("Their invites")}
            </p>
            <p className="mt-0.5 break-all text-sm font-semibold">{invitee.invitesCount}</p>
          </div>
          <div className="sm:mt-2">
            <p className="text-xs font-normal text-[var(--dim)]">
              {t("Your commission")}
            </p>
            <p className="mt-0.5 inline-block max-w-full break-all rounded-full bg-[#fff3e5] px-2.5 py-1 font-display text-sm font-semibold text-[#f77419]">
              {fmtSigned(invitee.commissionCents)}
            </p>
          </div>
        </div>
      </div>
      {invitee.invites.length > 0 && (
        <div className="mt-3 border-t border-[var(--border)] pt-3">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="flex w-full items-center justify-between gap-2 text-start text-sm font-semibold text-[var(--brand-deep)]"
          >
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              {tf("{0}'s invites ({1}) — shown for information, not counted", invitee.name, invitee.invites.length)}
            </span>
            <span className={`shrink-0 ${open ? "rotate-180 transition" : "transition"}`}>
              {Icons.chevronDown("h-4 w-4")}
            </span>
          </button>
          {open && (
            <ul className="mt-3 space-y-2">
              {invitee.invites.map((v, i) => (
                <Level2Row key={i} invitee={v} />
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

function Level2Row({ invitee }: { invitee: Level2 }) {
  const t = useT();
  const tf = useTf();
  return (
    <li className="flex flex-wrap items-start gap-3 rounded-2xl bg-[var(--surface-2)] p-3 ring-1 ring-[var(--border)] sm:flex-nowrap">
      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--dim)] font-display text-base font-extrabold text-white"
        aria-hidden="true"
      >
        {(invitee.name || "?").charAt(0).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-semibold [overflow-wrap:anywhere]">{invitee.name}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--dim)]">
          <FlagImg flagEmoji={invitee.flagEmoji} />
          <span>{invitee.countryName ?? t("Country not set")}</span>
          <span aria-hidden="true">·</span>
          <span>{tf("Joined {0}", fmtDate(invitee.joinedAt))}</span>
        </p>
        <p className="mt-1 break-words text-xs font-semibold text-[var(--brand-deep)] [overflow-wrap:anywhere]">
          {tf("Invited by {0}", invitee.invitedByName)}
        </p>
        <div className="mt-1.5">
          <ValidPill valid={invitee.valid} />
        </div>
      </div>
      <div className="grid w-full grid-cols-2 gap-x-3 gap-y-2 ps-12 sm:block sm:w-auto sm:shrink-0 sm:ps-0 sm:text-end">
        <div>
          <p className="text-xs font-normal text-[var(--dim)]">{t("They earned")}</p>
          <p className="mt-0.5 break-all text-sm font-semibold">
            {fmt(invitee.totalEarnedCents)}
          </p>
        </div>
        <div className="sm:mt-1.5">
          <p className="text-xs font-normal text-[var(--dim)]">
            {t("Withdrawals")}
          </p>
          <p className="mt-0.5 break-all text-sm font-semibold">
            {invitee.withdrawalCount} · {fmt(invitee.withdrawalCents)}
          </p>
        </div>
      </div>
    </li>
  );
}

function PanelDashboard({
  panelToken,
  lang,
  onLangChange,
  onSignOut,
}: {
  panelToken: string;
  lang: Lang;
  onLangChange: (lang: Lang) => void;
  onSignOut: () => void;
}) {
  const t = useT();
  const tf = useTf();
  const queryClient = useQueryClient();
  // Retest #61: invitees arrive one server page (50) at a time —
  // a big promoter's panel never downloads or renders thousands
  // of rows at once. Show more fetches the next page; stats are
  // always the full totals from the server.
  const q = useInfiniteQuery({
    queryKey: ["promoter-panel", panelToken],
    queryFn: ({ pageParam }) =>
      api.promoterPanelDashboard({ panelToken, offset: pageParam, limit: 50 }),
    initialPageParam: 0,
    getNextPageParam: (lastPage) =>
      lastPage.dashboard.inviteesHasMore
        ? lastPage.dashboard.inviteesOffset +
          lastPage.dashboard.invitees.length
        : undefined,
  });

  useEffect(() => {
    if (q.error && /sign in to your panel/i.test(q.error.message)) onSignOut();
  }, [q.error, onSignOut]);

  const logout = useMutation({
    mutationFn: () => api.promoterPanelLogout({ panelToken }),
    onSettled: () => {
      queryClient.removeQueries({ queryKey: ["promoter-panel", panelToken] });
      onSignOut();
    },
  });

  const firstPage = q.data?.pages[0]?.dashboard;
  const d = firstPage
    ? {
        ...firstPage,
        invitees: (q.data?.pages ?? []).flatMap((p) => p.dashboard.invitees),
      }
    : undefined;
  const s = d?.stats;

  return (
    <div className="min-h-screen overflow-x-clip bg-white text-[var(--text)]">
      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3.5">
          <span className="flex min-w-0 items-center gap-1.5 min-[400px]:gap-2 sm:gap-3">
            <Wordmark compactOnSmall />
            <PromoterBadge className="whitespace-nowrap rounded-full bg-[var(--gold)] px-1.5 py-1 text-[11px] font-semibold text-[var(--ink)] min-[400px]:px-2 min-[400px]:text-xs sm:px-2.5" />
          </span>
          <LanguageSelect lang={lang} onChange={onLangChange} />
          <button
            type="button"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
            className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--brand)] px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-60 min-[400px]:gap-1.5 min-[400px]:px-3.5 sm:gap-2 sm:px-5 sm:py-2.5 sm:text-sm"
          >
            {Icons.logout("h-4 w-4")} <span className="hidden min-[340px]:inline">{t("Logout")}</span>
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-3 py-3.5 pb-16 sm:px-4 sm:py-6">
        {q.isPending ? (
          <p className="text-sm text-[var(--dim)]">{t("Loading your panel…")}</p>
        ) : q.error ? (
          <div className="rounded-2xl bg-red-50 px-4 py-4 text-center ring-1 ring-red-100 dark:bg-red-950/40 dark:ring-red-900">
            <p className="text-sm font-medium text-red-700 dark:text-red-200">
              {t("This could not be loaded just now.")}
            </p>
            <button
              type="button"
              disabled={q.isFetching}
              onClick={() => void q.refetch()}
              className="mt-3 rounded-full bg-[#f77419] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
            >
              {q.isFetching ? t("Trying again…") : t("Try again")}
            </button>
          </div>
        ) : d && s ? (
          <>
            <h1 className="break-words font-display text-xl font-bold leading-tight [overflow-wrap:anywhere] sm:text-3xl">
              {tf("{0}'s Promoter Panel", d.promoterName)}
            </h1>
            <p className="mt-0.5 break-all text-xs text-[var(--dim)] sm:mt-1 sm:text-sm">
              {t("Panel ID")}: <span className="font-semibold text-[var(--text)]">{d.loginId}</span>
            </p>

            <section
              className="mt-3 grid grid-cols-2 gap-2 sm:mt-5 sm:gap-3 lg:grid-cols-4"
              aria-label={t("Commission statistics")}
            >
              <StatCard
                icon={Icons.dollar("h-5 w-5")}
                label={t("Total commission earned")}
                value={fmt(s.totalCommissionCents)}
              />
              <StatCard
                icon={Icons.calendar("h-5 w-5")}
                label={t("Commission this month")}
                value={fmt(s.monthCommissionCents)}
              />
              <StatCard
                icon={Icons.clock("h-5 w-5")}
                label={t("Commission today")}
                value={fmt(s.todayCommissionCents)}
              />
              <StatCard
                icon={Icons.trophy("h-5 w-5")}
                label={t("Valid invites")}
                value={String(s.validInvites)}
                sub={tf(s.totalInvites === 1 ? "of {0} total invite" : "of {0} total invites", s.totalInvites)}
              />
              <StatCard
                icon={Icons.users("h-5 w-5")}
                label={t("Total invites")}
                value={String(s.totalInvites)}
              />
              <StatCard
                icon={Icons.user("h-5 w-5")}
                label={t("Joined today")}
                value={String(s.joinedToday)}
                sub={tf("{0} joined this month", s.joinedThisMonth)}
              />
              <StatCard
                icon={Icons.chart("h-5 w-5")}
                label={t("Invitees' total earning")}
                value={fmt(s.inviteesTotalEarnedCents)}
              />
              <StatCard
                icon={Icons.wallet("h-5 w-5")}
                label={t("Invitees' withdrawals")}
                value={fmt(s.inviteesWithdrawalCents)}
                sub={tf(s.inviteesWithdrawalCount === 1 ? "{0} approved withdrawal" : "{0} approved withdrawals", s.inviteesWithdrawalCount)}
              />
            </section>

            <section className="mt-4 sm:mt-7" aria-label={t("My invites")}>
              <h2 className="font-display text-lg font-bold">{t("My invites")}</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)] sm:mt-1 sm:text-sm">
                {t("Everyone who joined with your invite link. An invite becomes valid when that person takes their first withdrawal. Their own invites are shown under each person for information only — they are not counted in your totals or commission.")}
              </p>
              {d.invitees.length === 0 ? (
                <p className="mt-3 rounded-2xl bg-[var(--surface)] p-5 text-sm text-[var(--dim)] ring-1 ring-[var(--border)]">
                  {t("No invites yet. Share your TapOne invite link and your invites will appear here.")}
                </p>
              ) : (
                <>
                  <ul className="mt-3 space-y-3">
                    {d.invitees.map((invitee, i) => (
                      <InviteeRow key={i} invitee={invitee} />
                    ))}
                  </ul>
                  {q.hasNextPage ? (
                    <button
                      type="button"
                      disabled={q.isFetchingNextPage}
                      onClick={() => void q.fetchNextPage()}
                      className="mt-3 w-full rounded-full bg-[var(--surface)] px-4 py-2.5 text-sm font-semibold text-[#f77419] ring-1 ring-[var(--border)] disabled:opacity-60"
                    >
                      {tf("Show more ({0} more)", s.totalInvites - d.invitees.length)}
                    </button>
                  ) : null}
                </>
              )}
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}
