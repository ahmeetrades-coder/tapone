import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { FlagImg, Icons, fmt, fmtDate, resetDisplayMoney } from "./lib";
import { Wordmark } from "./App";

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
const PANEL_TOKEN_KEY = "tapone3.panel";

function getPanelToken(): string | null {
  try {
    return window.localStorage.getItem(PANEL_TOKEN_KEY);
  } catch {
    return null;
  }
}

function setPanelToken(token: string | null) {
  try {
    if (token) window.localStorage.setItem(PANEL_TOKEN_KEY, token);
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
  // Panel amounts stay in USD (same rule as Admin).
  useEffect(() => {
    resetDisplayMoney();
  }, []);

  if (!panelToken) {
    return (
      <PanelLogin
        onLogin={(t) => {
          setPanelToken(t);
          setToken(t);
        }}
      />
    );
  }
  return (
    <PanelDashboard
      panelToken={panelToken}
      onSignOut={() => {
        setPanelToken(null);
        setToken(null);
      }}
    />
  );
}

function PanelLogin({ onLogin }: { onLogin: (token: string) => void }) {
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
    onError: (e) => setError(e.message),
  });

  return (
    <div className="min-h-screen overflow-x-clip bg-white text-[var(--text)]">
      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3.5">
          <Wordmark compactOnSmall />
          <span className="whitespace-nowrap rounded-full bg-[var(--gold)] px-2 py-1 text-[10px] font-semibold text-[var(--ink)] sm:px-2.5 sm:text-xs">
            PROMOTER PANEL
          </span>
        </div>
      </header>
      <main className="mx-auto w-full max-w-md px-4 py-10">
        <section className="rounded-3xl bg-[var(--surface)] p-6 ring-1 ring-[var(--border)]">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--brand)]">
            {Icons.chart("h-6 w-6")}
          </span>
          <h1 className="mt-4 font-display text-2xl font-bold">Promoter Panel</h1>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            Sign in with the panel ID and password given to you by the TapOne
            team to open your panel.
          </p>
          <form
            className="mt-5 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!loginId.trim() || !password) {
                setError("Enter your panel ID and password.");
                return;
              }
              login.mutate();
            }}
          >
            <label className="block">
              <span className="text-sm font-semibold">Panel ID</span>
              <input
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                autoComplete="username"
                placeholder="Your panel ID"
                className="mt-1.5 w-full rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-sm outline-none ring-1 ring-[var(--border)] focus:ring-[var(--brand)]"
              />
            </label>
            <label className="block">
              <span className="text-sm font-semibold">Password</span>
              <input
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                type="password"
                autoComplete="current-password"
                placeholder="Your panel password"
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
              {login.isPending ? "Signing in…" : "Sign in to my panel"}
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
      <p className="mt-0.5 text-[11px] font-normal leading-tight text-[var(--dim)] sm:text-xs">
        {label}
      </p>
      {sub && (
        <p className="mt-0.5 text-[11px] font-medium leading-tight text-[var(--dim)] sm:mt-1 sm:text-xs">
          {sub}
        </p>
      )}
    </div>
  );
}

function ValidPill({ valid }: { valid: boolean }) {
  return valid ? (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-[#fff3e5] px-2.5 py-1 text-left text-xs font-semibold leading-snug text-[#f77419] ring-1 ring-[#ffd9b8]">
      <span className="shrink-0">{Icons.check("h-3.5 w-3.5")}</span> Valid invite
    </span>
  ) : (
    <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-left text-xs font-medium leading-snug text-[var(--dim)] ring-1 ring-[var(--border)]">
      <span className="shrink-0">{Icons.clock("h-3.5 w-3.5")}</span> Not valid yet — first withdrawal pending
    </span>
  );
}

function InviteeRow({ invitee }: { invitee: Invitee }) {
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
            <span>{invitee.countryName ?? "Country not set"}</span>
            <span aria-hidden="true">·</span>
            <span>Joined {fmtDate(invitee.joinedAt)}</span>
          </p>
          <div className="mt-2">
            <ValidPill valid={invitee.valid} />
          </div>
        </div>
        <div className="grid w-full grid-cols-2 gap-x-3 gap-y-2 pl-14 sm:block sm:w-auto sm:shrink-0 sm:pl-0 sm:text-right">
          <div>
            <p className="text-[11px] font-normal text-[var(--dim)]">They earned</p>
            <p className="mt-0.5 break-all text-sm font-semibold">
              {fmt(invitee.totalEarnedCents)}
            </p>
          </div>
          <div className="sm:mt-2">
            <p className="text-[11px] font-normal text-[var(--dim)]">
              Withdrawals
            </p>
            <p className="mt-0.5 break-all text-sm font-semibold">
              {invitee.withdrawalCount} · {fmt(invitee.withdrawalCents)}
            </p>
          </div>
          <div className="sm:mt-2">
            <p className="text-[11px] font-normal text-[var(--dim)]">
              Their invites
            </p>
            <p className="mt-0.5 break-all text-sm font-semibold">{invitee.invitesCount}</p>
          </div>
          <div className="sm:mt-2">
            <p className="text-[11px] font-normal text-[var(--dim)]">
              Your commission
            </p>
            <p className="mt-0.5 inline-block max-w-full break-all rounded-full bg-[#fff3e5] px-2.5 py-1 font-display text-sm font-semibold text-[#f77419]">
              +{fmt(invitee.commissionCents)}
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
            className="flex w-full items-center justify-between gap-2 text-left text-sm font-semibold text-[var(--brand-deep)]"
          >
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              {invitee.name}&rsquo;s invites ({invitee.invites.length}) — shown
              for information, not counted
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
          <span>{invitee.countryName ?? "Country not set"}</span>
          <span aria-hidden="true">·</span>
          <span>Joined {fmtDate(invitee.joinedAt)}</span>
        </p>
        <p className="mt-1 break-words text-xs font-semibold text-[var(--brand-deep)] [overflow-wrap:anywhere]">
          Invited by {invitee.invitedByName}
        </p>
        <div className="mt-1.5">
          <ValidPill valid={invitee.valid} />
        </div>
      </div>
      <div className="grid w-full grid-cols-2 gap-x-3 gap-y-2 pl-12 sm:block sm:w-auto sm:shrink-0 sm:pl-0 sm:text-right">
        <div>
          <p className="text-[11px] font-normal text-[var(--dim)]">They earned</p>
          <p className="mt-0.5 break-all text-sm font-semibold">
            {fmt(invitee.totalEarnedCents)}
          </p>
        </div>
        <div className="sm:mt-1.5">
          <p className="text-[11px] font-normal text-[var(--dim)]">
            Withdrawals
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
  onSignOut,
}: {
  panelToken: string;
  onSignOut: () => void;
}) {
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: ["promoter-panel", panelToken],
    queryFn: () => api.promoterPanelDashboard({ panelToken }),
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

  const d = q.data?.dashboard;
  const s = d?.stats;

  return (
    <div className="min-h-screen overflow-x-clip bg-white text-[var(--text)]">
      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-4 sm:py-3.5">
          <span className="flex min-w-0 items-center gap-1.5 min-[400px]:gap-2 sm:gap-3">
            <Wordmark compactOnSmall />
            <span className="whitespace-nowrap rounded-full bg-[var(--gold)] px-1.5 py-1 text-[9px] font-semibold text-[var(--ink)] min-[400px]:px-2 min-[400px]:text-[10px] sm:px-2.5 sm:text-xs">
              PROMOTER PANEL
            </span>
          </span>
          <button
            type="button"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
            className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--brand)] px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-60 min-[400px]:gap-1.5 min-[400px]:px-3.5 sm:gap-2 sm:px-5 sm:py-2.5 sm:text-sm"
          >
            {Icons.logout("h-4 w-4")} Logout
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl px-3 py-3.5 pb-16 sm:px-4 sm:py-6">
        {q.isPending ? (
          <p className="text-sm text-[var(--dim)]">Loading your panel…</p>
        ) : q.error ? (
          <p className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-100">
            {q.error.message}
          </p>
        ) : d && s ? (
          <>
            <h1 className="break-words font-display text-xl font-bold leading-tight [overflow-wrap:anywhere] sm:text-3xl">
              {d.promoterName}&rsquo;s Promoter Panel
            </h1>
            <p className="mt-0.5 break-all text-xs text-[var(--dim)] sm:mt-1 sm:text-sm">
              Panel ID: <span className="font-semibold text-[var(--text)]">{d.loginId}</span>
            </p>

            <section
              className="mt-3 grid grid-cols-2 gap-2 sm:mt-5 sm:gap-3 lg:grid-cols-4"
              aria-label="Commission statistics"
            >
              <StatCard
                icon={Icons.dollar("h-5 w-5")}
                label="Total commission earned"
                value={fmt(s.totalCommissionCents)}
              />
              <StatCard
                icon={Icons.calendar("h-5 w-5")}
                label="Commission this month"
                value={fmt(s.monthCommissionCents)}
              />
              <StatCard
                icon={Icons.clock("h-5 w-5")}
                label="Commission today"
                value={fmt(s.todayCommissionCents)}
              />
              <StatCard
                icon={Icons.trophy("h-5 w-5")}
                label="Valid invites"
                value={String(s.validInvites)}
                sub={`of ${s.totalInvites} total invites`}
              />
              <StatCard
                icon={Icons.users("h-5 w-5")}
                label="Total invites"
                value={String(s.totalInvites)}
              />
              <StatCard
                icon={Icons.user("h-5 w-5")}
                label="Joined today"
                value={String(s.joinedToday)}
                sub={`${s.joinedThisMonth} joined this month`}
              />
              <StatCard
                icon={Icons.chart("h-5 w-5")}
                label="Invitees' total earning"
                value={fmt(s.inviteesTotalEarnedCents)}
              />
              <StatCard
                icon={Icons.wallet("h-5 w-5")}
                label="Invitees' withdrawals"
                value={fmt(s.inviteesWithdrawalCents)}
                sub={`${s.inviteesWithdrawalCount} approved withdrawals`}
              />
            </section>

            <section className="mt-4 sm:mt-7" aria-label="My invites">
              <h2 className="font-display text-lg font-bold">My invites</h2>
              <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)] sm:mt-1 sm:text-sm">
                Everyone who joined with your invite link. An invite becomes
                valid when that person takes their first withdrawal. Their own
                invites are shown under each person for information only — they
                are not counted in your totals or commission.
              </p>
              {d.invitees.length === 0 ? (
                <p className="mt-3 rounded-2xl bg-[var(--surface)] p-5 text-sm text-[var(--dim)] ring-1 ring-[var(--border)]">
                  No invites yet. Share your TapOne invite link and your invites
                  will appear here.
                </p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {d.invitees.map((invitee, i) => (
                    <InviteeRow key={i} invitee={invitee} />
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : null}
      </main>
    </div>
  );
}
