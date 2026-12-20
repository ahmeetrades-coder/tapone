import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import { api, type ApiResponse } from "./api";
import { searchAdmin, type AdminSearchEntry } from "./adminSearch";
import { useAdminLang, useAdminLangDom, type AdminLang } from "./adminLang";
import { chatPollIntervalMs } from "./chatPoll";
import type { Actions } from "../../server/src/actions";
import {
COUNTRIES,
Icons,
copyTextToClipboard,
MethodLogo,
FlagImg,
fmt,
fmtDate,
fmtDateTime,
fmtMillicents,
getAdminToken,
getGoogleRedirectUri,
getSiteOrigin,
resetDisplayMoney,
setAdminToken,
useEscapeClose,
  SafeImage,
  scrollBehavior,
} from "./lib";
import { Wordmark, goHome } from "./App";
import {
  HealthLinkCard,
  PromoterPanelsTab,
  RouteWordsCard,
} from "./PromoterPanelsAdmin";
import {
  SITE_CONTROL_HOME,
  SITE_CONTROL_TABS,
  defaultSiteControls,
  normalizeSiteControls,
  type SiteControls,
} from "./siteControls";
import { Gate, setVisibilityControls, useVisibilityControls } from "./visibility";
import { isShown, matchesSwitchSearch } from "./siteControls";
import { SITE_CONTROL_REGISTRY } from "./siteControlsRegistry";

const FIELDS = actionFields<typeof Actions>();

// Admin list pagination (#23): server-paged lists (50 per page) with
// search, so old entries are always reachable — nothing is silently
// cut off at 200/100/50 any more.
const ADMIN_PAGE_SIZE = 50;

function AdminPager({
  page,
  total,
  shown,
  onPage,
}: {
  page: number;
  total: number;
  shown: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE));
  // Audit #18: approving/deleting the last rows of the last page
  // shrinks the total under the current page — clamp back to the
  // new last page instead of stranding the owner on an empty list
  // ("Showing 101–100 of 100"). The server clamps its offset the
  // same way, so the rows shown already match safePage.
  const safePage = Math.min(Math.max(0, page), pages - 1);
  useEffect(() => {
    if (page !== safePage) onPage(safePage);
  }, [page, safePage, onPage]);
  const from = total === 0 || shown === 0 ? 0 : safePage * ADMIN_PAGE_SIZE + 1;
  const to =
    total === 0 || shown === 0
      ? 0
      : Math.min(total, safePage * ADMIN_PAGE_SIZE + shown);
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-[var(--dim)]">
        Showing {from}–{to} of {total}
      </p>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={safePage <= 0}
          onClick={() => onPage(safePage - 1)}
          className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50"
        >
          Previous
        </button>
        <span className="text-sm font-semibold">
          Page {safePage + 1} of {pages}
        </span>
        <button
          type="button"
          disabled={safePage + 1 >= pages}
          onClick={() => onPage(safePage + 1)}
          className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50"
        >
          Next
        </button>
      </div>
    </div>
  );
}

// #36 keyset cursor pager: Next page last row id se shuru, nayi rows
// aane par bhi row skip/duplicate nahi. Previous stack se wapas.
function useCursorStack() {
  const [stack, setStack] = useState<(number | null)[]>([null]);
  const page = stack.length - 1;
  const cursor = stack[page] ?? null;
  const go = (next: number, nextCursor: number | null) => {
    if (next <= 0) setStack([null]);
    else if (next > page) { if (nextCursor != null) setStack([...stack, nextCursor]); }
    else setStack(stack.slice(0, next + 1));
  };
  return { page, cursor, go };
}
const ADMIN_SEARCH_CLS =
  "w-full max-w-xs rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm outline-none focus:border-[var(--brand)]";

type AdminTab = "overview" | "users" | "promoter-panels" | "click-ads" | "withdrawals" | "methods" | "content" | "inventory-surveys" | "inventory-games" | "inbox" | "livechat" | "notifications" | "announcements" | "countries" | "postbacks" | "callbacks" | "settings" | "sitecontrols" | "redeem" | "proof" | "face" | "team" | "audit-log";

// Helper roles (#24): who is signed in, and which tabs each tick
// opens. UI only — the server re-checks every action, so hiding a
// tab is convenience, never the lock itself.
type AdminActorInfo = {
  role: "owner" | "helper";
  username: string;
  permissions: string[];
};
const TAB_PERMISSIONS: Record<AdminTab, string[] | "owner"> = {
  overview: ["overview", "contests"],
  users: ["users_view", "users_manage"],
  "promoter-panels": "owner",
  "click-ads": ["click_ads"],
  withdrawals: ["withdrawals_view", "withdrawals_approve"],
  inbox: ["inbox"],
  livechat: ["live_chat"],
  notifications: ["notifications"],
  face: ["face_verify"],
  proof: "owner",
  announcements: ["announcements"],
  redeem: "owner",
  postbacks: ["postbacks"],
  callbacks: "owner",
  settings: "owner",
  sitecontrols: "owner",
  countries: "owner",
  methods: "owner",
  content: ["catalogue"],
  "inventory-surveys": ["catalogue"],
  "inventory-games": ["catalogue"],
  team: "owner",
  "audit-log": "owner",
};
function actorCan(actor: AdminActorInfo | null, permission: string): boolean {
  if (!actor) return false;
  if (actor.role === "owner") return true;
  if (actor.permissions.includes(permission)) return true;
  if (permission === "users_view") return actor.permissions.includes("users_manage");
  if (permission === "withdrawals_view")
    return actor.permissions.includes("withdrawals_approve");
  return false;
}
// #32 money-back reason choices (short, click to pick).
export const MONEY_BACK_REASON_OPTIONS = [
  { code: "illegal_activity", label: "Illegal activity" },
  { code: "multiple_accounts", label: "Multiple accounts" },
  { code: "partner_refund", label: "Partner refund" },
  { code: "wrong_credit", label: "Wrong credit" },
  { code: "duplicate_credit", label: "Duplicate credit" },
  { code: "fake_activity", label: "Fake activity" },
  { code: "policy_violation", label: "Policy violation" },
  { code: "other_reason", label: "Other reason" },
] as const;
function MoneyBackReasonChoices({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Reason for taking money back">
      {MONEY_BACK_REASON_OPTIONS.map((o) => (
        <button key={o.code} type="button" role="radio" aria-checked={value === o.code}
          onClick={() => onChange(o.code)}
          className={value === o.code
            ? "rounded-full bg-[#b3261e] px-3 py-1.5 text-xs font-bold text-white"
            : "rounded-full bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold ring-1 ring-[var(--border)]"}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
function tabVisible(actor: AdminActorInfo | null, tab: AdminTab): boolean {
  if (!actor) return false;
  if (actor.role === "owner") return true;
  const need = TAB_PERMISSIONS[tab];
  if (need === "owner") return false;
  return need.some((perm) => actorCan(actor, perm));
}

const ADMIN_TABS: { id: AdminTab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "users", label: "Users" },
  { id: "promoter-panels", label: "Promoter Panels" },
  { id: "click-ads", label: "Click Ads" },
  { id: "withdrawals", label: "Withdrawals" },
  { id: "inbox", label: "Inbox" },
  { id: "livechat", label: "Live Chat" },
  { id: "notifications", label: "Notifications" },
  { id: "face", label: "Face verification" },
  { id: "proof", label: "Proof Rewards" },
  { id: "announcements", label: "Announcements" },
  { id: "redeem", label: "Redeem Codes" },
  { id: "postbacks", label: "Postbacks" },
  { id: "callbacks", label: "Partner Callbacks" },
  { id: "settings", label: "Settings" },
  { id: "sitecontrols", label: "Site Controls" },
  { id: "countries", label: "Countries" },
  { id: "methods", label: "Withdraw Methods" },
  { id: "content", label: "Offerwalls / Surveys / Games" },
  { id: "inventory-surveys", label: "Surveys Inventory" },
  { id: "inventory-games", label: "Games Inventory" },
  { id: "team", label: "Team" },
  { id: "audit-log", label: "Audit Log" },
];

function NotifBadge({ token }: { token: string }) {
  const q = useQuery({
    queryKey: ["admin-notifications", token],
    queryFn: () => api.adminListNotifications({ adminToken: token, limit: 100 }),
  });
  if (!q.data || q.data.unreadCount === 0) return null;
  return (
    <span className="ml-1.5 rounded-full bg-[var(--gold)] px-2 py-0.5 text-xs font-semibold text-[var(--ink)]">
      {q.data.unreadCount}
    </span>
  );
}

// Admin section badges (owner order 2026-12-02): the gold pill next
// to a section shows how many new/pending items are waiting there —
// pending withdrawals, unread help messages, unread Live Chat
// messages, pending proof submissions, unreviewed "unknown_user"
// postbacks. The count is read live from the DB via adminGetOverview
// (same queryKey as the Overview tab, so nav + Overview share one
// cached fetch; it also refreshes every 30s while the panel is open
// and whenever an admin action invalidates queries). 0 = no pill.
// Private uploads (face photos, Help/proof screenshots) are fetched
// with the Admin token ONLY in the Authorization header, then shown
// through a short-lived blob: object URL (retest #72). The token must
// never ride in an image/link URL query: URLs land in browser
// history, server/proxy logs and referrers.
function isPrivateAdminBlob(url: string): boolean {
  if (!url.startsWith("/blobs/")) return false;
  let key: string;
  try {
    key = decodeURIComponent(url.slice("/blobs/".length).split(/[?#]/)[0] ?? "");
  } catch {
    return false;
  }
  return (
    key.startsWith("face-verification/") ||
    key.startsWith("help/") ||
    key.startsWith("proof/")
  );
}

async function fetchAdminBlobObjectUrl(
  url: string,
  token: string,
  signal?: AbortSignal,
): Promise<string> {
  // Strip any legacy query/fragment before fetching: the private path
  // itself is the identifier, credentials travel in the header only.
  const path = url.split(/[?#]/)[0] ?? url;
  const res = await fetch(path, {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error("Private image could not be loaded.");
  const blob = await res.blob();
  if (!blob.type.startsWith("image/"))
    throw new Error("Private image could not be loaded.");
  return URL.createObjectURL(blob);
}

function AdminPrivateImage({
  url,
  token,
  alt,
  className,
}: {
  url: string;
  token: string;
  alt: string;
  className?: string;
}) {
  const privateBlob = isPrivateAdminBlob(url);
  const [objectUrl, setObjectUrl] = useState("");
  useEffect(() => {
    if (!privateBlob) {
      setObjectUrl("");
      return;
    }
    const controller = new AbortController();
    let created = "";
    setObjectUrl("");
    void fetchAdminBlobObjectUrl(url, token, controller.signal)
      .then((next) => {
        if (controller.signal.aborted) {
          URL.revokeObjectURL(next);
          return;
        }
        created = next;
        setObjectUrl(next);
      })
      .catch(() => {
        if (!controller.signal.aborted) setObjectUrl("");
      });
    return () => {
      controller.abort();
      if (created) URL.revokeObjectURL(created);
    };
  }, [privateBlob, token, url]);
  return (
    <SafeImage
      src={privateBlob ? objectUrl : url}
      alt={alt}
      className={className}
    />
  );
}

function AdminPrivateImageLink({
  url,
  token,
  className,
  ariaLabel,
  children,
}: {
  url: string;
  token: string;
  className?: string;
  ariaLabel?: string;
  children: ReactNode;
}) {
  if (!isPrivateAdminBlob(url)) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className={className}
        aria-label={ariaLabel}
      >
        {children}
      </a>
    );
  }
  return (
    <a
      href="#"
      target="_blank"
      rel="noreferrer"
      className={className}
      aria-label={ariaLabel}
      onClick={(e) => {
        e.preventDefault();
        // Open synchronously so popup blockers allow the tab, then
        // point it at the fetched blob: URL (no token anywhere).
        const opened = window.open("", "_blank");
        if (opened) opened.opener = null;
        void fetchAdminBlobObjectUrl(url, token)
          .then((objectUrl) => {
            if (opened) opened.location.replace(objectUrl);
            else window.location.assign(objectUrl);
            // Give the new tab time to load before releasing it.
            window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
          })
          .catch(() => opened?.close());
      }}
    >
      {children}
    </a>
  );
}

function AdminSectionBadge({ token, tab }: { token: string; tab: AdminTab }) {
  const q = useQuery({
    queryKey: ["admin-overview", token],
    queryFn: () => api.adminGetOverview({ adminToken: token }),
    refetchInterval: 30000,
  });
  const stats = q.data?.stats;
  if (!stats) return null;
  const count =
    tab === "withdrawals"
      ? stats.pendingWithdrawals
      : tab === "inbox"
        ? stats.unreadMessages
        : tab === "livechat"
          ? stats.unreadChatMessages
          : tab === "proof"
            ? stats.pendingProofs
            : tab === "face"
              ? stats.pendingFaceVerifications
              : tab === "postbacks"
              ? stats.unreviewedUnknownPostbacks
              : 0;
  if (count === 0) return null;
  return (
    <span className="ml-1.5 rounded-full bg-[var(--gold)] px-2 py-0.5 text-xs font-semibold text-[var(--ink)]">
      {count}
    </span>
  );
}

// Strict money parse (audit fix #19): parseFloat accepted "1abc"
// as $1 and "1e3" as $1000. Only a plain amount counts now —
// digits with an optional 1–2 decimal places, nothing else.
function toCents(dollars: string): number | null {
  const t = dollars.trim();
  const m = /^(?:(\d+)(?:\.(\d{0,2}))?|\.(\d{1,2}))$/.exec(t);
  if (!m) return null;
  const whole = m[1] ? Number(m[1]) : 0;
  const frac = (m[2] ?? m[3] ?? "").padEnd(2, "0");
  const cents = whole * 100 + Number(frac || "0");
  return Number.isSafeInteger(cents) ? cents : null;
}

// Click Ads gross (owner order 2026-12-12): dollars → millicents
// (thousandths of a cent). $0.002 = 200 millicents.
function toMillicents(dollars: string): number | null {
  const t = dollars.trim();
  const m = /^(?:(\d+)(?:\.(\d{0,5}))?|\.(\d{1,5}))$/.exec(t);
  if (!m) return null;
  const whole = m[1] ? Number(m[1]) : 0;
  const frac = (m[2] ?? m[3] ?? "").padEnd(5, "0");
  const milli = whole * 100000 + Number(frac || "0");
  return Number.isSafeInteger(milli) ? milli : null;
}

// Admin search (owner order 2026-12-04): the panel has 23 tabs and
// the owner had to open each one to find things. This bar sits at
// the top of the panel; typing filters the static index in
// adminSearch.ts, and picking a result jumps straight to that tab
// (and scrolls to the field or section when one is given).

// Briefly ring the element a search result jumped to, so the owner
// sees exactly where he landed. Restores the element's own style.
function flashAdminTarget(el: HTMLElement): void {
  const prevOutline = el.style.outline;
  const prevBoxShadow = el.style.boxShadow;
  el.style.outline = "3px solid var(--gold)";
  el.style.boxShadow = "0 0 0 6px rgba(247, 203, 5, 0.25)";
  window.setTimeout(() => {
    el.style.outline = prevOutline;
    el.style.boxShadow = prevBoxShadow;
  }, 2200);
}

function AdminSearchBar({ onNavigate, allowedTabs, isOwner }: { onNavigate: (tab: AdminTab, anchor?: string) => void; allowedTabs?: ReadonlySet<string> | null; isOwner?: boolean }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const results = searchAdmin(query, 8, allowedTabs, isOwner);
  useEscapeClose(open, () => setOpen(false));

  // Close the dropdown when the owner clicks anywhere else.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open ]);

  const pick = (entry: AdminSearchEntry) => {
    setQuery("");
    setOpen(false);
    setActive(0);
    // Audit #17: a stale search entry pointing at a removed tab
    // (the old "deploy" entries) opened a blank panel. Only ever
    // navigate to a tab that really exists.
    if (!ADMIN_TABS.some((t) => t.id === entry.tab)) return;
    onNavigate(entry.tab as AdminTab, entry.anchor);
  };

  const tabLabel = (tab: string) => ADMIN_TABS.find((t) => t.id === tab)?.label ?? tab;

  return (
    <div ref={boxRef} className="relative">
      <div className="flex items-center gap-2 rounded-full bg-[var(--surface-2)] px-4 py-2.5 ring-1 ring-[var(--border)] focus-within:ring-[var(--brand)]">
        {Icons.search("h-4 w-4 shrink-0 text-[var(--dim)]")}
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setQuery("");
              setOpen(false);
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(results.length - 1, a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(0, a - 1));
            } else if (e.key === "Home" && open && query.trim() !== "") {
              e.preventDefault();
              setActive(0);
            } else if (e.key === "End" && open && query.trim() !== "") {
              e.preventDefault();
              setActive(Math.max(0, results.length - 1));
            } else if (e.key === "Enter") {
              const entry = results[active];
              if (entry) pick(entry);
            }
          }}
          placeholder="Search settings, sections…"
          aria-label="Search the admin panel"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open && query.trim() !== ""}
          aria-controls="admin-search-results"
          aria-activedescendant={
            open && query.trim() !== "" && results[active]
              ? `admin-search-option-${active}`
              : undefined
          }
          className="w-full bg-transparent text-sm font-normal outline-none placeholder:text-[var(--dim)]"
        />
        {query !== "" && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setOpen(false);
            }}
            aria-label="Clear search"
            className="shrink-0 rounded-full px-2 text-sm font-semibold text-[var(--dim)] hover:text-[var(--text)]"
          >
            ×
          </button>
        )}
      </div>
      {open && query.trim() !== "" && (
        <div className="absolute left-0 right-0 z-30 mt-2 overflow-hidden rounded-2xl bg-[var(--surface)] shadow-lg ring-1 ring-[var(--border)]">
          {results.length === 0 ? (
            <p className="px-4 py-3 text-sm text-[var(--dim)]">No matches — try another word.</p>
          ) : (
            <ul role="listbox" id="admin-search-results" aria-label="Search results">
              {results.map((r, i) => (
                <li key={`${r.tab}-${r.label}`} role="presentation">
                  <button
                    type="button"
                    role="option"
                    id={`admin-search-option-${i}`}
                    aria-selected={i === active}
                    tabIndex={-1}
                    onClick={() => pick(r)}
                    onMouseEnter={() => setActive(i)}
                    className={`flex w-full flex-col items-start px-4 py-2.5 text-left ${
                      i === active ? "bg-[var(--surface-2)]" : ""
                    }`}
                  >
                    <span className="text-sm font-semibold">{r.label}</span>
                    <span className="text-xs text-[var(--dim)]">{tabLabel(r.tab)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

// Daily Contest ladder at the $20.00 default total (rank 1..30, cents).
// Mirrors dailyContestLadder in server/src/actions.ts: scale each rung
// to the given total, round to cents, put the rounding drift on rank 1
// so the ladder always sums to exactly the total.
const DAILY_CONTEST_BASE_LADDER_CENTS = [
  400, 250, 150, 120, 80,
  60, 60, 60, 60, 60,
  50, 50, 50, 50, 50,
  40, 40, 40, 40, 40,
  30, 30, 30, 30, 30,
  20, 20, 20, 20, 20,
];

function dailyContestLadderPreview(totalCents: number): number[] {
  if (totalCents <= 0) return DAILY_CONTEST_BASE_LADDER_CENTS.map(() => 0);
  const scaled = DAILY_CONTEST_BASE_LADDER_CENTS.map((c) =>
    Math.round((c * totalCents) / 2000),
  );
  scaled[0] = (scaled[0] ?? 0) + (totalCents - scaled.reduce((s, c) => s + c, 0));
  return scaled;
}

// Affiliate Contest ladder at the $50.00 default total (rank 1..30, cents).
// Mirrors affiliateContestLadder in server/src/actions.ts: scale each rung
// to the given total, round to cents, put the rounding drift on rank 1
// so the ladder always sums to exactly the total.
const AFFILIATE_CONTEST_BASE_LADDER_CENTS = [
  1000, 625, 375, 300, 200,
  150, 150, 150, 150, 150,
  125, 125, 125, 125, 125,
  100, 100, 100, 100, 100,
  75, 75, 75, 75, 75,
  50, 50, 50, 50, 50,
];

function affiliateContestLadderPreview(totalCents: number): number[] {
  if (totalCents <= 0) return AFFILIATE_CONTEST_BASE_LADDER_CENTS.map(() => 0);
  const scaled = AFFILIATE_CONTEST_BASE_LADDER_CENTS.map((c) =>
    Math.round((c * totalCents) / 5000),
  );
  scaled[0] = (scaled[0] ?? 0) + (totalCents - scaled.reduce((s, c) => s + c, 0));
  return scaled;
}

export function Admin() {
  const [adminLang, pickAdminLang] = useAdminLang();
  const langRootRef = useAdminLangDom(adminLang);
  const [token, setToken] = useState<string | null>(() => getAdminToken());
  // The open tab survives a remount (e.g. saving new route words in
  // Settings jumps the hash to the new Admin word) so the owner
  // lands back on the same tab instead of Overview.
  const [tab, setTabState] = useState<AdminTab>(() => {
    try {
      const saved = window.sessionStorage.getItem("tapone3.adminTab");
      if (saved && ADMIN_TABS.some((t) => t.id === saved))
        return saved as AdminTab;
    } catch {
      /* storage unavailable */
    }
    return "overview";
  });
  const setTab = useCallback((next: AdminTab) => {
    setTabState(next);
    try {
      window.sessionStorage.setItem("tapone3.adminTab", next);
    } catch {
      /* storage unavailable */
    }
  }, []);

  // Admin search (owner order 2026-12-04): jump to a tab, then to
  // the field/section the result points at. The tab's content
  // renders after the switch (and its queries load), so retry until
  // the element exists. No anchor = just open the tab, scrolled up.
  const goTo = useCallback((next: AdminTab, anchor?: string) => {
    setTab(next);
    if (!anchor) {
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
      return;
    }
    let tries = 0;
    const tick = () => {
      const el = document.getElementById(anchor);
      if (el) {
        el.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
        flashAdminTarget(el);
        return;
      }
      if (++tries < 15) window.setTimeout(tick, 150);
    };
    window.setTimeout(tick, 50);
  }, []);

  // Admin stays in USD (owner order 2026-12-02): the display
  // currency is a per-USER choice for the signed-in dashboard only.
  // Reset on mount so a user who just came from their dashboard
  // (PKR/INR/…) never sees converted amounts here.
  useEffect(() => {
    resetDisplayMoney();
  }, []);

  // Helper roles (#24): who this session belongs to. A dead/expired
  // session (or a helper switched off) fails here and returns to
  // the sign-in screen instead of a half-broken panel.
  const me = useQuery({
    queryKey: ["admin-me", token],
    queryFn: () => api.adminGetMe({ adminToken: token ?? "" }),
    enabled: !!token,
    retry: false,
    refetchInterval: 60000,
  });
  const actor: AdminActorInfo | null = me.data ?? null;
  // Show/Hide switches: Admin tabs bhi Site Controls se hide ho
  // sakte hain (Site Controls khud locked). Hidden tab menu/search
  // se gayab, peeche ka kaam/recording chalta rehta hai; purana
  // saved tab hidden ho to pehle visible tab par land.
  const overviewForControls = useQuery({
    queryKey: ["admin-overview", token],
    queryFn: () => api.adminGetOverview({ adminToken: token ?? "" }),
    enabled: !!token,
  });
  useEffect(() => {
    setVisibilityControls(overviewForControls.data?.settings?.siteControls);
  }, [overviewForControls.data?.settings?.siteControls]);
  // Fix 7 (2026-12-20): helper ko Overview tick na ho to
  // adminGetOverview fail hota tha aur Site Controls ki setting
  // helper tak pohanchti hi nahi thi — hidden Admin tab helper
  // ko dikhta aur khulta tha. adminGetMe har actor ko milta
  // hai, is liye controls wahan se bhi set hote hain.
  useEffect(() => {
    setVisibilityControls(me.data?.siteControls);
  }, [me.data?.siteControls]);
  const visControls = useVisibilityControls();
  const visibleTabs = ADMIN_TABS.filter(
    (t) => tabVisible(actor, t.id) && isShown(visControls, `admin.tab.${t.id}`),
  );
  const activeTab: AdminTab | undefined = visibleTabs.some((t) => t.id === tab)
    ? tab
    : visibleTabs[0]?.id;
  useEffect(() => {
    // Fix 37: purana Admin token cookie mein shift, storage marker.
    if (me.data && token && token !== "__cookie__") setAdminToken(token);
  }, [me.data, token]);
  useEffect(() => {
    if (me.isError && token) {
      setAdminToken(null);
      setToken(null);
    }
  }, [me.isError, token]);

  if (!token) {
    return (
      <AdminLogin
        onLogin={(t) => {
          setAdminToken(t);
          setToken(t);
        }}
      />
    );
  }

  const signOut = () => {
    // Server-side sign-out too (#24): the session row dies, not
    // just this browser's copy of the token.
    void api.adminLogout({ adminToken: token }).catch(() => {});
    setAdminToken(null);
    setToken(null);
    // Owner order 2026-11-20: logging out of the panel goes to the
    // public homepage (Start earning now / Sign in), never straight
    // back to the admin login screen.
    goHome();
  };

  // Admin background (owner order 2026-12-08): the whole Admin panel
  // (all 23 tabs) sits on white (peach reverted 2026-12-08, owner order), same-to-same
  // as History / Survey Partners. Page background only — cards, header,
  // buttons, text and tables stay exactly as they are. The user
  // Dashboard is NOT touched (it keeps its Demo 7 white --dash-bg).
  return (
    <div ref={langRootRef} className="min-h-screen bg-white text-[var(--text)]">
      <header className="border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3.5">
          <span className="flex items-center gap-3">
            <Wordmark />
            <Gate id="admin.shell.title-badge" group="Admin Panel — Shell" label="ADMIN PANEL title badge">
            <span className="rounded-full bg-[var(--gold)] px-2.5 py-1 text-xs font-semibold text-[var(--ink)]">
              {actor?.role === "helper"
                ? `ADMIN PANEL · ${actor.username}`
                : "ADMIN PANEL"}
            </span>
            </Gate>
          </span>
          {/* Owner 2026-12-19: globe beech mein nahi — Logout ke
              saamne, side par, mobile aur laptop dono. */}
          <span className="ms-auto flex items-center gap-2.5">
            <Gate id="admin.shell.globe" group="Admin Panel — Shell" label="Language globe"><AdminLangGlobe lang={adminLang} onPick={pickAdminLang} /></Gate>
            <button
              type="button"
              onClick={signOut}
              aria-label="Log out of the admin panel"
              className="flex items-center gap-2 rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)]"
            >
              {Icons.logout("h-4 w-4")} Logout
            </button>
          </span>
        </div>
        {actor && visibleTabs.length > 0 && (
          <Gate id="admin.shell.search" group="Admin Panel — Shell" label="Admin search bar">
          <div className="mx-auto max-w-6xl px-4 pb-3">
            <AdminSearchBar
              onNavigate={goTo}
              allowedTabs={new Set(visibleTabs.map((t) => t.id))}
              isOwner={actor.role === "owner"}
            />
          </div>
          </Gate>
        )}
        {/* Fix #63: tabs wrap onto as many rows as needed instead of
            hiding off the side behind a horizontal scroll with no
            hint — every tab is visible at once, mobile and laptop.
            Button size/labels/order unchanged. */}
        <nav className="mx-auto flex max-w-6xl flex-wrap gap-1.5 px-4 pb-3" aria-label="Admin">
          {visibleTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={activeTab === t.id ? "page" : undefined}
              className={`whitespace-nowrap rounded-full px-4 py-2 text-sm font-semibold transition ${
                activeTab === t.id ? "bg-[var(--brand)] text-white" : "bg-[var(--surface-2)] text-[var(--dim)] hover:text-[var(--text)]"
              }`}
            >
              {t.label}
              <Gate id="admin.shell.nav-badges" group="Admin Panel — Shell" label="Tab count badges">{t.id === "notifications" && <NotifBadge token={token} />}</Gate>
              <Gate id="admin.shell.nav-badges" group="Admin Panel — Shell" label="Tab count badges">
              {actorCan(actor, "overview") &&
                (t.id === "withdrawals" ||
                  t.id === "inbox" ||
                  t.id === "livechat" ||
                  t.id === "proof" ||
                  t.id === "face" ||
                  t.id === "postbacks") && (
                  <AdminSectionBadge token={token} tab={t.id} />
                )}
              </Gate>
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto w-full max-w-6xl px-3 py-5 pb-16 sm:px-4 sm:py-6">
        {!actor ? (
          <p className="text-sm text-[var(--dim)]">Loading…</p>
        ) : visibleTabs.length === 0 ? (
          <Gate id="admin.shell.helper-message" group="Admin Panel — Shell" label="Helper no-section message">
          <section className="rounded-3xl bg-[var(--surface)] p-6 ring-1 ring-[var(--border)]">
            <h1 className="font-display text-xl font-bold">
              No section ticked yet
            </h1>
            <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
              Your helper account has no section switched on yet. Ask the
              owner to tick your sections in Admin → Team, then sign in
              again.
            </p>
          </section>
          </Gate>
        ) : null}
        <Gate id="admin.tab.overview" group="Admin Panel — Tabs" label="Overview tab">{activeTab === "overview" && <Overview token={token} actor={actor} onAuthFail={signOut} />}</Gate>
        <Gate id="admin.tab.users" group="Admin Panel — Tabs" label="Users tab">{activeTab === "users" && (<>{actor?.role === "owner" && <DeleteRequestsPanel token={token} />}<UsersTab token={token} actor={actor} /></>)}</Gate>
        <Gate id="admin.tab.promoter-panels" group="Admin Panel — Tabs" label="Promoter Panels tab">{activeTab === "promoter-panels" && <PromoterPanelsTab token={token} />}</Gate>
        <Gate id="admin.tab.click-ads" group="Admin Panel — Tabs" label="Click Ads tab">{activeTab === "click-ads" && <ClickAdsAdminTab token={token} actor={actor} />}</Gate>
        <Gate id="admin.tab.withdrawals" group="Admin Panel — Tabs" label="Withdrawals tab">{activeTab === "withdrawals" && <WithdrawalsTab token={token} actor={actor} onOpenFaceTab={() => setTab("face")} />}</Gate>
        <Gate id="admin.tab.methods" group="Admin Panel — Tabs" label="Withdraw Methods tab">{activeTab === "methods" && <WithdrawMethodsTab token={token} />}</Gate>
        <Gate id="admin.tab.content" group="Admin Panel — Tabs" label="Offerwalls / Surveys / Games tab">{activeTab === "content" && <ContentTab token={token} actor={actor} />}</Gate>
        <Gate id="admin.tab.inventory-surveys" group="Admin Panel — Tabs" label="Surveys Inventory tab">{activeTab === "inventory-surveys" && <SurveysInventoryTab token={token} />}</Gate>
        <Gate id="admin.tab.inventory-games" group="Admin Panel — Tabs" label="Games Inventory tab">{activeTab === "inventory-games" && <GamesInventoryTab token={token} />}</Gate>
        <Gate id="admin.tab.inbox" group="Admin Panel — Tabs" label="Inbox tab">{activeTab === "inbox" && <InboxTab token={token} actor={actor} />}</Gate>
        <Gate id="admin.tab.livechat" group="Admin Panel — Tabs" label="Live Chat tab">{activeTab === "livechat" && <LiveChatTab token={token} actor={actor} />}</Gate>
        <Gate id="admin.tab.notifications" group="Admin Panel — Tabs" label="Notifications tab">{activeTab === "notifications" && <NotificationsTab token={token} onOpenFaceTab={() => setTab("face")} />}</Gate>
        <Gate id="admin.tab.announcements" group="Admin Panel — Tabs" label="Announcements tab">{activeTab === "announcements" && <AnnouncementsTab token={token} actor={actor} />}</Gate>
        <Gate id="admin.tab.countries" group="Admin Panel — Tabs" label="Countries tab">{activeTab === "countries" && <CountriesTab token={token} />}</Gate>
        <Gate id="admin.tab.postbacks" group="Admin Panel — Tabs" label="Postbacks tab">{activeTab === "postbacks" && <PostbacksTab token={token} actor={actor} />}</Gate>
        <Gate id="admin.tab.callbacks" group="Admin Panel — Tabs" label="Partner Callbacks tab">{activeTab === "callbacks" && <PartnerCallbacksTab token={token} />}</Gate>
        <Gate id="admin.tab.settings" group="Admin Panel — Tabs" label="Settings tab">{activeTab === "settings" && <SettingsTab token={token} />}</Gate>
        {activeTab === "sitecontrols" && <SiteControlsTab token={token} />}
        <Gate id="admin.tab.redeem" group="Admin Panel — Tabs" label="Redeem Codes tab">{activeTab === "redeem" && <RedeemCodesTab token={token} />}</Gate>
        <Gate id="admin.tab.proof" group="Admin Panel — Tabs" label="Proof Rewards tab">{activeTab === "proof" && <ProofRewardsTab token={token} />}</Gate>
        <Gate id="admin.tab.face" group="Admin Panel — Tabs" label="Face verification tab">{activeTab === "face" && <FaceVerificationTab token={token} actor={actor} />}</Gate>
        <Gate id="admin.tab.team" group="Admin Panel — Tabs" label="Team tab">{activeTab === "team" && <TeamTab token={token} />}</Gate>
        <Gate id="admin.tab.audit-log" group="Admin Panel — Tabs" label="Audit Log tab">{activeTab === "audit-log" && <AuditLogTab token={token} />}</Gate>

        {/* Owner 2026-12-19: neeche wala Logout hata diya — sirf upar wala Logout rahega. */}
      </main>
    </div>
  );
}

// Owner 2026-12-19: language select sirf Admin ke ANDAR, upar
// chhota globe — login page par nahi. Click par English /
// Roman Urdu, choice yaad rehti hai (localStorage).
function AdminLangGlobe({ lang, onPick }: { lang: AdminLang; onPick: (l: AdminLang) => void }) {
  const [open, setOpen] = useState(false);
  useEscapeClose(open, () => setOpen(false));
  return (
    <span className="relative">
      <button type="button" aria-label="Language" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="touch-hit relative flex aspect-square h-8 w-8 min-h-0 min-w-0 flex-none items-center justify-center rounded-full bg-[var(--surface)] p-0 leading-none text-[var(--brand)] ring-1 ring-[var(--brand)] transition hover:bg-orange-50">
        {Icons.globe("block h-[18px] w-[18px] flex-none")}
      </button>
      {open && (
        <>
          <span aria-hidden="true" className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} />
          <span role="menu" className="absolute right-0 z-50 mt-2 block w-44 max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl bg-[var(--surface)] shadow-xl ring-1 ring-[var(--border)]">
            {(["en", "ur-Latn"] as const).map((l) => (
              <button key={l} type="button" role="menuitemradio" aria-checked={lang === l}
                onClick={() => { onPick(l); setOpen(false); }}
                className={`flex w-full items-center gap-2 px-4 py-3 text-start text-sm font-semibold ${lang === l ? "bg-orange-50 text-[var(--brand-deep)]" : "text-[var(--text)]"}`}>
                {l === "en" ? "English" : "Roman Urdu"}
                {lang === l && <span className="ms-auto" aria-hidden="true">✓</span>}
              </button>
            ))}
          </span>
        </>
      )}
    </span>
  );
}

function AdminLogin({ onLogin }: { onLogin: (token: string) => void }) {
  const [adminLang] = useAdminLang();
  const langRootRef = useAdminLangDom(adminLang);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Security question second step (fix #45): the server returns the
  // question only after a correct password; then the owner answers
  // it (or uses the one-time recovery code) to finish signing in.
  const [question, setQuestion] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  // TOTP 2FA (#78): after password (+ question), authenticator code.
  const [totpStage, setTotpStage] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [useTotpRecovery, setUseTotpRecovery] = useState(false);
  const login = useMutation({
    mutationFn: async () =>
      api.adminLogin({
        username: username.trim(),
        password,
        ...(question
          ? useRecovery
            ? { recoveryCode: answer }
            : { securityAnswer: answer }
          : {}),
        ...(totpStage
          ? useTotpRecovery
            ? { totpRecoveryCode: totpCode }
            : { totpCode }
          : {}),
      }),
    onSuccess: (r) => {
      if (r.token) onLogin(r.token);
      else if (r.totpRequired) {
        setTotpStage(true);
        setTotpCode("");
        setUseTotpRecovery(false);
      } else if (r.securityQuestion) {
        setQuestion(r.securityQuestion);
        setAnswer("");
        setUseRecovery(false);
      }
    },
    onError: (e) => setError(e.message),
  });
  return (
    <div ref={langRootRef} className="flex min-h-screen items-center justify-center bg-white px-4">
      <form
        className="w-full max-w-sm rounded-3xl bg-[var(--surface)] p-6 text-[var(--text)] shadow-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          login.mutate();
        }}
      >
        <Wordmark />
        <p className="mt-4 font-display text-xl font-semibold">Admin sign in</p>
        <p className="mt-1 text-sm text-[var(--dim)]">Sign in with your username and password.</p>
        {totpStage ? (
          <div className="mt-5">
            <p className="text-sm font-semibold">Authenticator code</p>
            <p className="mt-1 text-sm text-[var(--dim)]">Enter the 6-digit code from your authenticator app.</p>
            <label htmlFor="adm-totp" className="mt-3 block text-sm font-normal">
              {useTotpRecovery ? "Recovery code" : "6-digit code"}
            </label>
            <input id="adm-totp" inputMode={useTotpRecovery ? "text" : "numeric"} autoComplete="one-time-code" autoFocus
              value={totpCode} onChange={(e) => setTotpCode(e.target.value)}
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]" />
            <button type="button" onClick={() => { setUseTotpRecovery(!useTotpRecovery); setTotpCode(""); setError(null); }}
              className="mt-2 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">
              {useTotpRecovery ? "Use authenticator code instead" : "Lost your phone? Use a recovery code"}
            </button>
            {useTotpRecovery && <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">Each recovery code works once. Two-factor stays on.</p>}
          </div>
        ) : !question ? (
          <>
            <div className="mt-5">
              <label htmlFor="adm-user" className="text-sm font-normal">
                Username
              </label>
              <input
                id="adm-user"
                {...FIELDS.adminLogin.username}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
              />
            </div>
            <div className="mt-3">
              <label htmlFor="adm-pass" className="text-sm font-normal">
                Password
              </label>
              <input
                id="adm-pass"
                type="password"
                {...FIELDS.adminLogin.password}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
              />
            </div>
          </>
        ) : (
          <div className="mt-5">
            <p className="text-sm font-semibold">Security question</p>
            <p className="mt-1 text-sm text-[var(--dim)]">{question}</p>
            <label htmlFor="adm-answer" className="mt-3 block text-sm font-normal">
              {useRecovery ? "Recovery code" : "Your answer"}
            </label>
            <input
              id="adm-answer"
              type="password"
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              autoComplete="off"
              autoFocus
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
            />
            <button
              type="button"
              onClick={() => { setUseRecovery(!useRecovery); setAnswer(""); setError(null); }}
              className="mt-2 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]"
            >
              {useRecovery ? "Use the answer instead" : "Forgot the answer? Use recovery code"}
            </button>
            {useRecovery && (
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                The recovery code works once and turns the security
                question off — set a new one from Admin → Settings.
              </p>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={login.isPending || (!!question && !totpStage && answer.trim() === "") || (totpStage && totpCode.trim() === "")}
          className="mt-5 w-full rounded-full bg-[var(--brand)] px-5 py-3 font-display text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {login.isPending ? "Signing in…" : question || totpStage ? "Verify & sign in" : "Sign in"}
        </button>
        {(question || totpStage) && (
          <button
            type="button"
            onClick={() => { setQuestion(null); setAnswer(""); setUseRecovery(false); setTotpStage(false); setTotpCode(""); setError(null); }}
            className="mt-3 w-full text-center text-sm font-medium text-[var(--dim)]"
          >
            Back
          </button>
        )}
      </form>
    </div>
  );
}

// CSV download (owner order 2026-12-17): Users / Withdrawals as an
// Excel-openable .csv that follows the list on screen (current
// search + status filter), all matching rows. Token rides in the
// Authorization header only, same as the backup download.
function CsvDownloadButton({
  token,
  kind,
  search,
  status,
  onError,
}: {
  token: string;
  kind: "users" | "withdrawals";
  search: string;
  status?: string;
  onError: (message: string) => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const download = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const params = new URLSearchParams({ kind, search });
      if (status) params.set("status", status);
      const res = await fetch(`/admin-csv?${params.toString()}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        throw new Error(data?.error?.message ?? "download failed");
      }
      const blob = await res.blob();
      const name =
        /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ??
        `tapone-${kind}.csv`;
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = name;
      a.click();
      URL.revokeObjectURL(objectUrl);
    } catch {
      onError("CSV download failed. Please try again.");
    } finally {
      setDownloading(false);
    }
  };
  return (
    <button
      type="button"
      onClick={() => download()}
      disabled={downloading}
      className="rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-semibold disabled:opacity-60"
    >
      {downloading ? "Preparing…" : "Download CSV"}
    </button>
  );
}

// --------------------------------------------------------------- overview

// Full backup + restore (fix #12): backup ZIP carries the database
// AND every photo; restore uploads are checked and staged server-side
// and apply on the next restart, keeping current data as safety copy.
function EmailProviderSwitch({ token }: { token: string }) {
  const [msg, setMsg] = useState<string | null>(null);
  const setProvider = useMutation({
    mutationFn: async (provider: "resend" | "fallback") => api.adminSetEmailProvider({ adminToken: token, provider }),
    onSuccess: (r) => setMsg(r.provider === "fallback" ? (r.fallbackConfigured ? "Email fallback route is ON." : "Fallback is selected but EMAIL_FALLBACK_API_URL/KEY are not set on the server — set them first; Resend will keep working until then.") : "Email is on Resend."),
    onError: (e) => setMsg(e.message),
  });
  return (
    <Gate id="admin.overview.email-route" group="Admin Panel — Overview" label="Email route box">
    <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
      <h2 className="font-display text-lg font-semibold">Email route</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">If one company stops, the second route is ready. Also download a backup every week to another place (phone/Drive).</p>
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={() => setProvider.mutate("resend")} className="rounded-full bg-[var(--surface-2)] px-5 py-2.5 text-sm font-semibold">Resend</button>
        <button type="button" onClick={() => setProvider.mutate("fallback")} className="rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white">Second route (fallback)</button>
      </div>
      {msg && <p className="mt-2 text-sm">{msg}</p>}
    </section>
    </Gate>
  );
}
function BackupSection({ token }: { token: string }) {
  // Retest #68: daily scheduled encrypted backup status.
  const [scheduled, setScheduled] = useState<{
    configuredOffsiteDir: boolean;
    mirrorConfigured?: boolean;
    mirrorCount?: number;
    mirrorLatestAt?: string | null;
    encryptionConfigured: boolean;
    count: number;
    latestAt: string | null;
    keep: number;
    intervalHours: number;
    storage?: "configured-folder" | "same-server";
    stale?: boolean;
    nextExpectedAt?: string | null;
    usage?: { dbBytes: number; blobsBytes: number; backupBytes: number; diskFreeBytes: number | null; warning: "ok" | "near" | "critical"; message: string };
    backupParts?: { totalBytes: number; backupId?: string; createdAt?: string; wholeTooLarge?: boolean; parts: { index: number; total: number; bytes: number }[] } | null;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/admin-backup-status", {
      headers: { authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (alive && data?.data) setScheduled(data.data);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [token]);
  const [files, setFiles] = useState<File[]>([]); const file = files[0] ?? null;
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Audit fix #11: download with the token in the Authorization
  // header, never in the URL (history/logs/referrer would keep it,
  // and this file is the whole database).
  const download = async (part = 0) => {
    if (downloading) return;
    setDownloading(true);
    setMessage(null);
    try {
      // Fix19 #1: saaray parts ek hi set ID ke saath — warna
      // restore kabhi complete nahi hota. Status se mila ID wapas
      // bhejte hain taake beech mein restart bhi set na tode.
      const setParams =
        part > 0 && scheduled?.backupParts?.backupId
          ? `&backupId=${encodeURIComponent(scheduled.backupParts.backupId)}&createdAt=${encodeURIComponent(scheduled.backupParts.createdAt ?? "")}`
          : "";
      const res = await fetch(part > 0 ? `/admin-backup?part=${part}${setParams}` : "/admin-backup", {
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as
          | { error?: { message?: string } }
          | null;
        throw new Error(data?.error?.message ?? "download failed");
      }
      const blob = await res.blob();
      const name =
        /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ??
        "tapone-backup.zip";
      const objectUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objectUrl;
      a.download = name;
      a.click();
      URL.revokeObjectURL(objectUrl);
    } catch (err) {
      setMessage(
        err instanceof Error && err.message !== "download failed"
          ? err.message
          : "Backup download failed. Please try again.",
      );
    } finally {
      setDownloading(false);
    }
  };
  const restore = async () => {
    if (!file || busy) return;
    if (!window.confirm("Restore this backup? It applies after one restart/redeploy. The current data is kept as a safety copy."))
      return;
    setBusy(true);
    setMessage(null);
    try {
      let res: Response | null = null;
      for (const f of files) {
        res = await fetch("/admin-restore", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: f,
        });
        if (!res.ok) break;
      }
      if (!res) return;
      let data = (await res.json().catch(() => null)) as
        | { message?: string; error?: { message?: string } }
        | null;
      // #28 old-backup double-pay warning: owner confirms once more.
      if (!res.ok && data?.error?.message?.startsWith("OLD_BACKUP_WARNING:")) {
        const warning = data.error.message.replace("OLD_BACKUP_WARNING: ", "");
        if (!window.confirm(`Warning — old backup:\n\n${warning}\n\nRestore this old backup anyway?`)) {
          setMessage("Restore cancelled. Nothing was changed.");
          return;
        }
        for (const f of files) {
          res = await fetch("/admin-restore", {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "x-tapone-confirm-old-restore": "1" },
            body: f,
          });
          if (!res.ok) break;
        }
        data = (await res.json().catch(() => null)) as
          | { message?: string; error?: { message?: string } }
          | null;
      }
      setMessage(
        res.ok
          ? (data?.message ?? "Backup ready. Restart/redeploy once to apply it.")
          : (data?.error?.message ?? "Restore failed. Nothing was changed."),
      );
    } catch {
      setMessage("Restore failed. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Gate id="admin.overview.backup" group="Admin Panel — Overview" label="Database backup box">
    <section id="ov-backup" className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="Database backup">
      <h2 className="font-display text-lg font-semibold">Database backup</h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
        Download one encrypted backup (.zip.enc) with the whole TapOne
        database and every uploaded photo — profile, face verification,
        help and proof pictures. It can only be opened by this site with
        its server encryption key, so keep that key safe too; if the site
        ever breaks, this file brings everything back.
      </p>
      {scheduled?.backupParts?.wholeTooLarge ? null : (
        <button
          type="button"
          disabled={downloading}
          onClick={() => download(0)}
          className="mt-4 inline-block rounded-full bg-[#f77419] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
        >
          {downloading ? "Preparing…" : "Download backup"}
        </button>
      )}
      {scheduled?.backupParts && scheduled.backupParts.parts.length > 1 ? (
        <div className="mt-3 max-w-2xl rounded-xl bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          <p className="font-semibold">The backup is large — download it in {scheduled.backupParts.parts.length} parts (keep all parts together; restore needs every part):</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {scheduled.backupParts.parts.map((part) => (
              <button key={part.index} type="button" disabled={downloading} onClick={() => download(part.index)}
                className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50">
                Part {part.index}/{part.total} ({Math.max(1, Math.round(part.bytes / 1048576))} MB)
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {scheduled?.usage ? (
        <div className={`mt-3 max-w-2xl rounded-xl px-4 py-3 text-sm ${scheduled.usage.warning === "ok" ? "bg-[var(--surface-2)] text-[var(--dim)]" : "bg-amber-500/10 font-medium text-amber-800 dark:text-amber-300"}`} role={scheduled.usage.warning === "ok" ? undefined : "alert"}>
          <p>Server usage — Database {Math.max(1, Math.round(scheduled.usage.dbBytes / 1048576))} MB · Photos {Math.round(scheduled.usage.blobsBytes / 1048576)} MB · Backups {Math.round(scheduled.usage.backupBytes / 1048576)} MB{scheduled.usage.diskFreeBytes != null ? ` · Disk free ${Math.round(scheduled.usage.diskFreeBytes / 1048576)} MB` : ""}</p>
          <p className="mt-1">{scheduled.usage.message}</p>
        </div>
      ) : null}
      {scheduled ? (
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
          Automatic backup: every {scheduled.intervalHours} hours, newest{" "}
          {scheduled.keep} copies kept
          {scheduled.latestAt
            ? ` — latest ${new Date(scheduled.latestAt).toLocaleString()} (${scheduled.count} on the server)`
            : " — first copy is made shortly after the server starts"}
          .{" "}
          {!scheduled.encryptionConfigured
            ? "It is paused until the server encryption key is set; no plain backup is ever made."
            : scheduled.configuredOffsiteDir
              ? "Copies go to the configured backup folder."
              : "Copies stay on this server, so still download one regularly and keep it somewhere else."}
          {scheduled.nextExpectedAt
            ? ` Next copy expected ${new Date(scheduled.nextExpectedAt).toLocaleString()}.`
            : ""}
          {scheduled.mirrorConfigured
            ? ` Mirror folder is set${scheduled.mirrorLatestAt ? ` — newest mirror copy ${new Date(scheduled.mirrorLatestAt).toLocaleString()} (${scheduled.mirrorCount ?? 0} sets)` : " — first mirror copy comes with the next backup"}. The mirror is only truly offsite if that folder is on a separate volume/service.`
            : " No mirror folder is set (TAPONE_BACKUP_MIRROR_DIR); set it to a separate volume for a second automatic copy."}
        </p>
      ) : null}
      {scheduled?.stale ? (
        <p role="alert" className="mt-2 max-w-2xl rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-medium text-amber-700 dark:text-amber-400">
          Warning: the newest automatic backup is overdue. Download a backup
          now and check the server encryption key.
        </p>
      ) : null}
      <div className="mt-3 max-w-2xl rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm leading-relaxed text-[var(--dim)]">
        <p className="font-semibold text-[var(--text)]">Keep a copy outside this server (offsite)</p>
        <ol className="mt-1 list-decimal space-y-1 pl-5">
          <li>Download a backup here every week and keep it in two places you control (for example your phone and a cloud drive). If this server is lost, that file is the site.</li>
          <li>Keep the server encryption key saved separately from the backup file — without the key the backup cannot be opened.</li>
          <li>For true automatic offsite copies, point the server setting TAPONE_BACKUP_DIR at a mounted storage volume outside this server, then redeploy; this card will show copies going to the configured folder.</li>
        </ol>
        <p className="mt-2">
          Moving to a bigger server later? This same backup file restores
          the whole site (users, money, history, photos, settings) on the
          new server — the full step-by-step checklist is TRANSFER.md in
          the code repository.
        </p>
      </div>
      <Gate id="admin.overview.restore" group="Admin Panel — Overview" label="Restore backup">
      <div className="mt-5 border-t border-[var(--border)] pt-4">
        <p className="text-sm leading-relaxed text-[var(--dim)]">
          Restore an encrypted backup file (.zip.enc only — old unlocked backups are refused): it is checked first, then applies after one
          restart/redeploy within 24 hours. The current data is kept as a
          safety copy.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input
            type="file"
            multiple
            accept=".enc,application/octet-stream"
            onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
            className="max-w-full text-sm"
          />
          <button
            type="button"
            disabled={!file || busy}
            onClick={restore}
            className="rounded-full bg-[#f77419] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
          >
            {busy ? "Checking…" : "Restore backup"}
          </button>
        </div>
        {message ? <p className="mt-3 text-sm">{message}</p> : null}
      </div>
      </Gate>
    </section>
    </Gate>
  );
}


// Admin Team (retest #24, owner order 2026-12-18): the owner
// creates helpers here — own username + password, ticked sections
// only. Everything is managed from Admin; the server enforces the
// ticks on every request, this screen only sets them.
const HELPER_PERMISSION_OPTIONS: { id: string; label: string }[] = [
  { id: "inbox", label: "Inbox (read + reply in existing thread only)" },
  { id: "live_chat", label: "Live Chat (read, reply, moderate)" },
  { id: "users_view", label: "Users — view only (email / Offer Token / IP hidden)" },
  { id: "users_manage", label: "Users — block / unblock (no balance change)" },
  { id: "withdrawals_view", label: "Withdrawals — view only" },
  { id: "withdrawals_approve", label: "Withdrawals — approve / reject (up to $10, never own)" },
  { id: "announcements", label: "Announcements" },
  { id: "notifications", label: "Notifications" },
  {
    id: "catalogue",
    label: "Offerwalls / Surveys / Games catalogue (no secrets)",
  },
  { id: "overview", label: "Overview (view only, security info hidden)" },
  { id: "contests", label: "Contests (view only)" },
  { id: "postbacks", label: "Postbacks (view only)" },
  { id: "click_ads", label: "Click Ads (view only)" },
  { id: "face_verify", label: "Face verification (photos + approve / reject, no delete)" },
];

function PermissionTicks({
  value,
  onChange,
  idPrefix,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  idPrefix: string;
}) {
  return (
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
      {HELPER_PERMISSION_OPTIONS.map((opt) => (
        <label
          key={opt.id}
          htmlFor={`${idPrefix}-${opt.id}`}
          className="flex cursor-pointer items-start gap-2 rounded-2xl bg-[var(--surface-2)] px-3 py-2.5 text-sm ring-1 ring-[var(--border)]"
        >
          <input
            id={`${idPrefix}-${opt.id}`}
            type="checkbox"
            checked={value.includes(opt.id)}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? [...value, opt.id]
                  : value.filter((v) => v !== opt.id),
              )
            }
            className="mt-0.5 h-6 w-6 shrink-0 accent-[var(--brand)]"
          />
          <span>{opt.label}</span>
        </label>
      ))}
    </div>
  );
}

function TeamTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<
    Record<number, { permissions: string[]; active: boolean }>
  >({});
  const [resetPasswords, setResetPasswords] = useState<Record<number, string>>(
    {},
  );
  const [linkedEmail, setLinkedEmail] = useState("");
  const [linkedDrafts, setLinkedDrafts] = useState<Record<number, string>>({});

  const team = useQuery({
    queryKey: ["admin-team", token],
    queryFn: () => api.adminListTeam({ adminToken: token }),
    retry: false,
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-team", token] });
  };
  const done = (message: string) => {
    setError(null);
    setOk(message);
    refresh();
  };
  const fail = (e: Error) => {
    setOk(null);
    setError(e.message);
  };

  const create = useMutation({
    mutationFn: () =>
      api.adminCreateHelper({
        adminToken: token,
        username: username.trim(),
        password,
        permissions: permissions as never,
        linkedUserEmail: linkedEmail.trim() || undefined,
      }),
    onSuccess: (r) => {
      setUsername("");
      setPassword("");
      setLinkedEmail("");
      setPermissions([]);
      done(
        `Helper "${r.username}" created. He signs in at this same Admin link with his own username + password.`,
      );
    },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: (input: {
      helperId: number;
      permissions: string[];
      active: boolean;
      linkedUserEmail?: string;
    }) =>
      api.adminUpdateHelper({
        adminToken: token,
        helperId: input.helperId,
        permissions: input.permissions as never,
        active: input.active,
        linkedUserEmail: input.linkedUserEmail,
      }),
    onSuccess: (_d, input) =>
      done(
        input.active
          ? "Helper saved — new ticks apply from his next click."
          : "Helper switched off and signed out everywhere.",
      ),
    onError: fail,
  });
  const reset = useMutation({
    mutationFn: (helperId: number) =>
      api.adminResetHelperPassword({
        adminToken: token,
        helperId,
        password: resetPasswords[helperId] ?? "",
      }),
    onSuccess: (_d, helperId) => {
      setResetPasswords((prev) => ({ ...prev, [helperId]: "" }));
      done("Helper password changed — his old sign-ins are signed out.");
    },
    onError: fail,
  });
  const setTotp = useMutation({
    mutationFn: (input: { helperId: number; enabled: boolean }) => api.adminSetHelperTotp({ adminToken: token, ...input }),
    onSuccess: (r) => done(r.secret ? `Authenticator ON. Give this secret to the helper to enter in their authenticator app (shown only once): ${r.secret}` : "Helper authenticator is OFF."),
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: (helperId: number) =>
      api.adminDeleteHelper({ adminToken: token, helperId }),
    onSuccess: () => done("Helper deleted and signed out everywhere."),
    onError: fail,
  });

  const helpers = team.data?.helpers ?? [];
  const activity = team.data?.activity ?? [];
  const inputCls =
    "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]";

  return (
    <div>
      <Gate id="admin.team.title" group="Admin Panel — Team" label="Team title"><h1 className="font-display text-2xl font-bold">Team</h1></Gate>
      <Gate id="admin.team.intro" group="Admin Panel — Team" label="Team intro note">
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
        Helpers sign in at this same Admin link with their own username +
        password. They only see the sections you tick — Settings, money,
        secrets and this Team page always stay with you only. Switching a
        helper off, changing his password or deleting him signs him out at
        once.
      </p>
      </Gate>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {ok && <p className="mt-3 text-sm font-medium">{ok}</p>}

      <Gate id="admin.team.add-helper" group="Admin Panel — Team" label="Add a helper box">
      <section
        id="team-create"
        className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
      >
        <h2 className="font-display text-lg font-semibold">Add a helper</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Gate id="admin.team.username-field" group="Admin Panel — Team" label="Helper username field">
          <div>
            <label htmlFor="team-username" className="text-sm font-normal">
              Helper username
            </label>
            <input
              id="team-username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="off"
              placeholder="e.g. ali-helper"
              className={inputCls}
            />
          </div>
          </Gate>
          <Gate id="admin.team.password-field" group="Admin Panel — Team" label="Helper password field">
          <div>
            <label htmlFor="team-password" className="text-sm font-normal">
              Helper password (at least 8 characters)
            </label>
            <input
              id="team-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className={inputCls}
            />
          </div>
          </Gate>
        </div>
        <Gate id="admin.team.linked-email-field" group="Admin Panel — Team" label="Helper linked email field">
        <div className="mt-3">
          <label htmlFor="team-linked-email" className="text-sm font-normal">
            Helper&apos;s own TapOne email (links his account — he can never decide his own withdrawal or face check)
          </label>
          <input
            id="team-linked-email"
            type="email"
            value={linkedEmail}
            onChange={(e) => setLinkedEmail(e.target.value)}
            autoComplete="off"
            placeholder="helper's TapOne account email"
            className={inputCls}
          />
        </div>
        </Gate>
        <p className="mt-4 text-sm font-semibold">
          Sections he may use (tick only what he needs)
        </p>
        <Gate id="admin.team.permission-ticks" group="Admin Panel — Team" label="Section ticks">
        <PermissionTicks
          value={permissions}
          onChange={setPermissions}
          idPrefix="team-new"
        />
        </Gate>
        <button
          type="button"
          disabled={create.isPending || !username.trim() || password.length < 8}
          onClick={() => {
            setError(null);
            setOk(null);
            create.mutate();
          }}
          className="mt-4 rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
        >
          {create.isPending ? "Creating…" : "Create helper"}
        </button>
      </section>
      </Gate>

      <Gate id="admin.team.helpers" group="Admin Panel — Team" label="Helpers list box">
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 className="font-display text-lg font-semibold">Helpers</h2>
        {team.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : team.isError ? (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
            {team.error.message}
          </p>
        ) : helpers.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            No helpers yet. Add one above when someone starts helping you run
            the site.
          </p>
        ) : (
          <ul className="mt-3 space-y-4">
            {helpers.map((h) => {
              const draft = drafts[h.id] ?? {
                permissions: h.permissions,
                active: h.active,
              };
              const linkedDraft = linkedDrafts[h.id] ?? h.linkedUserEmail ?? "";
              const dirty =
                draft.active !== h.active ||
                linkedDraft.trim().toLowerCase() !== (h.linkedUserEmail ?? "").toLowerCase() ||
                [...draft.permissions].sort().join(",") !==
                  [...h.permissions].sort().join(",");
              return (
                <li
                  key={h.id}
                  className="rounded-2xl bg-[var(--surface-2)] px-4 py-4 ring-1 ring-[var(--border)]"
                >
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <span className="font-display text-base font-bold">
                      {h.username}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        h.active
                          ? "bg-[var(--gold)] text-[var(--ink)]"
                          : "bg-[var(--surface)] text-[var(--dim)] ring-1 ring-[var(--border)]"
                      }`}
                    >
                      {h.active ? "ON" : "OFF"}
                    </span>
                    <span className="text-xs text-[var(--dim)]">
                      Added {fmtDateTime(h.createdAt)}
                      {h.lastLoginAt
                        ? ` · last sign-in ${fmtDateTime(h.lastLoginAt)}`
                        : " · never signed in"}
                    </span>
                  </div>
                  <div className="mt-3">
                    <label htmlFor={`team-linked-${h.id}`} className="text-sm font-normal">
                      Helper&apos;s own TapOne email {h.linkedUserEmail ? `(linked: ${h.linkedUserEmail})` : "(not linked yet — he cannot decide withdrawals/face checks)"}
                    </label>
                    <input
                      id={`team-linked-${h.id}`}
                      type="email"
                      value={linkedDraft}
                      onChange={(e) => setLinkedDrafts((prev) => ({ ...prev, [h.id]: e.target.value }))}
                      autoComplete="off"
                      placeholder="helper's TapOne account email"
                      className={inputCls}
                    />
                  </div>
                  <PermissionTicks
                    value={draft.permissions}
                    onChange={(next) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [h.id]: { ...draft, permissions: next },
                      }))
                    }
                    idPrefix={`team-${h.id}`}
                  />
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <label
                      htmlFor={`team-active-${h.id}`}
                      className="flex cursor-pointer items-center gap-2 text-sm font-semibold"
                    >
                      <input
                        id={`team-active-${h.id}`}
                        type="checkbox"
                        checked={draft.active}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [h.id]: { ...draft, active: e.target.checked },
                          }))
                        }
                        className="h-6 w-6 accent-[var(--brand)]"
                      />
                      Helper ON
                    </label>
                    <button
                      type="button"
                      disabled={!dirty || update.isPending}
                      onClick={() =>
                        update.mutate({
                          helperId: h.id,
                          permissions: draft.permissions,
                          active: draft.active,
                          linkedUserEmail: linkedDraft.trim(),
                        })
                      }
                      className="rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
                    >
                      Save ticks
                    </button>
                    <button type="button" disabled={setTotp.isPending} onClick={() => setTotp.mutate({ helperId: h.id, enabled: !h.totpEnabled })} className="rounded-full bg-[var(--surface)] px-5 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50">
                      Authenticator {h.totpEnabled ? "ON — turn off" : "OFF — turn on"}
                    </button>
                    <button
                      type="button"
                      disabled={remove.isPending}
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete helper "${h.username}"? He will be signed out at once and cannot sign in again.`,
                          )
                        )
                          remove.mutate(h.id);
                      }}
                      className="rounded-full bg-[var(--surface)] px-5 py-2 text-sm font-semibold text-red-600 ring-1 ring-[var(--border)] disabled:opacity-50 dark:text-red-400"
                    >
                      Delete helper
                    </button>
                  </div>
                  <div className="mt-3 flex flex-wrap items-end gap-2">
                    <div className="min-w-56 flex-1">
                      <label
                        htmlFor={`team-reset-${h.id}`}
                        className="text-sm font-normal"
                      >
                        New password for {h.username}
                      </label>
                      <input
                        id={`team-reset-${h.id}`}
                        type="password"
                        value={resetPasswords[h.id] ?? ""}
                        onChange={(e) =>
                          setResetPasswords((prev) => ({
                            ...prev,
                            [h.id]: e.target.value,
                          }))
                        }
                        autoComplete="new-password"
                        className={inputCls}
                      />
                    </div>
                    <button
                      type="button"
                      disabled={
                        reset.isPending ||
                        (resetPasswords[h.id] ?? "").length < 8
                      }
                      onClick={() => reset.mutate(h.id)}
                      className="rounded-full bg-[var(--surface)] px-5 py-2.5 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50"
                    >
                      Change password
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      </Gate>

      <Gate id="admin.team.activity" group="Admin Panel — Team" label="Helper activity box">
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 className="font-display text-lg font-semibold">Helper activity</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Helper ne kya dekha aur kya kiya — dono record hote hain. Latest helper views/changes, newest first. The full record
          is in Audit Log.
        </p>
        {activity.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            No helper activity yet.
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {activity.map((r) => (
              <li
                key={r.id}
                className="rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]"
              >
                <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1 text-sm font-semibold">
                    {r.summary}
                  </span>
                  <span className="text-xs text-[var(--dim)]">
                    {fmtDateTime(r.createdAt)}
                  </span>
                </span>
                <span className="mt-0.5 block text-xs text-[var(--dim)]">
                  By {r.actor || "Admin"} · {r.action}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      </Gate>
    </div>
  );
}

// Admin audit log (fix #40, owner order 2026-12-16): every change
// made from this panel is recorded on the server — what changed,
// the Admin username, the IP and the time. Search + pagination
// (50 per page, newest first), same style as the other Admin
// lists. Secrets are never stored, so nothing here can leak one.
type AuditLogRow = {
  id: number;
  action: string;
  summary: string;
  detail: string;
  adminUsername: string;
  ip: string | null;
  createdAt: string;
};

function AuditLogTab({ token }: { token: string }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const list = useQuery({
    queryKey: ["admin-audit-log", token, page, search],
    queryFn: async (): Promise<{ rows: AuditLogRow[]; total: number }> => {
      const res = await fetch("/admin-audit-log", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ adminToken: token, page, search }),
        // Owner 2026-12-19: Loading par atka na rahe — 15s mein
        // jawab na aaye to saaf error + dobara try ka button.
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error("Could not load the audit log. Sign in again.");
      const json = (await res.json()) as {
        data: { rows: AuditLogRow[]; total: number };
      };
      return json.data;
    },
    retry: false,
  });
  const rows = list.data?.rows ?? [];
  return (
    <div>
      <Gate id="admin.audit.title" group="Admin Panel — Audit Log" label="Audit Log title"><h1 className="font-display text-2xl font-bold">Audit Log</h1></Gate>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
        Every change made from this Admin panel is recorded here — what
        changed, who did it, and when. Passwords and secret keys are never
        stored in this log.
      </p>
      <Gate id="admin.audit.search" group="Admin Panel — Audit Log" label="Search audit log box">
      <input
        aria-label="Search audit log"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(0);
        }}
        placeholder="Search change, user, IP…"
        className={`${ADMIN_SEARCH_CLS} mt-4`}
      />
      </Gate>
      <Gate id="admin.audit.list" group="Admin Panel — Audit Log" label="All Admin changes box">
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 className="font-display text-lg font-semibold">All Admin changes</h2>
        {list.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : list.isError ? (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
            {list.error.message}{" "}
            <button type="button" onClick={() => void list.refetch()} className="font-bold underline">
              Try again
            </button>
          </p>
        ) : rows.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            {search
              ? "No changes match this search."
              : "No Admin changes recorded yet. Changes you make from now on will appear here."}
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {rows.map((r) => (
              <li
                key={r.id}
                className="rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]"
              >
                <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1 text-sm font-semibold">
                    {r.summary}
                  </span>
                  <span className="text-xs text-[var(--dim)]">
                    {fmtDateTime(r.createdAt)}
                  </span>
                </span>
                <span className="mt-0.5 block text-xs text-[var(--dim)]">
                  By {r.adminUsername || "Admin"}
                  {r.ip ? ` · IP ${r.ip}` : ""} · {r.action}
                </span>
                {r.detail && r.detail !== "{}" && (
                  <span className="mt-1 block break-all font-mono text-xs leading-relaxed text-[var(--dim)]">
                    {r.detail}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {(list.data?.total ?? 0) > 0 && (
          <AdminPager
            page={page}
            total={list.data?.total ?? 0}
            shown={rows.length}
            onPage={setPage}
          />
        )}
      </section>
      </Gate>
    </div>
  );
}

function Overview({
  token,
  actor,
  onAuthFail,
}: {
  token: string;
  actor: AdminActorInfo | null;
  onAuthFail: () => void;
}) {
  const isOwner = actor?.role === "owner";
  const canOverview = actorCan(actor, "overview");
  const canContests = actorCan(actor, "contests");
  const overview = useQuery({
    queryKey: ["admin-overview", token],
    queryFn: () => api.adminGetOverview({ adminToken: token }),
    retry: false,
    enabled: canOverview,
  });
  const [partnerPage, setPartnerPage] = useState(0);
  const partnerCallbacks = useQuery({
    queryKey: ["admin-partner-callbacks", token, partnerPage, ""],
    queryFn: () =>
      api.adminListPartnerCallbacks({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: partnerPage * ADMIN_PAGE_SIZE,
        search: "",
      }),
    enabled: isOwner,
  });
  if (canOverview && overview.isError) {
    onAuthFail();
    return null;
  }
  const stats = overview.data?.stats;
  const cards: [string, string][] = stats
    ? [
        ["Users", String(stats.users)],
        ["Blocked users", String(stats.blockedUsers)],
        ["Pending withdrawals", `${stats.pendingWithdrawals} · ${fmt(stats.pendingCents)}`],
        ["Paid out (approved)", fmt(stats.paidOutCents)],
        ["Credited via postbacks", fmt(stats.creditedCents)],
        ["Unread help messages", String(stats.unreadMessages)],
        ["Live content items", String(stats.contentItems)],
        ["Banned countries", String(stats.bannedCountries)],
        ["New registrations", `${stats.unreadNotifications} new · ${stats.totalNotifications} total`],
      ]
    : [];
  return (
    <div>
      <h1 className="font-display text-2xl font-bold">Overview</h1>
      {overview.data?.settings && (
        <p className={`mt-2 text-sm ${overview.data.settings.fxRatesStale ? "font-semibold text-amber-700 dark:text-amber-300" : "text-[var(--dim)]"}`} role={overview.data.settings.fxRatesStale ? "alert" : undefined}>
          Currency rate date: {overview.data.settings.fxRatesFetchedAt ? fmtDateTime(overview.data.settings.fxRatesFetchedAt) : "old fallback rate in use"}
          {overview.data.settings.fxRatesStale ? " — rate is old. Warning: the rate shown on screen and the deduction both use the same rate (money is deducted in USD cents)." : " — screen and deduction use the same rate."}
        </p>
      )}
      {overview.data?.settings && (
        <p className={`mt-1 text-sm ${overview.data.settings.keepAliveStale ? "font-semibold text-amber-700 dark:text-amber-300" : "text-[var(--dim)]"}`} role={overview.data.settings.keepAliveStale ? "alert" : undefined}>
          Keep-alive last visit: {overview.data.settings.lastHealthVisitAt ? fmtDateTime(overview.data.settings.lastHealthVisitAt) : "no visit recorded yet"}
          {overview.data.settings.keepAliveStale ? " — warning: older than 15 minutes. Check keep-alive; the website may sleep." : " — working fine."}
        </p>
      )}
      {isOwner && overview.data?.settings && (
        <div className="mt-3 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          {/* Owner 2026-12-19: checklist band box mein — jagah nahi gherti,
              click par khulti hai. Maintenance button bahar hi hai. */}
          <Gate id="admin.overview.checklist" group="Admin Panel — Overview" label="Big server transfer checklist">
          <details>
            <summary className="cursor-pointer font-bold">Big server transfer checklist — Kholo ▼</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-[var(--dim)]">
            <li>Turn Maintenance mode ON — money work stops; partner payments arriving meanwhile are held in Admin → Postbacks, never lost.</li>
            <li>Download the backup (all parts if large) and keep it on your phone/Drive.</li>
            <li>Put the same encryption key on the new server, then restore the backup (parts one by one).</li>
            <li>Point the domain to the new server and check the health link.</li>
            <li>Check your login, Admin + authenticator, one user balance/history, and one photo.</li>
            <li>When everything is fine, turn Maintenance mode OFF, credit any held postbacks, then stop the old server.</li>
          </ol>
          </details>
          </Gate>
          <Gate id="admin.overview.maintenance" group="Admin Panel — Overview" label="Maintenance mode button">
          <button type="button" className="mt-3 rounded-xl bg-[var(--brand)] px-4 py-2 font-bold text-white" onClick={async () => { await api.adminSetMaintenance({ adminToken: token, enabled: !overview.data!.settings.maintenanceMode }); await overview.refetch(); }}>
            Maintenance mode: {overview.data.settings.maintenanceMode ? "ON — turn OFF" : "OFF — turn ON"}
          </button>
          </Gate>
        </div>
      )}
      {canOverview && overview.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : (
        <>
          {canOverview && (
          <Gate id="admin.clickads.stats" group="Admin Panel — Click Ads" label="Click Ads stat cards">
          <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {cards[0] && (
              <Gate id="admin.overview.stat-users" group="Admin Panel — Overview" label="Users stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[0][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[0][0]}</p>
                </div>
              </Gate>
            )}
            {cards[1] && (
              <Gate id="admin.overview.stat-blocked-users" group="Admin Panel — Overview" label="Blocked users stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[1][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[1][0]}</p>
                </div>
              </Gate>
            )}
            {cards[2] && (
              <Gate id="admin.overview.stat-pending-withdrawals" group="Admin Panel — Overview" label="Pending withdrawals stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[2][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[2][0]}</p>
                </div>
              </Gate>
            )}
            {cards[3] && (
              <Gate id="admin.overview.stat-paid-out" group="Admin Panel — Overview" label="Paid out stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[3][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[3][0]}</p>
                </div>
              </Gate>
            )}
            {cards[4] && (
              <Gate id="admin.overview.stat-credited" group="Admin Panel — Overview" label="Credited via postbacks stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[4][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[4][0]}</p>
                </div>
              </Gate>
            )}
            {cards[5] && (
              <Gate id="admin.overview.stat-unread-help" group="Admin Panel — Overview" label="Unread help messages stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[5][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[5][0]}</p>
                </div>
              </Gate>
            )}
            {cards[6] && (
              <Gate id="admin.overview.stat-live-content" group="Admin Panel — Overview" label="Live content items stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[6][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[6][0]}</p>
                </div>
              </Gate>
            )}
            {cards[7] && (
              <Gate id="admin.overview.stat-banned-countries" group="Admin Panel — Overview" label="Banned countries stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[7][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[7][0]}</p>
                </div>
              </Gate>
            )}
            {cards[8] && (
              <Gate id="admin.overview.stat-new-registrations" group="Admin Panel — Overview" label="New registrations stat card">
                <div className="min-w-0 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                  <p className="font-display text-xl font-extrabold break-words">{cards[8][1]}</p>
                  <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{cards[8][0]}</p>
                </div>
              </Gate>
            )}
          </div>
          </Gate>
          )}

          {isOwner && <BackupSection token={token} />}
          {isOwner && <EmailProviderSwitch token={token} />}

          <Gate id="admin.overview.daily-contest" group="Admin Panel — Overview" label="Daily Contest box">{canContests && <DailyContestOverview token={token} />}</Gate>

          <Gate id="admin.overview.affiliate-contest" group="Admin Panel — Overview" label="Affiliate Contest box">{canContests && <AffiliateContestOverview token={token} />}</Gate>

          {isOwner && (
          <section className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="Postback setup">
            <Gate id="admin.overview.postback-offerwall" group="Admin Panel — Overview" label="Offerwall postback setup">
            <h2 className="font-display text-lg font-semibold">Offerwall postback — give this to partners (e.g. MM Wall)</h2>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
              When a user completes an offer, the partner calls the postback and TapOne
              credits the user in
              dollars. Each transaction ID
              credits only once. In this workspace the postback is the{" "}
              <code className="font-normal text-[var(--text)]">postback</code> action with
              these parameters — the same parameters plug into the public site's postback
              URL when it is deployed:
            </p>
            <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2">
              {[
                ["network", "Partner name, e.g. MM Wall"],
                ["user_code", "The user's TapOne ID (shown on their Profile), e.g. TO-AB12CD"],
                ["payout", "Gross payout in dollars, e.g. 1.50"],
                ["txn_id", "Partner's unique transaction ID (prevents double credit)"],
              ].map(([k, v]) => (
                <div key={k} className="rounded-xl bg-[var(--surface-2)] px-4 py-3">
                  <dt className="font-display font-semibold">{k}</dt>
                  <dd className="mt-0.5 text-[var(--dim)]">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-4 overflow-x-auto rounded-xl bg-[var(--ink)] px-4 py-3 font-mono text-xs leading-relaxed whitespace-nowrap text-[#7ee2b8]">
              postback?network=MMWall&amp;user_code={"{user_id}"}&amp;payout={"{payout}"}&amp;txn_id={"{transaction_id}"}
            </p>

            </Gate>
            <Gate id="admin.overview.postback-theoremreach" group="Admin Panel — Overview" label="TheoremReach callback setup">
            <h3 className="mt-6 font-display text-base font-semibold">TheoremReach callback — paste this into the TheoremReach app</h3>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
              In the TheoremReach publisher dashboard, open the TapOne app and
              set its server-side reward callback to your site address plus
              this path (for example{" "}
              <code className="font-normal break-all text-[var(--text)]">{getSiteOrigin()}/theoremreach-callback?...</code>).
              When a user finishes a survey, TheoremReach calls it, TapOne
              checks the signature with the Secret Key from Settings →
              Postback security, and credits the user —
              the <code className="font-normal text-[var(--text)]">{"{user_id}"}</code> that
              comes back is the Offer Token from the user&apos;s survey link,
              so the money lands on the right account. Each{" "}
              <code className="font-normal text-[var(--text)]">{"{tx_id}"}</code> credits
              only once.
            </p>
            <p className="mt-4 overflow-x-auto rounded-xl bg-[var(--ink)] px-4 py-3 font-mono text-xs leading-relaxed whitespace-nowrap text-[#7ee2b8]">
              theoremreach-callback?user_id={"{user_id}"}&amp;tx_id={"{tx_id}"}&amp;reward={"{reward}"}&amp;reward_amount_in_dollars={"{reward_amount_in_dollars}"}&amp;external_transaction_id={"{external_transaction_id}"}
            </p>

            </Gate>
            <Gate id="admin.overview.postback-gemiad" group="Admin Panel — Overview" label="GemiAd callback setup">
            <h3 className="mt-6 font-display text-base font-semibold">GemiAd callback — paste this into the GemiAd placement</h3>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
              In the GemiAd publisher dashboard, open the TapOne placement and
              set its Server Postback URL to your site address plus
              this path (for example{" "}
              <code className="font-normal break-all text-[var(--text)]">{getSiteOrigin()}/partner-callback/gemiad?...</code>).
              When a user finishes an offer, GemiAd calls it, TapOne
              checks the signature with the Secret Key from Settings →
              Postback security, and credits the user —
              the <code className="font-normal text-[var(--text)]">{"{userId}"}</code> that
              comes back is the Offer Token from the user&apos;s wall link,
              so the money lands on the right account. Each{" "}
              <code className="font-normal text-[var(--text)]">{"{txid}"}</code> credits
              only once. A reversal comes to the same address with
              status=rejected and the same txid, and deducts only what
              that offer credited.
            </p>
            <p className="mt-4 overflow-x-auto rounded-xl bg-[var(--ink)] px-4 py-3 font-mono text-xs leading-relaxed whitespace-nowrap text-[#7ee2b8]">
              partner-callback/gemiad?userId={"{USER_ID}"}&amp;offerId={"{OFFER_ID}"}&amp;offerName={"{OFFER_NAME}"}&amp;eventId={"{EVENT_ID}"}&amp;eventName={"{EVENT_NAME}"}&amp;payout={"{PAYOUT}"}&amp;reward={"{REWARD}"}&amp;txid={"{TXID}"}&amp;status={"{STATUS}"}&amp;ip={"{IPADDR}"}&amp;sub1={"{SUB1}"}&amp;sub2={"{SUB2}"}&amp;hash={"{HASH}"}
            </p>

            </Gate>
            <Gate id="admin.overview.postback-partners" group="Admin Panel — Overview" label="Partner callbacks addresses">
            <h3 className="mt-6 font-display text-base font-semibold">Partner callbacks — one address per partner you add</h3>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
              Every partner you set up in the{" "}
              <strong className="text-[var(--text)]">Partner Callbacks</strong> tab gets its
              own callback address below — paste it into that partner&apos;s dashboard and
              its rewards credit the right user,
              exactly like the built-in postbacks, with no code change and no redeploy.
              The parameter names and the secret check are the ones you saved for that
              partner.
            </p>
            {partnerCallbacks.data && partnerCallbacks.data.partners.length > 0 ? (
              <div className="mt-4 space-y-3">
                {partnerCallbacks.data.partners.map((p) => (
                  <div key={p.id}>
                    <p className="text-sm font-semibold">
                      {p.name}{" "}
                      <span className="font-normal text-[var(--dim)]">
                        · {AUTH_METHOD_LABELS[p.authMethod]}
                        {(p.authMethod === "hmac_sha1" || p.authMethod === "hmac_sha256") && (
                          <> ({SIG_FORMAT_LABELS[p.sigFormat]})</>
                        )}
                        {p.active ? "" : " · switched off"}
                      </span>
                    </p>
                    <p className="mt-1 overflow-x-auto rounded-xl bg-[var(--ink)] px-4 py-3 font-mono text-xs leading-relaxed whitespace-nowrap text-[#7ee2b8]">
                      {partnerCallbackUrl(getSiteOrigin(), p)}
                    </p>
                  </div>
                ))}
                {(partnerCallbacks.data?.total ?? 0) > ADMIN_PAGE_SIZE && (
                  <AdminPager
                    page={partnerPage}
                    total={partnerCallbacks.data?.total ?? 0}
                    shown={partnerCallbacks.data?.partners.length ?? 0}
                    onPage={setPartnerPage}
                  />
                )}
              </div>
            ) : (
              <p className="mt-3 text-sm text-[var(--dim)]">
                No partner callbacks set up yet — add the first one in the Partner
                Callbacks tab (for example CPX Research) and its address will appear here.
              </p>
            )}
            </Gate>
          </section>
          )}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------- daily contest

function DailyContestOverview({ token }: { token: string }) {
  const contest = useQuery({
    queryKey: ["admin-daily-contest", token],
    queryFn: () => api.adminGetDailyContest({ adminToken: token }),
  });
  const d = contest.data;
  return (
    <section id="ov-daily-contest" className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="Daily Contest">
      <h2 className="font-display text-lg font-semibold">Daily Contest</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Top 30 by everything each user earns that day — offers, surveys, games, invites, check-in, levels,
        redeem codes and proof rewards. Prizes are paid in full to the winners&apos; balances when the day ends
        at midnight UTC. The pool total is set in Settings → Money.
      </p>
      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
        Settlement is automatic — every finished day settles by itself at 00:00 UTC, even if no one opens
        Admin. There is no settle button any more.
      </p>
      {contest.isPending ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
      ) : contest.isError || !d ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Could not load the contest.</p>
      ) : (
        <>
          <p className="mt-3 text-sm">
            Today&apos;s pool: <strong className="font-display">{fmt(d.totalCents)}</strong>
            {" · "}next contest starts {new Date(d.endsAt).toISOString().slice(0, 10)} 00:00 UTC
          </p>
          {d.standings.length > 0 ? (
            <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface-2)] px-4 ring-1 ring-[var(--border)]">
              {d.standings.slice(0, 10).map((s) => (
                <li key={s.rank} className="flex items-center gap-3 py-2.5 text-sm">
                  <span className="w-7 shrink-0 font-display font-bold">#{s.rank}</span>
                  <span className="min-w-0 flex-1 truncate font-normal">{s.name}</span>
                  <span className="shrink-0 text-[var(--dim)]">earned {fmt(s.earnedCents)}</span>
                  <span className="shrink-0 font-display font-bold">prize {fmt(s.prizeCents)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-[var(--dim)]">No earnings yet today.</p>
          )}
          {d.settlements.length > 0 && (
            <div className="mt-4">
              <p className="text-sm font-normal">Settled days</p>
              <ul className="mt-2 space-y-1 text-sm text-[var(--dim)]">
                {d.settlements.map((s) => (
                  <li key={s.dayKey}>
                    {s.dayKey}: {s.winners} winner{s.winners === 1 ? "" : "s"} paid {fmt(s.totalPaidCents)} from a{" "}
                    {fmt(s.totalCents)} pool
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function AffiliateContestOverview({ token }: { token: string }) {
  const contest = useQuery({
    queryKey: ["admin-affiliate-contest", token],
    queryFn: () => api.adminGetAffiliateContest({ adminToken: token }),
    retry: false,
  });
  const d = contest.data;
  return (
    <section id="ov-affiliate-contest" className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="Affiliate Contest">
      <h2 className="font-display text-lg font-semibold">Affiliate Contest</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Top 30 by valid invites each week — an invite counts only when the invited user&apos;s first withdrawal is
        approved that week. Prizes are paid in full to the winners&apos; balances when the week ends on Monday 00:00
        UTC. The pool total is set in Settings → Money.
      </p>
      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
        Settlement is automatic — every finished week settles by itself on Monday 00:00 UTC, even if no one
        opens Admin. There is no settle button any more.
      </p>
      {contest.isPending ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
      ) : contest.isError || !d ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Could not load the contest.</p>
      ) : (
        <>
          <p className="mt-3 text-sm">
            This week&apos;s pool: <strong className="font-display">{fmt(d.totalCents)}</strong>
            {" · "}next contest starts {new Date(d.endsAt).toISOString().slice(0, 10)} 00:00 UTC
          </p>
          {d.standings.length > 0 ? (
            <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface-2)] px-4 ring-1 ring-[var(--border)]">
              {d.standings.slice(0, 10).map((s) => (
                <li key={s.rank} className="flex items-center gap-3 py-2.5 text-sm">
                  <span className="w-7 shrink-0 font-display font-bold">#{s.rank}</span>
                  <span className="min-w-0 flex-1 truncate font-normal">{s.name}</span>
                  <span className="shrink-0 text-[var(--dim)]">
                    {s.validInvites} valid {s.validInvites === 1 ? "invite" : "invites"}
                  </span>
                  <span className="shrink-0 font-display font-bold">prize {fmt(s.prizeCents)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-[var(--dim)]">No valid invites yet this week.</p>
          )}
          {d.settlements.length > 0 && (
            <div className="mt-4">
              <p className="text-sm font-normal">Settled weeks</p>
              <ul className="mt-2 space-y-1 text-sm text-[var(--dim)]">
                {d.settlements.map((s) => (
                  <li key={s.weekKey}>
                    Week of {s.weekKey}: {s.winners} winner{s.winners === 1 ? "" : "s"} paid {fmt(s.totalPaidCents)} from a{" "}
                    {fmt(s.totalCents)} pool
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ deploy

const MESSAGE_TEMPLATES = [
  { key: "welcome", label: "Welcome", text: "🎁 Welcome to TapOne! Complete surveys, play games and earn real money. Good luck! 🍀" },
  { key: "enjoy", label: "Enjoy TapOne", text: "😊 Enjoy your time on TapOne — keep earning and have fun! 🎉" },
  { key: "surveys", label: "New surveys", text: "📋 New surveys are waiting for you! Complete them and earn. 💰" },
  { key: "games", label: "Play games", text: "🎮 Play games on TapOne and earn rewards for every level you complete! 🏆" },
  { key: "checkin", label: "Daily check-in", text: "📅 Don't forget your daily check-in — earn your reward every day! ✅" },
] as const;


// #44 delete requests owner panel (Users tab ke upar, owner-only).
function DeleteRequestsPanel({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["admin-delete-requests", token],
    queryFn: () => api.adminListDeleteRequests({ adminToken: token }),
  });
  const decide = useMutation({
    mutationFn: async (input: { requestId: number; decision: "suspend" | "delete" | "cancel" }) =>
      api.adminDecideDeleteRequest({ adminToken: token, ...input }),
    onSuccess: () => { setError(null); void queryClient.invalidateQueries({ queryKey: ["admin-delete-requests", token] }); void queryClient.invalidateQueries({ queryKey: ["admin-users", token] }); },
    onError: (e) => setError(e instanceof Error ? e.message : "Failed."),
  });
  const pending = (list.data?.requests ?? []).filter((r) => r.status === "pending" || r.status === "suspended");
  if (!list.data || pending.length === 0) return null;
  return (
    <Gate id="admin.users.delete-requests" group="Admin Panel — Users" label="Account delete requests box">
    <section className="mb-4 rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-red-200">
      <h2 className="font-display text-lg font-bold">Account delete requests ({pending.length})</h2>
      <p className="text-sm text-[var(--dim)]">Suspend/delete happens only after one full month. Cancel/unsuspend anytime. Balance/history records stay safe.</p>
      {error && <p role="alert" className="mt-2 text-sm font-semibold text-red-600">{error}</p>}
      <ul className="mt-3 flex flex-col gap-3">
        {pending.map((r) => (
          <li key={r.id} className="rounded-2xl bg-[var(--surface-2)] p-3">
            <p className="text-sm font-bold">{r.userName} · {r.userCode} · {r.userEmail} · balance {fmt(r.balanceCents)} · {r.status}</p>
            <p className="mt-1 text-sm">Wajah: {r.reason}</p>
            <p className="text-xs text-[var(--dim)]">Request: {new Date(r.requestedAt).toLocaleString()} · Month completes: {new Date(r.deleteAfter).toLocaleString()} {r.ready ? "(ready)" : "(not yet)"}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={!r.ready || decide.isPending} onClick={() => decide.mutate({ requestId: r.id, decision: "suspend" })} className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50">Suspend</button>
              <button type="button" disabled={!r.ready || decide.isPending} onClick={() => decide.mutate({ requestId: r.id, decision: "delete" })} className="rounded-full bg-red-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">Delete permanently</button>
              <button type="button" disabled={decide.isPending} onClick={() => decide.mutate({ requestId: r.id, decision: "cancel" })} className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50">Cancel / Unsuspend</button>
            </div>
          </li>
        ))}
      </ul>
    </section>
    </Gate>
  );
}

function UsersTab({ token, actor }: { token: string; actor: AdminActorInfo | null }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const pager = useCursorStack(); const page = pager.page;
  const [adjustFor, setAdjustFor] = useState<number | null>(null);
  const [adjustAmount, setAdjustAmount] = useState("");
  const [adjustNote, setAdjustNote] = useState("");
  const [adjustReasonCode, setAdjustReasonCode] = useState<string>("wrong_credit");
  const [manualFor, setManualFor] = useState<number | null>(null);
  const [adjustCountsIn, setAdjustCountsIn] = useState<
    "none" | "checkin" | "daily" | "affiliate"
  >("none");
  const [countryFor, setCountryFor] = useState<number | null>(null);
  const [countryPick, setCountryPick] = useState("");
  const [messageFor, setMessageFor] = useState<number | null>(null);
  const [messageText, setMessageText] = useState("");
  const [messageTemplate, setMessageTemplate] = useState("");
  // "Reset login" (owner fix #48): set a new email + password on the
  // same account for a user who lost their Google/email access, then
  // hand the setup to the user. Two steps — form, then confirm —
  // and a success box with the setup to copy. The password lives in
  // state only until the box is closed.
  const [resetFor, setResetFor] = useState<number | null>(null);
  const [resetEmail, setResetEmail] = useState("");
  const [resetPassword, setResetPassword] = useState("");
  const [resetShowPassword, setResetShowPassword] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [resetDone, setResetDone] = useState<{
    userId: number;
    name: string;
    email: string;
    password: string;
    sessionsRevoked: number;
  } | null>(null);
  const [resetCopied, setResetCopied] = useState<"idle" | "ok" | "fail">("idle");
  const [rowError, setRowError] = useState<string | null>(null);
  const [rowOk, setRowOk] = useState<string | null>(null);

  const users = useQuery({
    queryKey: ["admin-users", token, page, pager.cursor, search],
    queryFn: () =>
      api.adminListUsers({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: 0,
        cursor: pager.cursor,
        search,
      }),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-users", token] });
    void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
  };

  const block = useMutation({
    mutationFn: async (input: { userId: number; blocked: boolean }) =>
      api.adminSetUserBlocked({ adminToken: token, ...input }),
    onSuccess: refresh,
    onError: (e) => setRowError(e.message),
  });

  // "Adjust balance" (owner order 2026-11-30): separate Add /
  // Reduce / Set to zero buttons, like the "Check-in & contests"
  // panel below — the old minus-sign debit was confusing. The
  // amount is always typed positive; Reduce sends it negative to
  // the server, and Set to zero sends minus the whole current
  // balance. Set to zero is ALWAYS Balance-only (countsIn "none"),
  // whatever the dropdown says — it must clear the whole balance,
  // and a section debit never touches the balance.
  const adjust = useMutation({
    mutationFn: async (input: {
      userId: number;
      mode: "add" | "reduce" | "zero";
    }) => {
      let amountCents: number;
      let countsIn = adjustCountsIn;
      if (input.mode === "zero") {
        const balanceCents =
          users.data?.users.find((x) => x.id === input.userId)
            ?.balanceCents ?? 0;
        if (balanceCents <= 0)
          throw new Error("Balance is already $0.00.");
        amountCents = -balanceCents;
        countsIn = "none";
      } else {
        const dollars = Number.parseFloat(adjustAmount);
        if (!Number.isFinite(dollars) || dollars <= 0)
          throw new Error("Enter an amount above $0.00.");
        amountCents =
          Math.round(dollars * 100) * (input.mode === "reduce" ? -1 : 1);
      }
      return api.adminAdjustBalance({
        adminToken: token,
        userId: input.userId,
        amountCents,
        note: adjustNote.trim() || "Admin adjustment",
        reasonCode: amountCents < 0 ? (adjustReasonCode as never) : undefined,
        countsIn,
      });
    },
    onSuccess: (_d, input) => {
      if (input.mode === "zero") {
        // A Balance-only debit also reduces today's Daily Contest
        // and the open check-in progress (owner order 2026-11-29).
        setRowOk(
          `Balance is now $0.00. It also reduces today's Daily Contest and open check-in progress (each capped at what it holds).`,
        );
      } else if (input.mode === "reduce" && adjustCountsIn !== "none") {
        // A debit with a section chosen reduces ONLY that section —
        // the balance is untouched (owner order 2026-11-29).
        const sectionName =
          adjustCountsIn === "checkin"
            ? "their Weekly Check-in progress"
            : adjustCountsIn === "daily"
              ? "today's Daily Contest"
              : "their Affiliate earnings";
        setRowOk(
          `Balance unchanged — only ${sectionName} was reduced (capped at what it holds).`,
        );
      } else if (input.mode === "reduce") {
        // A Balance-only debit also reduces today's Daily Contest
        // and the open check-in progress (owner order 2026-11-29).
        setRowOk(
          `Balance updated. It also reduces today's Daily Contest and open check-in progress (each capped at what it holds).`,
        );
      } else {
        const section =
          adjustCountsIn === "checkin"
            ? " — it also counts toward their Weekly Check-in progress."
            : adjustCountsIn === "daily"
              ? " — it also counts toward today's Daily Contest."
              : adjustCountsIn === "affiliate"
                ? " — it also counts toward their Affiliate earnings."
                : "";
        setRowOk(`Balance updated.${section}`);
      }
      setAdjustFor(null);
      setAdjustAmount("");
      setAdjustNote("");
      setAdjustCountsIn("none");
      refresh();
    },
    onError: (e) => setRowError(e.message),
  });

  const fixCountry = useMutation({
    mutationFn: async (userId: number) => {
      const country = COUNTRIES.find((c) => c.code === countryPick);
      if (!country) throw new Error("Pick the correct country first.");
      return api.adminSetUserCountry({
        adminToken: token,
        userId,
        countryCode: country.code,
        countryName: country.name,
      });
    },
    onSuccess: () => {
      setRowOk("Country corrected — the user's withdraw methods now follow the new country.");
      setCountryFor(null);
      setCountryPick("");
      refresh();
    },
    onError: (e) => setRowError(e.message),
  });

  // "Message" (owner order 2026-12-01): send any message to ONE
  // user only — a bell notification plus an email to that user's own
  // email address. Nobody else gets either one.
  const messageUser = useMutation({
    mutationFn: async (input: { userId: number }) => {
      const text = messageText.trim();
      if (!text) throw new Error("Write the message first.");
      return api.adminMessageUser({
        adminToken: token,
        userId: input.userId,
        message: text,
      });
    },
    onSuccess: (_d, input) => {
      const name =
        users.data?.users.find((x) => x.id === input.userId)?.name ??
        "that user";
      setRowOk(
        `Message sent to ${name} — by email and in their bell notifications.`,
      );
      setMessageFor(null);
      setMessageText("");
      setMessageTemplate("");
      refresh();
    },
    onError: (e) => setRowError(e.message),
  });

  const resetLogin = useMutation({
    mutationFn: async (input: { userId: number }) =>
      api.adminResetUserLogin({
        adminToken: token,
        userId: input.userId,
        newEmail: resetEmail.trim(),
        newPassword: resetPassword,
      }),
    onSuccess: (d, input) => {
      const name =
        users.data?.users.find((x) => x.id === input.userId)?.name ??
        "that user";
      setResetDone({
        userId: input.userId,
        name,
        email: d.email,
        password: resetPassword,
        sessionsRevoked: d.sessionsRevoked,
      });
      setResetCopied("idle");
      setResetConfirm(false);
      setRowOk(
        `Login reset for ${name} — give them the email + password below. Their old login is signed out everywhere.`,
      );
      refresh();
    },
    onError: (e) => {
      setResetConfirm(false);
      setRowError(e.message);
    },
  });

  const generateResetPassword = () => {
    const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    const tail = [...bytes].map((b) => chars[b % chars.length]).join("");
    setResetPassword(`TapOne-${tail}`);
    setResetShowPassword(true);
  };

  // "Recheck VPN flags" (owner orders 2026-12-11 + 2026-12-13):
  // rechecks old users with the new VPN detection so a premium VPN
  // the old check missed now shows in Admin. Small batch per click;
  // press it again until nothing is left to check.
  const clearVpn = useMutation({
    mutationFn: async (userId: number) => api.adminClearVpnFlag({ adminToken: token, userId }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["admin-users", token] }); },
  });
  const backfillVpn = useMutation({
    mutationFn: async () =>
      api.adminBackfillVpnFlags({ adminToken: token, limit: 100 }),
    onSuccess: (d) => {
      setRowOk(
        `Checked ${d.checked} users — ${d.flagged} use VPN, ${d.remaining} left to check. VPN-check quota today: ${d.quotaUsed}/${d.quotaLimit}.` +
          (d.pending > 0
            ? ` ${d.pending} could not be strongly checked (free VPN-check quota finished or provider down) — they stay pending, press again tomorrow.`
            : "") +
          (d.noIp > 0
            ? ` ${d.noIp} have no stored IP; their next sign-in decides.`
            : ""),
      );
      refresh();
    },
    onError: (e) => setRowError(e.message),
  });

  const filtered = users.data?.users ?? [];
  // Helper roles (#24): buttons follow the ticks; server enforces.
  const isOwner = actor?.role === "owner";
  const canManage = actorCan(actor, "users_manage");

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Gate id="admin.users.title" group="Admin Panel — Users" label="Users title"><h1 className="font-display text-2xl font-bold">Users</h1></Gate>
      <Gate id="admin.users.vpn-note" group="Admin Panel — Users" label="VPN check note">
      <p className="mt-1 text-sm text-[var(--dim)]">VPN check: keyword/ASN first (free), then each pending IP gets a real quota check — nobody is marked "clean" from the ISP name alone; if quota finishes, the user stays pending. Pending users are checked automatically the next day. A free PROXYCHECK_API_KEY raises the limit from 100 to 1,000/day — no paid key needed.</p>
      </Gate>
        <div className="flex flex-wrap items-center gap-2">
          <Gate id="admin.users.recheck-vpn" group="Admin Panel — Users" label="Recheck VPN flags button">
          {isOwner && (
<button
            type="button"
            onClick={() => {
              setRowError(null);
              setRowOk(null);
              backfillVpn.mutate();
            }}
            disabled={backfillVpn.isPending}
            id="users-vpn-recheck"
            className="rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-semibold disabled:opacity-60"
          >
            {backfillVpn.isPending ? "Checking…" : "Recheck VPN flags"}
          </button>
)}
          </Gate>
          <Gate id="admin.users.csv" group="Admin Panel — Users" label="Users CSV download">
          {isOwner && (
<CsvDownloadButton
            token={token}
            kind="users"
            search={search}
            onError={setRowError}
          />
)}
          </Gate>
          <Gate id="admin.users.search" group="Admin Panel — Users" label="Search users box">
          <input
            aria-label="Search users"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              pager.go(0, null);
            }}
            placeholder="Search username, email or ID…"
            className={ADMIN_SEARCH_CLS}
          />
          </Gate>
        </div>
      </div>
      {rowError && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{rowError}</p>
      )}
      {rowOk && (
        <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{rowOk}</p>
      )}
      {users.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : filtered.length === 0 ? (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          {search
            ? "No users match this search."
            : "No users yet. Accounts appear here the moment someone signs in."}
        </p>
      ) : (
        <>
        <Gate id="admin.users.list" group="Admin Panel — Users" label="Users list">
        <ul className="mt-4 space-y-3">
          {filtered.map((u) => (
            <li key={u.id} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  {u.pictureUrl ? (
                    <SafeImage src={u.pictureUrl} alt="" fallbackText={u.name} className="h-11 w-11 shrink-0 rounded-full object-cover" />
                  ) : (
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--avatar)] avatar-letter text-lg font-bold text-white">
                      {u.name.charAt(0).toUpperCase()}
                    </span>
                  )}
                  <div className="min-w-0">
                    <p className="break-words font-display font-semibold [overflow-wrap:anywhere]">
                      {u.name}{" "}
                      {u.blocked && (
                        <span className="ml-1 rounded-full bg-red-500/10 px-2 py-0.5 text-xs font-semibold text-red-600 dark:text-red-400">
                          BLOCKED
                        </span>
                      )}
                      {u.vpnSuspected ? (
                        <>
                        <span className="ml-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                          VPN suspected
                        </span>
                        <button type="button" disabled={clearVpn.isPending} onClick={() => clearVpn.mutate(u.id)} className="ml-1 rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-semibold ring-1 ring-[var(--border)] disabled:opacity-50">Clear VPN flag</button>
                        </>
                      ) : u.vpnChecked >= 3 ? (
                        <span className="ml-1 text-xs font-normal text-[var(--dim)]">
                          No VPN seen
                        </span>
                      ) : (
                        <span className="ml-1 rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-semibold text-[var(--dim)]">
                          VPN check pending
                        </span>
                      )}
                    </p>
                    <p className="break-all text-sm text-[var(--dim)]">{u.email}</p>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-display text-lg font-extrabold">{fmt(u.balanceCents)}</p>
                  <p className="text-xs text-[var(--dim)]">earned {fmt(u.totalEarnedCents)}</p>
                </div>
              </div>
              <Gate id="admin.users.details" group="Admin Panel — Users" label="User details grid">
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
                {([
                  ["User ID", u.userCode],
                  ["Offer Token", u.offerToken],
                  ["Level", `Level ${u.level}`],
                  ["Country", <span className="inline-flex items-center gap-1.5"><FlagImg flagEmoji={u.flagEmoji} countryCode={u.countryCode} />{u.countryName ?? "—"}</span>],
                  ["IP address", u.ip ?? "—"],
                  ["ISP", u.isp ?? "—"],
                  ["Login method", u.loginMethod === "email" ? "Email" : u.loginMethod === "google" ? "Google" : u.loginMethod],
                  ["Referral code", u.referralCode],
                  ["Invited by", u.referredByCode ?? "—"],
                  ["Joined", fmtDate(u.createdAt)],
                  ["Last seen", fmtDateTime(u.lastSeenAt)],
                ] as [string, ReactNode][]).map(([k, v]) => (
                  <div key={k}>
                    <dt className="font-normal uppercase tracking-wide text-[var(--dim)]">{k}</dt>
                    <dd className="mt-0.5 break-words font-normal">{v}</dd>
                  </div>
                ))}
              </dl>
              </Gate>
              <Gate id="admin.inventory-surveys.partner-picker" group="Admin Panel — Surveys Inventory" label="Surveys partner picker buttons">
              <div className="mt-4 flex flex-wrap gap-2">
                <Gate id="admin.users.block" group="Admin Panel — Users" label="Block / unblock button">
                {canManage && (
<button
                  type="button"
                  onClick={() => {
                    setRowError(null);
                    block.mutate({ userId: u.id, blocked: !u.blocked });
                  }}
                  className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-semibold ${
                    u.blocked
                      ? "bg-[var(--brand)]/15 text-[#f77419] dark:text-[var(--brand)]"
                      : "bg-red-500/10 text-red-600 dark:text-red-400"
                  }`}
                >
                  {Icons.ban("h-4 w-4")} {u.blocked ? "Unblock account" : "Block account"}
                </button>
)}
                </Gate>
                <Gate id="admin.users.adjust-balance" group="Admin Panel — Users" label="Adjust balance button">
                {isOwner && (
<button
                  type="button"
                  onClick={() => setAdjustFor(adjustFor === u.id ? null : u.id)}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold"
                >
                  {Icons.dollar("h-4 w-4")} Adjust balance
                </button>
)}
                </Gate>
                <Gate id="admin.users.checkin-contests" group="Admin Panel — Users" label="Check-in and contests button">
                {isOwner && (
<button
                  type="button"
                  onClick={() => setManualFor(manualFor === u.id ? null : u.id)}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold"
                >
                  {Icons.trophy("h-4 w-4")} Check-in & contests
                </button>
)}
                </Gate>
                <Gate id="admin.users.fix-country" group="Admin Panel — Users" label="Fix country button">
                {isOwner && (
<button
                  type="button"
                  onClick={() => {
                    setCountryFor(countryFor === u.id ? null : u.id);
                    setCountryPick(u.countryCode ?? "");
                  }}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold"
                >
                  {Icons.globe("h-4 w-4")} Fix country
                </button>
)}
                </Gate>
                <Gate id="admin.users.message" group="Admin Panel — Users" label="Message user button">
                {isOwner && (
<button
                  type="button"
                  onClick={() => {
                    setMessageFor(messageFor === u.id ? null : u.id);
                    setMessageText("");
                    setMessageTemplate("");
                  }}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold"
                >
                  {Icons.mail("h-4 w-4")} Message
                </button>
)}
                </Gate>
                <Gate id="admin.users.reset-login" group="Admin Panel — Users" label="Reset login button">
                {isOwner && (
<button
                  type="button"
                  onClick={() => {
                    setRowError(null);
                    setRowOk(null);
                    if (resetFor === u.id) {
                      setResetFor(null);
                      setResetPassword("");
                      setResetConfirm(false);
                      setResetDone(null);
                    } else {
                      setResetFor(u.id);
                      setResetEmail(u.email);
                      setResetPassword("");
                      setResetShowPassword(false);
                      setResetConfirm(false);
                      setResetDone(null);
                    }
                  }}
                  className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold"
                >
                  {Icons.mail("h-4 w-4")} Reset login
                </button>
)}
                </Gate>
              </div>
              </Gate>
              {countryFor === u.id && (
                <form
                  className="mt-3 flex flex-col gap-2 rounded-xl bg-[var(--surface-2)] p-3 sm:flex-row sm:items-end"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setRowError(null);
                    setRowOk(null);
                    fixCountry.mutate(u.id);
                  }}
                >
                  <div className="flex-1">
                    <label htmlFor={`fix-country-${u.id}`} className="text-xs font-normal text-[var(--dim)]">
                      Account country — set at sign-up from the login IP and locked since.
                      Use this when the sign-up connection resolved to the wrong country;
                      the user's withdraw methods follow it at once.
                    </label>
                    <select
                      id={`fix-country-${u.id}`}
                      value={countryPick}
                      onChange={(e) => setCountryPick(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none focus:border-[var(--brand)]"
                    >
                      <option value="">Pick the correct country…</option>
                      {COUNTRIES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.name} ({c.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="submit"
                    disabled={fixCountry.isPending || !countryPick}
                    className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                  >
                    {fixCountry.isPending ? "Saving…" : "Save country"}
                  </button>
                </form>
              )}
              {adjustFor === u.id && (
                <div className="mt-3 flex flex-col gap-2 rounded-xl bg-[var(--surface-2)] p-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      aria-label="Adjustment amount in dollars"
                      value={adjustAmount}
                      onChange={(e) => setAdjustAmount(e.target.value)}
                      inputMode="decimal"
                      placeholder="Amount $ (e.g. 5 or 2.50)"
                      className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none focus:border-[var(--brand)]"
                    />
                    <input
                      aria-label="Adjustment note"
                      {...FIELDS.adminAdjustBalance.note}
                      value={adjustNote}
                      onChange={(e) => setAdjustNote(e.target.value)}
                      placeholder="Note (for your admin record)"
                      className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none focus:border-[var(--brand)]"
                    />
                  </div>
                  <p className="text-xs font-semibold text-[var(--dim)]">Reduce / zero reason (shown in History):</p>
                  <MoneyBackReasonChoices value={adjustReasonCode} onChange={setAdjustReasonCode} />
                  <div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={adjust.isPending}
                        onClick={() => {
                          setRowError(null);
                          setRowOk(null);
                          adjust.mutate({ userId: u.id, mode: "add" });
                        }}
                        className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold disabled:opacity-60"
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        disabled={adjust.isPending}
                        onClick={() => {
                          setRowError(null);
                          setRowOk(null);
                          adjust.mutate({ userId: u.id, mode: "reduce" });
                        }}
                        className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold disabled:opacity-60"
                      >
                        Reduce
                      </button>
                      <button
                        type="button"
                        disabled={u.balanceCents <= 0 || adjust.isPending}
                        onClick={() => {
                          setRowError(null);
                          setRowOk(null);
                          adjust.mutate({ userId: u.id, mode: "zero" });
                        }}
                        className="rounded-full bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-600 disabled:opacity-60 dark:text-red-400"
                      >
                        Set to zero
                      </button>
                    </div>
                  </div>
                  <label className="flex flex-col gap-1 text-xs font-normal text-[var(--dim)]">
                    Where else does it count? (Every add also counts toward today's Daily Contest. A debit with a section reduces only that section — the balance is not touched. A Balance-only debit also reduces today's Daily Contest and open check-in progress. Set to zero always uses Balance only and clears the whole balance.)
                    <select
                      aria-label="Where the added balance counts"
                      value={adjustCountsIn}
                      onChange={(e) =>
                        setAdjustCountsIn(
                          e.target.value as
                            | "none"
                            | "checkin"
                            | "daily"
                            | "affiliate",
                        )
                      }
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-normal text-[var(--text)] outline-none focus:border-[var(--brand)]"
                    >
                      <option value="none">Balance only</option>
                      <option value="checkin">Weekly Check-in progress</option>
                      <option value="daily">Daily Contest (today)</option>
                      <option value="affiliate">Affiliate earnings</option>
                    </select>
                  </label>
                </div>
              )}
              {manualFor === u.id && (
                <ManualAdjustPanel token={token} userId={u.id} userName={u.name} />
              )}
              {messageFor === u.id && (
                <div className="mt-3 flex flex-col gap-2 rounded-xl bg-[var(--surface-2)] p-3">
                  <label className="flex flex-col gap-1 text-xs font-normal text-[var(--dim)]">
                    Message to {u.name} only — nobody else gets it. It arrives by email and in their bell notifications.
                    <select
                      aria-label="Message template"
                      value={messageTemplate}
                      onChange={(e) => {
                        const key = e.target.value;
                        setMessageTemplate(key);
                        const picked = MESSAGE_TEMPLATES.find(
                          (t) => t.key === key,
                        );
                        // A template copies its text into the box (the
                        // admin can edit it before sending); "Write your
                        // own" leaves the box empty for free text.
                        setMessageText(picked ? picked.text : "");
                      }}
                      className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-normal text-[var(--text)] outline-none focus:border-[var(--brand)]"
                    >
                      <option value="">Write your own</option>
                      {MESSAGE_TEMPLATES.map((t) => (
                        <option key={t.key} value={t.key}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                    <textarea
                      aria-label="Message to this user"
                      {...FIELDS.adminMessageUser.message}
                      value={messageText}
                      onChange={(e) => setMessageText(e.target.value)}
                      rows={3}
                      placeholder="Write the message…"
                      className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-normal text-[var(--text)] outline-none focus:border-[var(--brand)]"
                    />
                  </label>
                  <div>
                    <button
                      type="button"
                      disabled={
                        messageUser.isPending || messageText.trim().length === 0
                      }
                      onClick={() => {
                        setRowError(null);
                        setRowOk(null);
                        messageUser.mutate({ userId: u.id });
                      }}
                      className="flex items-center gap-1.5 rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      {Icons.send("h-4 w-4")}{" "}
                      {messageUser.isPending ? "Sending…" : "Send message"}
                    </button>
                  </div>
                </div>
              )}
              {resetFor === u.id && resetDone?.userId !== u.id && !resetConfirm && (
                <form
                  className="mt-3 flex flex-col gap-2 rounded-xl bg-[var(--surface-2)] p-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setRowError(null);
                    setRowOk(null);
                    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resetEmail.trim())) {
                      setRowError("Enter a valid email address.");
                      return;
                    }
                    if (resetPassword.length < 8) {
                      setRowError("New password must be at least 8 characters.");
                      return;
                    }
                    setResetConfirm(true);
                  }}
                >
                  <p className="text-xs font-normal text-[var(--dim)]">
                    For a user who lost their Google account or email: set a
                    new email + password on this same account ({u.name},{" "}
                    {u.userCode}) and give it to them. Balance, history and
                    everything else stay the same. They will sign in with
                    email + password.
                  </p>
                  <label className="flex flex-col gap-1 text-xs font-normal text-[var(--dim)]">
                    New email (keep the same email to only change the password)
                    <input
                      aria-label="New login email"
                      type="email"
                      autoComplete="off"
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      placeholder="new-email@example.com"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-normal text-[var(--text)] outline-none focus:border-[var(--brand)]"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs font-normal text-[var(--dim)]">
                    New password (at least 8 characters)
                    <span className="flex flex-col gap-2 sm:flex-row">
                      <input
                        aria-label="New login password"
                        type={resetShowPassword ? "text" : "password"}
                        autoComplete="new-password"
                        value={resetPassword}
                        onChange={(e) => setResetPassword(e.target.value)}
                        placeholder="New password"
                        className="min-w-0 w-full flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-normal text-[var(--text)] outline-none focus:border-[var(--brand)]"
                      />
                      <span className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setResetShowPassword(!resetShowPassword)}
                          className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold"
                        >
                          {resetShowPassword ? "Hide" : "Show"}
                        </button>
                        <button
                          type="button"
                          onClick={generateResetPassword}
                          className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold"
                        >
                          Generate
                        </button>
                      </span>
                    </span>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="submit"
                      className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white"
                    >
                      Reset login…
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setResetFor(null);
                        setResetPassword("");
                      }}
                      className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
              {resetFor === u.id && resetDone?.userId !== u.id && resetConfirm && (
                <div
                  role="alertdialog"
                  aria-label="Confirm login reset"
                  className="mt-3 flex flex-col gap-2 rounded-xl bg-amber-500/10 p-3 ring-1 ring-amber-500/40"
                >
                  <p className="text-sm font-semibold">
                    Reset login for {u.name} ({u.userCode})?
                  </p>
                  <p className="break-all text-sm">
                    Old email: {u.email}
                    <br />
                    New email: {resetEmail.trim().toLowerCase()}
                  </p>
                  <p className="text-xs font-normal text-[var(--dim)]">
                    The old password stops working and this user is signed
                    out everywhere at once.
                    {resetEmail.trim().toLowerCase() !== u.email
                      ? " The old email / Google account will no longer open this account."
                      : ""}{" "}
                    Balance and history do not change. Give the new email +
                    password to the user yourself.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={resetLogin.isPending}
                      onClick={() => {
                        setRowError(null);
                        setRowOk(null);
                        resetLogin.mutate({ userId: u.id });
                      }}
                      className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      {resetLogin.isPending
                        ? "Resetting…"
                        : "Yes, reset this login"}
                    </button>
                    <button
                      type="button"
                      disabled={resetLogin.isPending}
                      onClick={() => setResetConfirm(false)}
                      className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold disabled:opacity-60"
                    >
                      Back
                    </button>
                  </div>
                </div>
              )}
              {resetFor === u.id && resetDone?.userId === u.id && (
                <div className="mt-3 flex flex-col gap-2 rounded-xl bg-[var(--surface-2)] p-3">
                  <p className="text-sm font-semibold">
                    New login for {resetDone.name} — give this to the user:
                  </p>
                  <p className="break-all rounded-lg bg-[var(--surface)] px-3 py-2 font-mono text-sm">
                    Email: {resetDone.email}
                    <br />
                    Password: {resetDone.password}
                  </p>
                  <p className="text-xs font-normal text-[var(--dim)]">
                    Signed out {resetDone.sessionsRevoked} old session
                    {resetDone.sessionsRevoked === 1 ? "" : "s"}. Tell the
                    user to sign in with email + password, then change the
                    password themselves. This setup is shown only here —
                    close it when you have given it.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void copyTextToClipboard(
                          `TapOne login\nEmail: ${resetDone.email}\nPassword: ${resetDone.password}`,
                        ).then((ok) => setResetCopied(ok ? "ok" : "fail"));
                      }}
                      className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white"
                    >
                      {resetCopied === "ok"
                        ? "Copied"
                        : resetCopied === "fail"
                          ? "Copy failed"
                          : "Copy setup"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setResetFor(null);
                        setResetDone(null);
                        setResetPassword("");
                        setResetCopied("idle");
                      }}
                      className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold"
                    >
                      Done
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
        </Gate>
        <AdminPager
          page={page}
          total={users.data?.total ?? 0}
          shown={filtered.length}
          onPage={(n) => pager.go(n, users.data?.nextCursor ?? null)}
        />
        </>
      )}
    </div>
  );
}

// ------------------------------------------- manual adjust panel (users)
// Admin → Users → "Check-in & contests": add / reduce / zero one user's
// Weekly Check-in progress (their currently open 24h window only),
// today's Daily Contest earnings, this week's Affiliate Contest
// valid invites, and their lifetime earnings (the Top 100 total —
// the balance is never touched there, and a reduce/zero never
// lowers the level). Shows the live values first (real vs manual),
// so the owner adjusts with eyes open, then the last few
// adjustments as the audit trail. No balance change happens here —
// balance adds live in "Adjust balance" above (with its own
// "counts in" choice).
const ADJUST_KIND_LABELS: Record<string, string> = {
  checkin_cents: "Check-in",
  daily_cents: "Daily Contest",
  affiliate_cents: "Affiliate earnings",
  affiliate_invites: "Affiliate invites",
  balance_cents: "Balance",
  lifetime_cents: "Lifetime earnings (Top 100)",
};

function ManualAdjustPanel({
  token,
  userId,
  userName,
}: {
  token: string;
  userId: number;
  userName: string;
}) {
  const queryClient = useQueryClient();
  const [checkinAmount, setCheckinAmount] = useState("");
  const [dailyAmount, setDailyAmount] = useState("");
  const [inviteCount, setInviteCount] = useState("");
  const [lifetimeAmount, setLifetimeAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const state = useQuery({
    queryKey: ["admin-adjust-state", token, userId],
    queryFn: () => api.adminGetUserAdjustState({ adminToken: token, userId }),
  });
  const history = useQuery({
    queryKey: ["admin-adjustments", token, userId],
    queryFn: () =>
      api.adminListAdjustments({ adminToken: token, userId, limit: 5 }),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({
      queryKey: ["admin-adjust-state", token, userId],
    });
    void queryClient.invalidateQueries({
      queryKey: ["admin-adjustments", token, userId],
    });
    void queryClient.invalidateQueries({ queryKey: ["admin-users", token] });
  };
  const done = (msg: string) => {
    setOk(msg);
    setError(null);
    refresh();
  };
  const fail = (e: Error) => {
    setError(e.message);
    setOk(null);
  };
  const parseDollars = (raw: string): number | null => {
    const n = Number.parseFloat(raw);
    if (!Number.isFinite(n)) return null;
    return Math.round(n * 100);
  };

  const checkin = useMutation({
    mutationFn: async (mode: "add" | "reduce" | "zero") => {
      const cents = mode === "zero" ? 0 : parseDollars(checkinAmount);
      if (cents === null || (mode !== "zero" && cents <= 0))
        throw new Error("Enter an amount above $0.00.");
      return api.adminAdjustCheckin({
        adminToken: token,
        userId,
        mode,
        amountCents: cents,
        note: "Admin adjustment",
      });
    },
    onSuccess: (d, mode) => {
      const cents = mode === "add" ? parseDollars(checkinAmount) : null;
      setCheckinAmount("");
      done(
        (d.waiting
          ? `Check-in Day ${d.completedPosition ?? d.position} complete — its bonus is paid.`
          : `Check-in progress is now ${fmt(d.earnedCents)} of ${fmt(d.goalCents)} (Day ${d.position}).`) +
          (mode === "add" && cents !== null
            ? ` ${fmt(cents)} also added to their balance.`
            : ""),
      );
    },
    onError: fail,
  });

  const daily = useMutation({
    mutationFn: async (mode: "add" | "reduce" | "zero") => {
      const cents = mode === "zero" ? 0 : parseDollars(dailyAmount);
      if (cents === null || (mode !== "zero" && cents <= 0))
        throw new Error("Enter an amount above $0.00.");
      return api.adminAdjustDailyContest({
        adminToken: token,
        userId,
        mode,
        amountCents: cents,
        note: "Admin adjustment",
      });
    },
    onSuccess: (d, mode) => {
      const cents = mode === "add" ? parseDollars(dailyAmount) : null;
      setDailyAmount("");
      done(
        `Daily Contest earnings today are now ${fmt(d.earnedCents)} (real ${fmt(d.realCents)} + manual ${fmt(d.manualCents)}).` +
          (mode === "add" && cents !== null
            ? ` ${fmt(cents)} also added to their balance.`
            : ""),
      );
    },
    onError: fail,
  });

  const invites = useMutation({
    mutationFn: async (mode: "add" | "reduce" | "zero") => {
      const n = mode === "zero" ? 0 : Number.parseInt(inviteCount, 10);
      if (!Number.isInteger(n) || (mode !== "zero" && n < 1))
        throw new Error("Enter a whole number of invites (at least 1).");
      return api.adminAdjustAffiliateInvites({
        adminToken: token,
        userId,
        mode,
        count: n,
        note: "Admin adjustment",
      });
    },
    onSuccess: (d) => {
      setInviteCount("");
      done(
        `Affiliate Contest invites this week are now ${d.validInvites} (real ${d.realInvites} + manual ${d.manualInvites}).`,
      );
    },
    onError: fail,
  });

  // Lifetime earnings — Top 100 (owner order 2026-11-30): the
  // balance is never touched here, and nothing shows in the user's
  // History. An add can unlock a level reward (the message says so
  // when the fresh balance comes back higher); reducing or zeroing
  // never lowers the level.
  const lifetime = useMutation({
    mutationFn: async (mode: "add" | "reduce" | "zero") => {
      const cents = mode === "zero" ? 0 : parseDollars(lifetimeAmount);
      if (cents === null || (mode !== "zero" && cents <= 0))
        throw new Error("Enter an amount above $0.00.");
      return api.adminAdjustLifetimeEarned({
        adminToken: token,
        userId,
        mode,
        amountCents: cents,
        note: "Admin adjustment",
      });
    },
    onSuccess: (d) => {
      const prevBalance = state.data?.balanceCents ?? 0;
      setLifetimeAmount("");
      done(
        `Lifetime earnings are now ${fmt(d.lifetimeEarnedCents)} (Top 100).` +
          (d.balanceCents > prevBalance
            ? ` A level reward of ${fmt(d.balanceCents - prevBalance)} was also paid to their balance.`
            : ` Balance unchanged.`),
      );
    },
    onError: fail,
  });

  const s = state.data;
  const busy =
    checkin.isPending ||
    daily.isPending ||
    invites.isPending ||
    lifetime.isPending;
  const pill =
    "rounded-full bg-[var(--surface)] px-3 py-2 text-sm font-semibold disabled:opacity-60";
  const pillDanger =
    "rounded-full bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-600 disabled:opacity-60 dark:text-red-400";

  return (
    <div className="mt-3 rounded-xl bg-[var(--surface-2)] p-3 sm:p-4">
      <p className="font-display text-sm font-semibold">
        Check-in &amp; contests — {userName}
      </p>
      <p className="mt-0.5 text-xs leading-relaxed text-[var(--dim)]">
        Add, reduce, or set to zero. Adding money here also adds the
        same amount to the user’s balance (like a real earning) —
        invites are counts, not money, so they never touch the
        balance. Reducing takes progress away only — it never takes
        balance away. A completed check-in day can never be changed
        (its bonus is already paid).
      </p>
      {error && (
        <p
          role="alert"
          className="mt-2 text-sm font-medium text-red-600 dark:text-red-400"
        >
          {error}
        </p>
      )}
      {ok && (
        <p
          role="status"
          className="mt-2 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]"
        >
          {ok}
        </p>
      )}
      {state.isPending ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
      ) : s ? (
        <div className="mt-3 space-y-4">
          <section>
            <p className="text-sm font-semibold">Weekly Check-in</p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {s.checkin.waiting
                ? `Day complete — bonus paid. Next 24-hour window opens ${s.checkin.nextDayStartsAt ? fmtDateTime(s.checkin.nextDayStartsAt) : "soon"}.`
                : `Day ${s.checkin.position}: ${fmt(s.checkin.earnedCents)} of ${fmt(s.checkin.goalCents)} earned in this 24-hour window.`}
            </p>
            {!s.checkin.waiting && s.checkin.earnedCents <= 0 && (
              <p className="mt-0.5 text-xs text-[var(--dim)]">
                Progress is already $0.00 — nothing to reduce.
              </p>
            )}
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input
                aria-label="Check-in amount in dollars"
                value={checkinAmount}
                onChange={(e) => setCheckinAmount(e.target.value)}
                inputMode="decimal"
                placeholder="Amount $ (e.g. 1 or 0.50)"
                disabled={s.checkin.waiting || busy}
                className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none focus:border-[var(--brand)] disabled:opacity-60"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={s.checkin.waiting || checkin.isPending}
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    checkin.mutate("add");
                  }}
                  className={pill}
                >
                  Add
                </button>
                <button
                  type="button"
                  disabled={
                    s.checkin.waiting ||
                    s.checkin.earnedCents <= 0 ||
                    checkin.isPending
                  }
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    checkin.mutate("reduce");
                  }}
                  className={pill}
                >
                  Reduce
                </button>
                <button
                  type="button"
                  disabled={
                    s.checkin.waiting ||
                    s.checkin.earnedCents <= 0 ||
                    checkin.isPending
                  }
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    checkin.mutate("zero");
                  }}
                  className={pillDanger}
                >
                  Set to zero
                </button>
              </div>
            </div>
          </section>
          <section>
            <p className="text-sm font-semibold">Daily Contest — today</p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {`Today (${s.daily.dayKey}): ${fmt(s.daily.earnedCents)} in the Daily Contest (real ${fmt(s.daily.realCents)} + manual ${fmt(s.daily.manualCents)}).`}
            </p>
            {s.daily.earnedCents <= 0 && (
              <p className="mt-0.5 text-xs text-[var(--dim)]">
                Today’s earnings are already $0.00 — nothing to reduce.
              </p>
            )}
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input
                aria-label="Daily Contest amount in dollars"
                value={dailyAmount}
                onChange={(e) => setDailyAmount(e.target.value)}
                inputMode="decimal"
                placeholder="Amount $ (e.g. 2 or 0.50)"
                disabled={busy}
                className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none focus:border-[var(--brand)] disabled:opacity-60"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={daily.isPending}
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    daily.mutate("add");
                  }}
                  className={pill}
                >
                  Add
                </button>
                <button
                  type="button"
                  disabled={s.daily.earnedCents <= 0 || daily.isPending}
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    daily.mutate("reduce");
                  }}
                  className={pill}
                >
                  Reduce
                </button>
                <button
                  type="button"
                  disabled={s.daily.earnedCents <= 0 || daily.isPending}
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    daily.mutate("zero");
                  }}
                  className={pillDanger}
                >
                  Set to zero
                </button>
              </div>
            </div>
          </section>
          <section>
            <p className="text-sm font-semibold">
              Affiliate Contest — this week
            </p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {`Week of ${s.affiliate.weekKey}: ${s.affiliate.validInvites} valid invites (real ${s.affiliate.realInvites} + manual ${s.affiliate.manualInvites}). No fake accounts are created — the manual count lives only here.`}
            </p>
            {s.affiliate.validInvites <= 0 && (
              <p className="mt-0.5 text-xs text-[var(--dim)]">
                No valid invites this week — nothing to remove.
              </p>
            )}
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input
                aria-label="Affiliate Contest invites to add or remove"
                value={inviteCount}
                onChange={(e) => setInviteCount(e.target.value)}
                inputMode="numeric"
                placeholder="Invites (e.g. 5)"
                disabled={busy}
                className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none focus:border-[var(--brand)] disabled:opacity-60"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={invites.isPending}
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    invites.mutate("add");
                  }}
                  className={pill}
                >
                  Add
                </button>
                <button
                  type="button"
                  disabled={
                    s.affiliate.validInvites <= 0 || invites.isPending
                  }
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    invites.mutate("reduce");
                  }}
                  className={pill}
                >
                  Remove
                </button>
                <button
                  type="button"
                  disabled={
                    s.affiliate.validInvites <= 0 || invites.isPending
                  }
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    invites.mutate("zero");
                  }}
                  className={pillDanger}
                >
                  Set to zero
                </button>
              </div>
            </div>
          </section>
          <section>
            <p className="text-sm font-semibold">
              Lifetime earnings — Top 100
            </p>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              {`Lifetime total: ${fmt(s.lifetime.totalEarnedCents)} — this is the number the Top 100 board ranks by. Balance is never touched here, and nothing shows in the user's History. An add can unlock a level reward; reducing or zeroing never lowers the level, and the $1 contest gate follows the new lifetime at once.`}
            </p>
            {s.lifetime.totalEarnedCents <= 0 && (
              <p className="mt-0.5 text-xs text-[var(--dim)]">
                Lifetime earnings are already $0.00 — nothing to reduce.
              </p>
            )}
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <input
                aria-label="Lifetime earnings amount in dollars"
                value={lifetimeAmount}
                onChange={(e) => setLifetimeAmount(e.target.value)}
                inputMode="decimal"
                placeholder="Amount $ (e.g. 10 or 0.50)"
                disabled={busy}
                className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm outline-none focus:border-[var(--brand)] disabled:opacity-60"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={lifetime.isPending}
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    lifetime.mutate("add");
                  }}
                  className={pill}
                >
                  Add
                </button>
                <button
                  type="button"
                  disabled={
                    s.lifetime.totalEarnedCents <= 0 || lifetime.isPending
                  }
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    lifetime.mutate("reduce");
                  }}
                  className={pill}
                >
                  Reduce
                </button>
                <button
                  type="button"
                  disabled={
                    s.lifetime.totalEarnedCents <= 0 || lifetime.isPending
                  }
                  onClick={() => {
                    setError(null);
                    setOk(null);
                    lifetime.mutate("zero");
                  }}
                  className={pillDanger}
                >
                  Set to zero
                </button>
              </div>
            </div>
          </section>
          {history.data && history.data.adjustments.length > 0 && (
            <section>
              <p className="text-sm font-semibold">Recent adjustments</p>
              <ul className="mt-1 space-y-1 text-xs text-[var(--dim)]">
                {history.data.adjustments.map((a) => (
                  <li key={a.id}>
                    {ADJUST_KIND_LABELS[a.kind] ?? a.kind} ·{" "}
                    {a.kind === "affiliate_invites"
                      ? `${a.deltaCount > 0 ? "+" : ""}${a.deltaCount} invite${Math.abs(a.deltaCount) === 1 ? "" : "s"}`
                      : `${a.deltaCents >= 0 ? "+" : "-"}${fmt(Math.abs(a.deltaCents))}`}{" "}
                    · {a.periodKey || "—"} · {fmtDateTime(a.createdAt)}
                    {a.note && a.note !== "Admin adjustment"
                      ? ` · ${a.note}`
                      : ""}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <p className="mt-3 text-sm text-red-600 dark:text-red-400">
          Could not load this user’s values.
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------- withdrawals


function WithdrawalsTab({ token, actor, onOpenFaceTab }: { token: string; actor: AdminActorInfo | null; onOpenFaceTab: () => void }) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<"pending" | "approved" | "rejected" | "awaiting_verification" | "all">("pending");
  const [search, setSearch] = useState("");
  const pager = useCursorStack(); const page = pager.page;
  const [notes, setNotes] = useState<Record<number, string>>({});
  // Missing D / #46: external payment reference per withdrawal.
  const [references, setReferences] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<number, boolean>>({});
  const [bulkTick, setBulkTick] = useState(false);
  const [bulkPrefix, setBulkPrefix] = useState("");
  const [bulkMsg, setBulkMsg] = useState<string | null>(null);

  const list = useQuery({
    queryKey: ["admin-withdrawals", token, status, page, pager.cursor, search],
    queryFn: () =>
      api.adminListWithdrawals({
        adminToken: token,
        status,
        limit: ADMIN_PAGE_SIZE,
        offset: 0,
        cursor: pager.cursor,
        search,
      }),
  });

  const heldCount = useQuery({
    queryKey: ["admin-withdrawals-held-count", token],
    queryFn: () => api.adminListWithdrawals({ adminToken: token, status: "awaiting_verification", limit: 1, offset: 0, search: "" }),
  });
  const bulkApprove = useMutation({
    mutationFn: async () => {
      const items = (list.data?.withdrawals ?? []).filter((w) => selected[w.id]).map((w) => ({ withdrawalId: w.id, paymentReference: `${bulkPrefix.trim()}-${w.id}` }));
      return api.adminBulkApproveWithdrawals({ adminToken: token, ownerTick: true, items });
    },
    onSuccess: (d) => { setBulkMsg(`Bulk approve: ${d.approved} approved${d.skipped.length ? `, ${d.skipped.length} skipped (${d.skipped.map((s) => `#${s.withdrawalId} ${s.reason}`).join("; ")})` : ""}.`); setSelected({}); void queryClient.invalidateQueries({ queryKey: ["admin-withdrawals", token] }); },
    onError: (e) => setError(e.message),
  });
  const decide = useMutation({
    mutationFn: async (input: { id: number; decision: "approved" | "rejected" }) =>
      api.adminDecideWithdrawal({
        adminToken: token,
        withdrawalId: input.id,
        decision: input.decision,
        note: notes[input.id]?.trim() ?? "",
        paymentReference: references[input.id]?.trim() ?? "",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-withdrawals", token] });
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
    onError: (e) => setError(e.message),
  });

  return (
    <div>
      <Gate id="admin.withdrawals.title" group="Admin Panel — Withdrawals" label="Withdrawals title"><h1 className="font-display text-2xl font-bold">Withdrawals</h1></Gate>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Pay the user first, write the payment reference (transaction / receipt
        number), then Approve — the user sees the new status and the reference
        immediately. One reference can settle only one withdrawal. Reject
        returns the amount to their balance.
      </p>
      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Status filter">
        <Gate id="admin.withdrawals.status-filter" group="Admin Panel — Withdrawals" label="Status filter buttons">
        {([
          ["pending", "Pending"],
          ["awaiting_verification", `Awaiting verification${heldCount.data ? ` (${heldCount.data.total})` : ""}`],
          ["approved", "Approved"],
          ["rejected", "Rejected"],
          ["all", "All"],
        ] as const).map(([s, label]) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={status === s}
            onClick={() => {
              setStatus(s);
              pager.go(0, null);
            }}
            className={`rounded-full px-4 py-2 text-sm font-semibold ring-1 transition ${
              status === s ? "bg-[var(--brand)] text-white ring-[var(--brand)]" : "bg-[var(--surface)] ring-[var(--border)]"
            }`}
          >
            {label}
          </button>
        ))}
        </Gate>
        <Gate id="admin.withdrawals.search" group="Admin Panel — Withdrawals" label="Search withdrawals box">
        <input
          aria-label="Search withdrawals"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            pager.go(0, null);
          }}
          placeholder="Search name, email, ID or method…"
          className={ADMIN_SEARCH_CLS}
        />
        </Gate>
        <Gate id="admin.withdrawals.csv" group="Admin Panel — Withdrawals" label="Withdrawals CSV download">
        {actor?.role === "owner" && (
        <CsvDownloadButton
          token={token}
          kind="withdrawals"
          search={search}
          status={status}
          onError={setError}
        />
        )}
        </Gate>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {actor?.role === "owner" && status === "pending" && (
        <Gate id="admin.withdrawals.bulk" group="Admin Panel — Withdrawals" label="Bulk approve box">
        <div className="mt-4 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          <p className="text-sm font-semibold">Bulk approve (verified + up to $10) — send the money yourself first; there is no auto-pay. Oldest first in the queue.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input aria-label="Bulk payment reference prefix" value={bulkPrefix} onChange={(e) => setBulkPrefix(e.target.value)} placeholder="Payment reference prefix (har row: prefix-id)" className="min-w-56 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm" />
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bulkTick} onChange={(e) => setBulkTick(e.target.checked)} /> I have sent the money</label>
            <button type="button" disabled={!bulkTick || !bulkPrefix.trim() || bulkApprove.isPending || !Object.values(selected).some(Boolean)} onClick={() => { setError(null); bulkApprove.mutate(); }} className="rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60">Bulk approve selected</button>
            <button type="button" onClick={() => {
              const rows = (list.data?.withdrawals ?? []).filter((w) => selected[w.id]);
              const csv = ["id,user,email,amount_usd,method,details", ...rows.map((w) => [w.id, w.userName, w.userEmail, (w.amountCents/100).toFixed(2), w.methodLabel, Object.entries(w.details).map(([k,v]) => `${k}: ${v}`).join(" | ")].map((v) => `"${String(v).replaceAll('"','""')}"`).join(","))].join("\n");
              const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "tapone-payouts.csv"; a.click(); URL.revokeObjectURL(a.href);
            }} className="rounded-full bg-[var(--surface-2)] px-5 py-2.5 text-sm font-semibold">Download payout CSV</button>
          </div>
          {bulkMsg && <p className="mt-2 text-sm">{bulkMsg}</p>}
        </div>
        </Gate>
      )}
      {list.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : list.data && (list.data.withdrawals.length > 0 || list.data.total > 0) ? (
        <>
        <Gate id="admin.withdrawals.list" group="Admin Panel — Withdrawals" label="Withdrawals list">
        <ul className="mt-4 space-y-3">
          {list.data.withdrawals.map((w) => (
            <li key={w.id} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  {actor?.role === "owner" && w.status === "pending" && w.amountCents <= 1000 && (
                    <label className="mb-1 flex items-center gap-2 text-xs font-semibold"><input type="checkbox" checked={!!selected[w.id]} onChange={(e) => setSelected((s) => ({ ...s, [w.id]: e.target.checked }))} /> Bulk select</label>
                  )}
                  <p className="font-display text-xl font-extrabold">{fmt(w.amountCents)}</p>
                  <p className="mt-0.5 text-sm font-normal">
                    {w.userName} <span className="font-normal text-[var(--dim)]">({w.userCode} · {w.userEmail})</span>
                  </p>
                  <p className="text-xs text-[var(--dim)]">
                    {w.methodLabel} · Requested {fmtDateTime(w.createdAt)}
                    {w.decidedAt ? ` · Decided ${fmtDateTime(w.decidedAt)}` : ""}
                  </p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    w.status === "pending" || w.status === "awaiting_verification"
                      ? "bg-[var(--gold)]/15 text-[#9a6200] dark:text-[var(--gold)]"
                      : w.status === "approved"
                        ? "bg-[var(--brand)]/15 text-[#f77419] dark:text-[var(--brand)]"
                        : "bg-red-500/10 text-red-600 dark:text-red-400"
                  }`}
                >
                  {w.status === "awaiting_verification" ? "AWAITING VERIFICATION" : w.status.toUpperCase()}
                </span>
              </div>
              <dl className="mt-3 grid gap-1.5 rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm sm:grid-cols-2">
                {Object.entries(w.details).map(([k, v]) => (
                  <div key={k} className="flex gap-2">
                    <dt className="font-normal capitalize text-[var(--dim)]">{k}:</dt>
                    <dd className="break-all font-normal">{v}</dd>
                  </div>
                ))}
              </dl>
              <Gate id="admin.withdrawals.copy-details" group="Admin Panel — Withdrawals" label="Copy payout details button">
              <button type="button" onClick={() => { void navigator.clipboard?.writeText(`${w.userName} (${w.userCode}) ${fmt(w.amountCents)} via ${w.methodLabel} — ${Object.entries(w.details).map(([k,v]) => `${k}: ${v}`).join(" · ")}`); }} className="mt-2 rounded-full bg-[var(--surface-2)] px-4 py-2 text-xs font-semibold">Copy payout details</button>
              </Gate>
              {w.status === "awaiting_verification" ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  <Gate id="admin.withdrawals.face-button" group="Admin Panel — Withdrawals" label="Open Face verification button">
                  {actorCan(actor, "face_verify") && (
<button type="button" onClick={onOpenFaceTab} className="rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white">
                    Open Face verification
                  </button>
)}
                  </Gate>
                  {actorCan(actor, "withdrawals_approve") && (
<button
                    type="button"
                    disabled={decide.isPending}
                    onClick={() => { if (!window.confirm(`Reject ${fmt(w.amountCents)} withdrawal for ${w.userName} and refund it to their balance?`)) return; setError(null); decide.mutate({ id: w.id, decision: "rejected" }); }}
                    className="flex items-center gap-1.5 rounded-full bg-red-500/10 px-5 py-2.5 text-sm font-semibold text-red-600 disabled:opacity-60 dark:text-red-400"
                  >
                    {Icons.x("h-4 w-4")} Reject &amp; refund
                  </button>
)}
                </div>
              ) : w.status === "pending" && actorCan(actor, "withdrawals_approve") ? (
                <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                  <input
                    aria-label={`Payment reference for withdrawal ${w.id}`}
                    {...FIELDS.adminDecideWithdrawal.paymentReference}
                    value={references[w.id] ?? ""}
                    onChange={(e) => setReferences((n) => ({ ...n, [w.id]: e.target.value }))}
                    placeholder="Payment reference (transaction / receipt no.) — required to approve"
                    className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
                  />
                  <input
                    aria-label={`Note for withdrawal ${w.id}`}
                    {...FIELDS.adminDecideWithdrawal.note}
                    value={notes[w.id] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [w.id]: e.target.value }))}
                    placeholder="Note for the user (optional)"
                    className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
                  />
                  <Gate id="admin.withdrawals.approve" group="Admin Panel — Withdrawals" label="Approve withdrawal button">
                  <button
                    type="button"
                    disabled={decide.isPending}
                    onClick={() => {
                      setError(null);
                      const reference = references[w.id]?.trim() ?? "";
                      if (!reference) {
                        setError("Write the payment reference first (transaction or receipt number), then approve.");
                        return;
                      }
                      // Two-step: confirm amount + destination + reference.
                      const destination = Object.values(w.details).join(" · ");
                      if (!window.confirm(
                        `Approve ${fmt(w.amountCents)} to ${w.userName} via ${w.methodLabel}?\nDestination: ${destination}\nPayment reference: ${reference}`,
                      )) return;
                      decide.mutate({ id: w.id, decision: "approved" });
                    }}
                    className="flex items-center justify-center gap-1.5 rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
                  >
                    {Icons.check("h-4 w-4")} Approve
                  </button>
                  </Gate>
                  <Gate id="admin.withdrawals.reject" group="Admin Panel — Withdrawals" label="Reject withdrawal button">
                  <button
                    type="button"
                    disabled={decide.isPending}
                    onClick={() => {
                      if (!window.confirm(`Reject ${fmt(w.amountCents)} withdrawal for ${w.userName} and refund it to their balance?`)) return;
                      setError(null);
                      decide.mutate({ id: w.id, decision: "rejected" });
                    }}
                    className="flex items-center justify-center gap-1.5 rounded-full bg-red-500/10 px-5 py-2.5 text-sm font-semibold text-red-600 disabled:opacity-60 dark:text-red-400"
                  >
                    {Icons.x("h-4 w-4")} Reject
                  </button>
                  </Gate>
                </div>
              ) : (
                <>
                  {w.paymentReference ? (
                    <p className="mt-2 text-sm"><span className="font-normal">Payment reference:</span> {w.paymentReference}</p>
                  ) : null}
                  {w.adminNote ? <p className="mt-2 text-sm"><span className="font-normal">Your note:</span> {w.adminNote}</p> : null}
                </>
              )}
            </li>
          ))}
        </ul>
        </Gate>
        <AdminPager
          page={page}
          total={list.data.total}
          shown={list.data.withdrawals.length}
          onPage={(n) => pager.go(n, list.data.nextCursor)}
        />
        </>
      ) : (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          {search
            ? "No withdrawals match this search."
            : `No ${status === "all" ? "" : status === "awaiting_verification" ? "awaiting verification " : `${status} `}withdrawals.`}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- content

type ContentItemData = ApiResponse<typeof api, "adminListContent">["items"][number];

interface ContentForm {
  id?: number;
  kind: "offerwall" | "survey" | "game";
  // Where this wall's card shows (owner order 2026-11-30): picked
  // per wall in the form below. Game rows always show in Games.
  showIn: "offerwalls" | "partners" | "both" | "games";
  title: string;
  provider: string;
  description: string;
  rewardDollars: string;
  url: string;
  feedUrl: string;
  feedAuthKind: "none" | "bearer";
  feedSecret: string;
  clearFeedSecret: boolean;
  feedSecretSet: boolean;
  feedCategory: string;
  feedCategoryMode: "include" | "exclude";
  imageUrl: string;
  badge: string;
  platform: "android" | "ios" | "both";
  milestonesText: string;
  countries: string;
  featured: boolean;
  active: boolean;
  sortOrder: string;
}

const EMPTY_FORM: ContentForm = {
  kind: "offerwall",
  showIn: "offerwalls",
  title: "",
  provider: "",
  description: "",
  rewardDollars: "",
  url: "",
  feedUrl: "",
  feedAuthKind: "none",
  feedSecret: "",
  clearFeedSecret: false,
  feedSecretSet: false,
  feedCategory: "",
  feedCategoryMode: "include",
  imageUrl: "",
  badge: "",
  platform: "android",
  milestonesText: "",
  countries: "ALL",
  featured: false,
  active: true,
  sortOrder: "0",
};

function WithdrawMethodsTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [countryCodes, setCountryCodes] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [fieldLabels, setFieldLabels] = useState<string[]>([""]);
  const [editing, setEditing] = useState<{
    id: number;
    label: string;
    imageUrl: string;
    fieldLabels: string[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const inputCls =
    "w-full rounded-xl bg-[var(--surface)] px-3.5 py-2.5 text-sm font-normal ring-1 ring-[var(--border)] outline-none focus:ring-[var(--brand)]";

  const [methodPage, setMethodPage] = useState(0);
  const [methodSearch, setMethodSearch] = useState("");
  const list = useQuery({
    queryKey: ["admin-withdraw-methods", token, methodPage, methodSearch],
    queryFn: () =>
      api.adminListWithdrawMethods({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: methodPage * ADMIN_PAGE_SIZE,
        search: methodSearch,
      }),
  });

  const invalidate = () =>
    void queryClient.invalidateQueries({ queryKey: ["admin-withdraw-methods", token] });

  const add = useMutation({
    mutationFn: async () => {
      const usedKeys = new Set<string>();
      const fields = fieldLabels
        .map((f) => f.trim())
        .filter(Boolean)
        .map((f, i) => {
          let key =
            f
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "_")
              .replace(/^_+|_+$/g, "")
              .slice(0, 30) || `field${i + 1}`;
          if (!/^[a-z]/.test(key)) key = `f_${key}`;
          while (usedKeys.has(key)) key = `${key}_x`;
          usedKeys.add(key);
          return { key, label: f };
        });
      return api.adminAddWithdrawMethod({
        adminToken: token,
        countryCodes: [...countryCodes],
        label: label.trim(),
        imageUrl: imageUrl.trim() || undefined,
        fields,
      });
    },
    onSuccess: (data) => {
      const added = data.ids.length;
      const skipped = data.skipped ?? [];
      const parts: string[] = [];
      if (added > 0)
        parts.push(
          `"${label.trim()}" added to ${added} ${added === 1 ? "country" : "countries"} — it now shows on the Withdraw page of users from ${added === 1 ? "that country" : "those countries"}.`,
        );
      if (skipped.length > 0)
        parts.push(
          `Skipped: ${skipped.map((s) => `${s.countryName} — ${s.reason}`).join("; ")}`,
        );
      if (added === 0) setError(parts.join(" ") || "Nothing was added.");
      else {
        setNotice(parts.join(" "));
        setError(null);
      }
      setCountryCodes([]);
      setLabel("");
      setImageUrl("");
      setFieldLabels([""]);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const update = useMutation({
    mutationFn: async () => {
      if (!editing) throw new Error("Nothing is being edited.");
      const usedKeys = new Set<string>();
      const fields = editing.fieldLabels
        .map((f) => f.trim())
        .filter(Boolean)
        .map((f, i) => {
          let key =
            f
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "_")
              .replace(/^_+|_+$/g, "")
              .slice(0, 30) || `field${i + 1}`;
          if (!/^[a-z]/.test(key)) key = `f_${key}`;
          while (usedKeys.has(key)) key = `${key}_x`;
          usedKeys.add(key);
          return { key, label: f };
        });
      if (!editing.label.trim())
        throw new Error("Give the method a name.");
      if (fields.length === 0)
        throw new Error("Add at least one detail field.");
      return api.adminUpdateWithdrawMethod({
        adminToken: token,
        id: editing.id,
        label: editing.label.trim(),
        imageUrl: editing.imageUrl.trim() || null,
        fields,
      });
    },
    onSuccess: () => {
      setNotice("Method updated — the change shows on users' Withdraw pages right away.");
      setEditing(null);
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const remove = useMutation({
    mutationFn: async (input: { id: number }) =>
      api.adminRemoveWithdrawMethod({ adminToken: token, id: input.id }),
    onSuccess: () => {
      setNotice("Method removed — it no longer shows to that country's users.");
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  // Built-in per-country sets: the owner's ticked method ids per group,
  // seeded from the server's effective sets whenever they reload. A
  // Save writes the override to site settings — it applies to every
  // user of that country at once, no redeploy.
  const [builtinEdits, setBuiltinEdits] = useState<Record<string, string[]>>({});
  useEffect(() => {
    if (!list.data) return;
    setBuiltinEdits(
      Object.fromEntries(
        list.data.builtIns.map((g) => [g.countryCode, g.methods.map((m) => m.id)]),
      ),
    );
  }, [list.data]);

  const saveBuiltins = useMutation({
    mutationFn: async (input: { countryCode: string; methodIds: string[] }) =>
      api.adminSetBuiltinWithdrawMethods({
        adminToken: token,
        groups: [input],
        resetGroups: [],
      }),
    onSuccess: (_data, input) => {
      setNotice(
        `Built-in methods for ${input.countryCode} saved — every user from that country sees the new set on their Withdraw page right away.`,
      );
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const resetBuiltins = useMutation({
    mutationFn: async (input: { countryCode: string }) =>
      api.adminSetBuiltinWithdrawMethods({
        adminToken: token,
        groups: [],
        resetGroups: [input.countryCode],
      }),
    onSuccess: (_data, input) => {
      setNotice(`Built-in methods for ${input.countryCode} are back to the site defaults.`);
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const submit = () => {
    if (countryCodes.length === 0) {
      setError("Pick at least one country first.");
      return;
    }
    if (!label.trim()) {
      setError("Give the method a name, e.g. Alipay.");
      return;
    }
    if (fieldLabels.every((f) => !f.trim())) {
      setError("Add at least one detail field — what the user must type when withdrawing, e.g. Alipay account.");
      return;
    }
    setError(null);
    add.mutate();
  };

  const groups = new Map<string, NonNullable<typeof list.data>["methods"]>();
  for (const m of list.data?.methods ?? []) {
    const g = groups.get(m.countryCode) ?? [];
    g.push(m);
    groups.set(m.countryCode, g);
  }

  return (
    <div>
      <Gate id="admin.methods.title" group="Admin Panel — Withdraw Methods" label="Withdraw Methods title"><h1 className="font-display text-2xl font-bold">Withdraw Methods</h1></Gate>
      <Gate id="admin.methods.intro" group="Admin Panel — Withdraw Methods" label="Withdraw Methods intro note">
      <p className="mt-1 max-w-xl text-sm text-[var(--dim)]">
        Every withdraw method is listed on this page: the built-in methods
        for each country first, then the extra methods you add. Add a payment
        method for one or more countries and it appears on the Withdraw page of{" "}
        <strong className="text-[var(--text)]">every user whose login country is that country</strong>,
        next to that country's built-in methods.
      </p>
      </Gate>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm font-normal text-[#f77419] dark:text-[var(--brand)]">{notice}</p>
      )}

      <Gate id="admin.methods.add" group="Admin Panel — Withdraw Methods" label="Add a method box">
      <section className="mt-5 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5" aria-label="Add a withdraw method">
        <h2 className="font-display text-base font-bold">Add a method</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <p className="text-sm font-normal">Countries</p>
            <label className="mt-1 flex cursor-pointer items-center gap-2 text-sm font-normal">
              <input
                type="checkbox"
                checked={
                  COUNTRIES.length > 0 &&
                  countryCodes.length === COUNTRIES.length
                }
                onChange={(e) =>
                  setCountryCodes(
                    e.target.checked ? COUNTRIES.map((c) => c.code) : [],
                  )
                }
                className="h-6 w-6 shrink-0 accent-[var(--brand)]"
              />
              Select all countries
            </label>
            <p className="mt-1 text-xs text-[var(--dim)]">
              {countryCodes.length === 0
                ? "No country selected yet — tick at least one."
                : countryCodes.length === COUNTRIES.length
                  ? `All ${COUNTRIES.length} countries selected.`
                  : `${countryCodes.length} ${countryCodes.length === 1 ? "country" : "countries"} selected.`}
            </p>
            <div className="mt-2 max-h-64 overflow-y-auto rounded-xl ring-1 ring-[var(--border)]">
              {COUNTRIES.map((c) => {
                const on = countryCodes.includes(c.code);
                return (
                  <label
                    key={c.code}
                    className="flex cursor-pointer items-center gap-2 border-b border-[var(--border)] px-3 py-1.5 text-sm last:border-b-0 hover:bg-[var(--surface-2)]"
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      aria-label={`${c.name} (${c.code})`}
                      onChange={(e) =>
                        setCountryCodes((prev) =>
                          e.target.checked
                            ? [...prev, c.code]
                            : prev.filter((code) => code !== c.code),
                        )
                      }
                      className="h-6 w-6 shrink-0 accent-[var(--brand)]"
                    />
                    <span className="inline-flex items-center gap-1.5">
                      <FlagImg countryCode={c.code} /> {c.name}{" "}
                      <span className="text-[var(--dim)]">({c.code})</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
          <div>
            <label htmlFor="wm-label" className="text-sm font-normal">Method name</label>
            <input
              id="wm-label"
              {...FIELDS.adminAddWithdrawMethod.label}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className={inputCls}
              placeholder="e.g. Alipay"
            />
          </div>
          <div>
            <label htmlFor="wm-image" className="text-sm font-normal">Logo image link <span className="font-normal text-[var(--dim)]">(optional)</span></label>
            <input
              id="wm-image"
              {...FIELDS.adminAddWithdrawMethod.imageUrl}
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              className={inputCls}
              placeholder="https://… logo image URL"
              inputMode="url"
            />
            <p className="mt-1 text-xs text-[var(--dim)]">
              Shown next to the method's name on the Withdraw page, like the
              built-in methods' logos.
            </p>
          </div>
        </div>
        <div className="mt-3">
          <p className="text-sm font-normal">Details the user must fill in</p>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            One field per line — all are required when the user withdraws with this method.
          </p>
          <div className="mt-2 space-y-2">
            {fieldLabels.map((f, i) => (
              <div key={i} className="flex gap-2">
                <input
                  aria-label={`Detail field ${i + 1}`}
                  {...FIELDS.adminAddWithdrawMethod.fields.label}
                  value={f}
                  onChange={(e) =>
                    setFieldLabels((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))
                  }
                  className={inputCls}
                  placeholder={i === 0 ? "e.g. Alipay account / email" : "e.g. Account holder name"}
                />
                {fieldLabels.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove detail field ${i + 1}`}
                    onClick={() => setFieldLabels((prev) => prev.filter((_, j) => j !== i))}
                    className="shrink-0 rounded-xl px-3 text-sm font-semibold text-red-600 ring-1 ring-[var(--border)] dark:text-red-400"
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>
          {fieldLabels.length < 5 && (
            <button
              type="button"
              onClick={() => setFieldLabels((prev) => [...prev, ""])}
              className="mt-2 rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
            >
              + Add another field
            </button>
          )}
        </div>
        <button
          type="button"
          disabled={add.isPending}
          onClick={submit}
          className="mt-4 rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {add.isPending
            ? "Adding…"
            : countryCodes.length > 1
              ? `Add method to ${countryCodes.length} countries`
              : "Add method"}
        </button>
      </section>
      </Gate>

      <Gate id="admin.methods.builtin" group="Admin Panel — Withdraw Methods" label="Built-in methods per country">
      <h2 className="mt-8 font-display text-lg font-semibold">Built-in methods — set per country</h2>
      <p className="mt-1 max-w-xl text-sm text-[var(--dim)]">
        Tick which built-in methods each country gets, then Save. The change
        applies at once to <strong className="text-[var(--text)]">every user whose account country matches</strong> —
        no redeploy, nothing else to publish. Every country must keep at
        least one method ticked.
      </p>
      {list.isPending ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
      ) : (
        <div className="mt-3 space-y-3">
          {(list.data?.builtIns ?? []).map((g) => {
            const picked = builtinEdits[g.countryCode] ?? g.methods.map((m) => m.id);
            const serverIds = g.methods.map((m) => m.id);
            const dirty =
              picked.length !== serverIds.length ||
              picked.some((id) => !serverIds.includes(id));
            return (
              <div key={g.countryCode} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-2 font-display text-base font-bold">
                    {g.countryCode === "DEFAULT" ? <span aria-hidden="true">🌍</span> : <FlagImg countryCode={g.countryCode} />} {g.countryName}{" "}
                    <span className="text-sm font-semibold text-[var(--dim)]">({g.countryCode})</span>
                  </p>
                  {g.overridden && (
                    <span className="rounded-full bg-[var(--brand)]/15 px-3 py-1 text-xs font-semibold text-[#f77419] ring-1 ring-[var(--border)] dark:text-[var(--brand)]">
                      Customised by you
                    </span>
                  )}
                </div>
                <ul className="mt-2 divide-y divide-[var(--border)]">
                  {(list.data?.catalogue ?? []).map((m) => {
                    const on = picked.includes(m.id);
                    return (
                      <li key={m.id} className="py-1.5">
                        <label className="flex cursor-pointer flex-wrap items-center gap-3 py-1">
                          <input
                            type="checkbox"
                            checked={on}
                            aria-label={`${m.label} for ${g.countryName}`}
                            onChange={(e) =>
                              setBuiltinEdits((prev) => ({
                                ...prev,
                                [g.countryCode]: e.target.checked
                                  ? [...(prev[g.countryCode] ?? serverIds), m.id]
                                  : (prev[g.countryCode] ?? serverIds).filter((id) => id !== m.id),
                              }))
                            }
                            className="h-6 w-6 shrink-0 accent-[var(--brand)]"
                          />
                          <MethodLogo methodId={m.id} imageUrl={m.imageUrl} label={m.label} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-normal">{m.label}</span>
                            <span className="block text-xs text-[var(--dim)]">
                              Asks for: {m.fields.map((f) => f.label).join(" · ")}
                            </span>
                          </span>
                          <span className={`rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-[var(--border)] ${on ? "bg-[var(--brand)] text-white" : "bg-[var(--surface-2)] text-[var(--dim)]"}`}>
                            {on ? "Shown" : "Hidden"}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!dirty || picked.length === 0 || saveBuiltins.isPending}
                    onClick={() =>
                      saveBuiltins.mutate({ countryCode: g.countryCode, methodIds: picked })
                    }
                    className="rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
                  >
                    {saveBuiltins.isPending ? "Saving…" : `Save ${g.countryName} methods`}
                  </button>
                  {picked.length === 0 && (
                    <span className="text-xs font-normal text-red-600 dark:text-red-400">
                      Tick at least one method before saving.
                    </span>
                  )}
                  {g.overridden && (
                    <button
                      type="button"
                      disabled={resetBuiltins.isPending}
                      onClick={() => resetBuiltins.mutate({ countryCode: g.countryCode })}
                      className="rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] disabled:opacity-60"
                    >
                      Reset to site defaults
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      </Gate>
      <Gate id="admin.methods.added" group="Admin Panel — Withdraw Methods" label="Added methods list">
      <h2 className="mt-8 font-display text-lg font-semibold">Added methods</h2>
      <Gate id="admin.methods.search" group="Admin Panel — Withdraw Methods" label="Search added methods box">
      <input
        type="search"
        aria-label="Search added methods"
        value={methodSearch}
        onChange={(e) => {
          setMethodSearch(e.target.value);
          setMethodPage(0);
        }}
        placeholder="Search method or country…"
        className={`${ADMIN_SEARCH_CLS} mt-3`}
      />
      </Gate>
      {list.isPending ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
      ) : groups.size > 0 ? (
        <div className="mt-3 space-y-3">
          {[...groups.entries()].map(([code, methods]) => (
            <div key={code} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5">
              <p className="flex items-center gap-2 font-display text-base font-bold">
                <FlagImg countryCode={code} /> {methods[0]?.countryName || code}{" "}
                <span className="text-sm font-semibold text-[var(--dim)]">({code})</span>
              </p>
              <ul className="mt-2 divide-y divide-[var(--border)]">
                {methods.map((m) => (
                  <li key={m.id} className="py-2.5">
                    <div className="flex flex-wrap items-center gap-3">
                      <MethodLogo methodId={`custom_${m.id}`} imageUrl={m.imageUrl} label={m.label} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-normal">{m.label}</span>
                        <span className="block text-xs text-[var(--dim)]">
                          Asks for: {m.fields.map((f) => f.label).join(" · ")}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setEditing({
                            id: m.id,
                            label: m.label,
                            imageUrl: m.imageUrl ?? "",
                            fieldLabels: m.fields.map((f) => f.label),
                          })
                        }
                        className="rounded-full px-4 py-1.5 text-xs font-semibold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={remove.isPending}
                        onClick={() => remove.mutate({ id: m.id })}
                        className="rounded-full px-4 py-1.5 text-xs font-semibold text-red-600 ring-1 ring-[var(--border)] transition hover:bg-red-500/10 disabled:opacity-60 dark:text-red-400"
                      >
                        Remove
                      </button>
                    </div>
                    {editing?.id === m.id && (
                      <div className="mt-3 rounded-xl bg-[var(--surface-2)] p-3 ring-1 ring-[var(--border)]">
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <label htmlFor={`wm-edit-label-${m.id}`} className="text-sm font-normal">Method name</label>
                            <input
                              id={`wm-edit-label-${m.id}`}
                              {...FIELDS.adminUpdateWithdrawMethod.label}
                              value={editing.label}
                              onChange={(e) => setEditing({ ...editing, label: e.target.value })}
                              className={inputCls}
                            />
                          </div>
                          <div>
                            <label htmlFor={`wm-edit-image-${m.id}`} className="text-sm font-normal">Logo image link <span className="font-normal text-[var(--dim)]">(blank = no logo)</span></label>
                            <input
                              id={`wm-edit-image-${m.id}`}
                              {...FIELDS.adminUpdateWithdrawMethod.imageUrl}
                              value={editing.imageUrl}
                              onChange={(e) => setEditing({ ...editing, imageUrl: e.target.value })}
                              className={inputCls}
                              placeholder="https://… logo image URL"
                              inputMode="url"
                            />
                          </div>
                        </div>
                        <p className="mt-3 text-sm font-normal">Details the user must fill in</p>
                        <div className="mt-2 space-y-2">
                          {editing.fieldLabels.map((f, i) => (
                            <div key={i} className="flex gap-2">
                              <input
                                aria-label={`Edit detail field ${i + 1}`}
                                {...FIELDS.adminUpdateWithdrawMethod.fields.label}
                                value={f}
                                onChange={(e) =>
                                  setEditing({
                                    ...editing,
                                    fieldLabels: editing.fieldLabels.map((x, j) => (j === i ? e.target.value : x)),
                                  })
                                }
                                className={inputCls}
                              />
                              {editing.fieldLabels.length > 1 && (
                                <button
                                  type="button"
                                  aria-label={`Remove edit detail field ${i + 1}`}
                                  onClick={() =>
                                    setEditing({
                                      ...editing,
                                      fieldLabels: editing.fieldLabels.filter((_, j) => j !== i),
                                    })
                                  }
                                  className="shrink-0 rounded-xl px-3 text-sm font-semibold text-red-600 ring-1 ring-[var(--border)] dark:text-red-400"
                                >
                                  ✕
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                        {editing.fieldLabels.length < 5 && (
                          <button
                            type="button"
                            onClick={() =>
                              setEditing({ ...editing, fieldLabels: [...editing.fieldLabels, ""] })
                            }
                            className="mt-2 rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
                          >
                            + Add another field
                          </button>
                        )}
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={update.isPending}
                            onClick={() => { setError(null); update.mutate(); }}
                            className="rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                          >
                            {update.isPending ? "Saving…" : "Save changes"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditing(null)}
                            className="rounded-full px-5 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-sm text-[var(--dim)]">
          {methodSearch
            ? "No added methods match this search."
            : "No added methods yet. Pick a country above and add the first one."}
        </p>
      )}
      {(list.data?.total ?? 0) > 0 && (
        <AdminPager
          page={methodPage}
          total={list.data?.total ?? 0}
          shown={list.data?.methods.length ?? 0}
          onPage={setMethodPage}
        />
      )}
      </Gate>
    </div>
  );
}

function ContentTab({ token, actor }: { token: string; actor: AdminActorInfo | null }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<ContentForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const [kindFilter, setKindFilter] = useState<"all" | ContentForm["kind"]>("all");
  const [contentPage, setContentPage] = useState(0);
  const [contentSearch, setContentSearch] = useState("");

  const list = useQuery({
    queryKey: ["admin-content", token, contentPage, contentSearch, kindFilter],
    queryFn: () =>
      api.adminListContent({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: contentPage * ADMIN_PAGE_SIZE,
        search: contentSearch,
        kind: kindFilter,
      }),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-content", token] });
    void queryClient.invalidateQueries({ queryKey: ["public-home"] });
  };

  const save = useMutation({
    mutationFn: async (f: ContentForm) => {
      const rewardCents =
        f.rewardDollars.trim() === "" ? null : toCents(f.rewardDollars.trim());
      if (f.rewardDollars.trim() !== "" && rewardCents === null)
        throw new Error("Reward must be a valid dollar amount.");
      // Game milestones: one per line, "Event | dollars". They are
      // the popup's EVENT / CASH table and add up to the total
      // payout on the game card.
      const milestones = f.milestonesText
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
          const at = line.lastIndexOf("|");
          const event = at >= 0 ? line.slice(0, at).trim() : "";
          const cents = at >= 0 ? toCents(line.slice(at + 1).trim()) : null;
          if (!event || cents === null)
            throw new Error(
              `Milestone "${line}" is not in the form: Event | 0.50`,
            );
          return { event, amountCents: cents };
        });
      if (f.feedSecret.trim() && f.feedSecret.trim().length < 8)
        throw new Error("The feed secret must be at least 8 characters.");
      if (f.clearFeedSecret && f.feedSecret.trim())
        throw new Error("Type a new feed secret or tick clear — not both.");
      return api.adminUpsertContent({
        adminToken: token,
        id: f.id,
        kind: f.kind,
        showIn: f.showIn,
        title: f.title.trim(),
        provider: f.provider.trim(),
        description: f.description.trim(),
        rewardCents,
        url: f.url.trim(),
        feedUrl: f.feedUrl.trim() === "" ? null : f.feedUrl.trim(),
        feedAuthKind: f.feedAuthKind,
        feedSecret: f.feedSecret.trim() === "" ? undefined : f.feedSecret.trim(),
        clearFeedSecret: f.clearFeedSecret || undefined,
        feedCategory: f.feedCategory.trim(),
        feedCategoryMode: f.feedCategoryMode,
        imageUrl: f.imageUrl.trim() === "" ? null : f.imageUrl.trim(),
        badge: f.badge.trim() === "" ? null : f.badge.trim(),
        platform: f.platform,
        milestones,
        countries: f.countries.trim() || "ALL",
        featured: f.featured,
        active: f.active,
        sortOrder: Number.parseInt(f.sortOrder, 10) || 0,
      });
    },
    onSuccess: () => {
      setOkMsg("Saved — it is now live for every user.");
      setForm(null);
      refresh();
    },
    onError: (e) => setError(e.message),
  });

  // Emergency ON/OFF (owner order 2026-12-17): one tap hides the
  // wall from every user and stops its credit callbacks.
  const setActive = useMutation({
    mutationFn: async (input: { id: number; active: boolean; title: string }) =>
      api.adminSetContentActive({ adminToken: token, id: input.id, active: input.active }),
    onSuccess: (_data, input) => {
      setOkMsg(
        input.active
          ? `${input.title} is ON — users can see it and credits are live again.`
          : `${input.title} is OFF — hidden from every user and its credits are stopped (held in Postbacks).`,
      );
      refresh();
    },
    onError: (e) => setError(e.message),
  });

  const remove = useMutation({
    mutationFn: async (id: number) => api.adminDeleteContent({ adminToken: token, id }),
    onSuccess: () => {
      setOkMsg("Removed for every user.");
      setConfirmDelete(null);
      refresh();
    },
    onError: (e) => setError(e.message),
  });

  const editForm = (item: ContentItemData): ContentForm => ({
    id: item.id,
    kind: item.kind,
    showIn: item.showIn,
    title: item.title,
    provider: item.provider,
    description: item.description,
    rewardDollars: item.rewardCents != null ? (item.rewardCents / 100).toFixed(2) : "",
    url: item.url,
    feedUrl: item.feedUrl ?? "",
    feedAuthKind: item.feedAuthKind,
    feedSecret: "",
    clearFeedSecret: false,
    feedSecretSet: item.feedSecretSet,
    feedCategory: item.feedCategory,
    feedCategoryMode: item.feedCategoryMode,
    imageUrl: item.imageUrl ?? "",
    badge: item.badge ?? "",
    platform:
      item.platform === "ios" || item.platform === "both"
        ? item.platform
        : "android",
    milestonesText: item.milestones
      .map((m) => `${m.event} | ${(m.amountCents / 100).toFixed(2)}`)
      .join("\n"),
    countries: item.countries,
    featured: item.featured,
    active: item.active,
    sortOrder: String(item.sortOrder),
  });

  const items = list.data?.items ?? [];
  const kindLabel = { offerwall: "Offerwall", survey: "Survey", game: "Game" } as const;
  // Where a wall's card shows (owner order 2026-11-30).
  const showInLabel = {
    offerwalls: "Offerwalls",
    partners: "Survey Partners",
    both: "Offerwalls + Survey Partners",
    games: "Games",
  } as const;

  const fieldCls =
    "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]";

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Gate id="admin.content.title" group="Admin Panel — Content" label="Content title"><h1 className="font-display text-2xl font-bold">Content</h1></Gate>
        {/* Nayi5: creating catalogue items is owner-only on the
            server — helpers do not see the button at all. */}
        {actor?.role === "owner" && (
          <Gate id="admin.content.add-button" group="Admin Panel — Content" label="Add content button">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setOkMsg(null);
              setForm({ ...EMPTY_FORM });
            }}
            className="flex items-center gap-1.5 rounded-full bg-[var(--brand)] px-4 py-2.5 text-sm font-semibold text-white"
          >
            {Icons.plus("h-4 w-4")} Add item
          </button>
          </Gate>
        )}
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Everything saved here goes live for all users immediately — add an offerwall,
        survey or game when a partner approves it.
      </p>
      <Gate id="admin.content.kind-filter" group="Admin Panel — Content" label="Kind filter buttons">
      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Kind filter">
        {(["all", "offerwall", "survey", "game"] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={kindFilter === k}
            onClick={() => {
              setKindFilter(k);
              setContentPage(0);
            }}
            className={`rounded-full px-4 py-2 text-sm font-semibold capitalize ring-1 transition ${
              kindFilter === k ? "bg-[var(--brand)] text-white ring-[var(--brand)]" : "bg-[var(--surface)] ring-[var(--border)]"
            }`}
          >
            {k === "all" ? "All" : `${kindLabel[k]}s`}
          </button>
        ))}
      </div>
      </Gate>
      <Gate id="admin.content.search" group="Admin Panel — Content" label="Search content box">
      <input
        type="search"
        aria-label="Search content"
        value={contentSearch}
        onChange={(e) => {
          setContentSearch(e.target.value);
          setContentPage(0);
        }}
        placeholder="Search title, partner or country…"
        className={`${ADMIN_SEARCH_CLS} mt-4`}
      />
      </Gate>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {okMsg && (
        <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{okMsg}</p>
      )}

      <Gate id="admin.content.form" group="Admin Panel — Content" label="Content form">
      {form && (
        <form
          className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setOkMsg(null);
            if (!form.title.trim()) {
              setError("Title is required.");
              return;
            }
            save.mutate(form);
          }}
        >
          <p className="font-display text-lg font-semibold">{form.id ? "Edit item" : "Add item"}</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="ct-kind" className="text-sm font-normal">Section</label>
              <select
                id="ct-kind"
                value={form.kind}
                onChange={(e) => {
                  const k = e.target.value as ContentForm["kind"];
                  // Switching kind resets the placement to that kind's
                  // default — the owner picks "Show in" again below.
                  setForm({
                    ...form,
                    kind: k,
                    showIn: k === "offerwall" ? "offerwalls" : k === "survey" ? "partners" : "games",
                  });
                }}
                className={fieldCls}
              >
                <option value="offerwall">Offerwall</option>
                <option value="survey">Survey</option>
                <option value="game">Game</option>
              </select>
            </div>
            {(form.kind === "offerwall" || form.kind === "survey") && (
              <div>
                <label htmlFor="ct-showin" className="text-sm font-normal">Show in</label>
                <select
                  id="ct-showin"
                  {...FIELDS.adminUpsertContent.showIn}
                  value={form.showIn}
                  onChange={(e) => setForm({ ...form, showIn: e.target.value as ContentForm["showIn"] })}
                  className={fieldCls}
                >
                  <option value="offerwalls">Offerwalls only</option>
                  <option value="partners">Survey Partners only</option>
                  <option value="both">Both</option>
                </select>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  Where this wall&apos;s card shows to users. A survey wall shows only in Survey Partners unless you pick Both.
                </p>
              </div>
            )}
            <div>
              <label htmlFor="ct-title" className="text-sm font-normal">Title</label>
              <input id="ct-title" {...FIELDS.adminUpsertContent.title} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={fieldCls} placeholder="e.g. MM Wall" />
            </div>
            <div>
              <label htmlFor="ct-provider" className="text-sm font-normal">Provider / partner</label>
              <input id="ct-provider" {...FIELDS.adminUpsertContent.provider} value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} className={fieldCls} placeholder="e.g. MM Wall, Torox, CPX Research" />
            </div>
            <div>
              <label htmlFor="ct-reward" className="text-sm font-normal">Reward shown to users ($) <span className="font-normal text-[var(--dim)]">(optional)</span></label>
              <input id="ct-reward" value={form.rewardDollars} onChange={(e) => setForm({ ...form, rewardDollars: e.target.value })} inputMode="decimal" placeholder="e.g. 2.50" className={fieldCls} />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="ct-desc" className="text-sm font-normal">Description</label>
              <textarea id="ct-desc" {...FIELDS.adminUpsertContent.description} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={2} className={fieldCls} placeholder="What does the user do to earn?" />
            </div>
            {actor?.role === "owner" ? (
            <div className="sm:col-span-2">
              <label htmlFor="ct-url" className="text-sm font-normal">Offer URL <span className="font-normal text-[var(--dim)]">(the partner link, with the user's ID if the partner supports it)</span></label>
              <input id="ct-url" {...FIELDS.adminUpsertContent.url} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://…" className={fieldCls} />
            </div>
            ) : (
              <p className="text-sm text-[var(--dim)] sm:col-span-2">
                Partner links and feed secrets are owner-only — saving here
                keeps the saved link exactly as it is.
              </p>
            )}
            {actor?.role === "owner" && (form.kind === "survey" || form.kind === "game") && (
              <div className="sm:col-span-2">
                <label htmlFor="ct-feed" className="text-sm font-normal">Items feed URL <span className="font-normal text-[var(--dim)]">(optional — the partner's JSON feed of individual {form.kind === "game" ? "games" : "surveys"}; they list automatically in the {form.kind === "game" ? "Games" : "Surveys"} tab, matched to each user)</span></label>
                <input id="ct-feed" {...FIELDS.adminUpsertContent.feedUrl} value={form.feedUrl} onChange={(e) => setForm({ ...form, feedUrl: e.target.value })} placeholder="https://…?user_id={user_id}&ip={ip}&country={country}" className={fieldCls} />
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  Placeholders: {"{user_id}"} = the user's Offer Token, {"{ip}"} = their sign-in IP, {"{country}"} = their country code. Leave empty for partners TapOne already reads directly (TheoremReach, CPX Research, GemiAd games).
                </p>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="ct-feed-auth" className="text-sm font-normal">Feed auth</label>
                    <select
                      id="ct-feed-auth"
                      value={form.feedAuthKind}
                      onChange={(e) => setForm({ ...form, feedAuthKind: e.target.value as ContentForm["feedAuthKind"] })}
                      className={fieldCls}
                    >
                      <option value="none">None — open feed URL</option>
                      <option value="bearer">Bearer token — send the feed secret below</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ct-feed-secret" className="text-sm font-normal">
                      Feed secret{" "}
                      {form.id !== undefined && (
                        <span className="font-normal text-[var(--dim)]">(leave blank to keep the saved one)</span>
                      )}
                    </label>
                    <input id="ct-feed-secret" type="password" autoComplete="off" value={form.feedSecret} onChange={(e) => setForm({ ...form, feedSecret: e.target.value, clearFeedSecret: false })} className={fieldCls} placeholder="Partner API key for this feed (8+ characters)" />
                    {form.id !== undefined && form.feedSecretSet && (
                      <label className="mt-1.5 flex items-center gap-2 text-xs text-[var(--dim)]">
                        <input type="checkbox" checked={form.clearFeedSecret} onChange={(e) => setForm({ ...form, clearFeedSecret: e.target.checked, feedSecret: e.target.checked ? "" : form.feedSecret })} />
                        Clear the saved feed secret
                      </label>
                    )}
                  </div>
                  <div>
                    <label htmlFor="ct-feed-category" className="text-sm font-normal">Category filter (optional)</label>
                    <input id="ct-feed-category" value={form.feedCategory} onChange={(e) => setForm({ ...form, feedCategory: e.target.value })} className={fieldCls} placeholder="e.g. game or survey" />
                  </div>
                  <div>
                    <label htmlFor="ct-feed-category-mode" className="text-sm font-normal">Category mode</label>
                    <select
                      id="ct-feed-category-mode"
                      value={form.feedCategoryMode}
                      onChange={(e) => setForm({ ...form, feedCategoryMode: e.target.value as ContentForm["feedCategoryMode"] })}
                      className={fieldCls}
                    >
                      <option value="include">Include — only this category lists</option>
                      <option value="exclude">Exclude — drop this category</option>
                    </select>
                  </div>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  Feed auth and the category filter are how a future partner&apos;s games or surveys list from Admin alone: paste its API key as the feed secret, and set the category to &quot;game&quot; on a Games row or &quot;survey&quot; on a Surveys row. The secret is server-only and never shown to users.
                </p>
              </div>
            )}
            <div>
              <label htmlFor="ct-img" className="text-sm font-normal">Image URL <span className="font-normal text-[var(--dim)]">(optional)</span></label>
              <input id="ct-img" {...FIELDS.adminUpsertContent.imageUrl} value={form.imageUrl} onChange={(e) => setForm({ ...form, imageUrl: e.target.value })} placeholder="https://…" className={fieldCls} />
            </div>
            <div>
              <label htmlFor="ct-badge" className="text-sm font-normal">Badge <span className="font-normal text-[var(--dim)]">(optional — small label on the Offerwalls card, e.g. +20%)</span></label>
              <input id="ct-badge" {...FIELDS.adminUpsertContent.badge} value={form.badge} onChange={(e) => setForm({ ...form, badge: e.target.value })} placeholder="+20%" className={fieldCls} />
            </div>
            <div>
              <label htmlFor="ct-countries" className="text-sm font-normal">Countries <span className="font-normal text-[var(--dim)]">(ALL, or codes like PK,US,GB)</span></label>
              <input id="ct-countries" {...FIELDS.adminUpsertContent.countries} value={form.countries} onChange={(e) => setForm({ ...form, countries: e.target.value })} className={fieldCls} />
            </div>
            {form.kind === "game" && (
              <>
                <div>
                  <label htmlFor="ct-platform" className="text-sm font-normal">Platform <span className="font-normal text-[var(--dim)]">(the Games tab filters on this; each visitor's own device is preselected)</span></label>
                  <select
                    id="ct-platform"
                    value={form.platform}
                    onChange={(e) => setForm({ ...form, platform: e.target.value as ContentForm["platform"] })}
                    className={fieldCls}
                  >
                    <option value="android">Android</option>
                    <option value="ios">iOS</option>
                    <option value="both">Android &amp; iOS</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="ct-milestones" className="text-sm font-normal">Milestones <span className="font-normal text-[var(--dim)]">(one per line: Event | dollars)</span></label>
                  <textarea
                    id="ct-milestones"
                    value={form.milestonesText}
                    onChange={(e) => setForm({ ...form, milestonesText: e.target.value })}
                    rows={4}
                    placeholder={"Install and open the game | 0.10\nReach level 10 | 0.50\nReach level 20 | 1.50"}
                    className={fieldCls}
                  />
                  <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                    Shown as the EVENT / CASH table in the game's popup — the amounts add up to the
                    total payout on the game card and its PLAY AND EARN button. Leave empty to use
                    the single Reward amount above instead.
                  </p>
                </div>
              </>
            )}
            <div>
              <label htmlFor="ct-sort" className="text-sm font-normal">Sort order</label>
              <input id="ct-sort" value={form.sortOrder} onChange={(e) => setForm({ ...form, sortOrder: e.target.value })} inputMode="numeric" className={fieldCls} />
            </div>
            <div className="flex flex-wrap items-end gap-5 pb-1">
              {actor?.role === "owner" && (
                <label className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                  <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} className="h-6 w-6 accent-[var(--brand)]" />
                  Active (visible to users)
                </label>
              )}
              <label className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                <input type="checkbox" checked={form.featured} onChange={(e) => setForm({ ...form, featured: e.target.checked })} className="h-6 w-6 accent-[var(--brand)]" />
                Featured (games: home page)
              </label>
            </div>
          </div>
          <div className="mt-5 flex gap-2">
            <button type="submit" disabled={save.isPending} className="rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white disabled:opacity-60">
              {save.isPending ? "Saving…" : form.id ? "Save changes" : "Add item"}
            </button>
            <button type="button" onClick={() => setForm(null)} className="rounded-full bg-[var(--surface-2)] px-5 py-2.5 text-sm font-semibold">
              Cancel
            </button>
          </div>
        </form>
      )}
      </Gate>

      {list.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : items.length > 0 ? (
        <Gate id="admin.content.list" group="Admin Panel — Content" label="Content list">
        <ul className="mt-5 space-y-3">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <div className="min-w-0 flex-1">
                <p className="font-display font-semibold">
                  {item.title}{" "}
                  <span className="ml-1 rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-semibold text-[var(--dim)]">
                    {kindLabel[item.kind]}
                  </span>
                  {item.featured && (
                    <span className="ml-1 rounded-full bg-[var(--gold)]/20 px-2 py-0.5 text-xs font-semibold text-[#9a6200] dark:text-[var(--gold)]">Featured</span>
                  )}
                  <span className={`ml-1 rounded-full px-2 py-0.5 text-xs font-semibold ${item.active ? "bg-[#fff3e5] text-[#f77419] dark:text-[var(--brand)]" : "bg-red-500/10 text-red-600 dark:text-red-400"}`}>
                    {item.active ? "ON" : "OFF — hidden, credits stopped"}
                  </span>
                </p>
                <p className="truncate text-sm text-[var(--dim)]">
                  {item.provider || "—"} · {item.rewardCents != null ? fmt(item.rewardCents) : "no set reward"} · {item.countries}
                  {` · shows in ${showInLabel[item.showIn]}`}
                  {item.feedUrl ? " (feed only — no card)" : ""}
                  {item.kind === "game" ? ` · ${item.platform}${item.milestones.length > 0 ? ` · ${item.milestones.length} milestones` : ""}` : ""}
                  {item.badge ? ` · badge ${item.badge}` : ""}
                  {item.feedUrl ? ` · feed: ${item.feedAuthKind === "bearer" ? "bearer" : "open"}${item.feedSecretSet ? " · feed key set" : ""}${item.feedCategory ? ` · category ${item.feedCategoryMode === "exclude" ? "excludes" : "only"} ${item.feedCategory}` : ""}` : ""}
                </p>
              </div>
              {/* Nayi5: the active ON/OFF switch is owner-only on
                  the server — helpers do not see it. */}
              {actor?.role === "owner" && (
                <button
                  type="button"
                  disabled={setActive.isPending}
                  onClick={() => setActive.mutate({ id: item.id, active: !item.active, title: item.title })}
                  className={`rounded-full px-4 py-2 text-sm font-semibold disabled:opacity-60 ${item.active ? "bg-red-500/10 text-red-600 dark:text-red-400" : "bg-[var(--brand)] text-white"}`}
                >
                  {item.active ? "Switch OFF" : "Switch ON"}
                </button>
              )}
              <button type="button" onClick={() => setForm(editForm(item))} className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold">
                {Icons.edit("h-4 w-4")} Edit
              </button>
              {actor?.role === "owner" && (confirmDelete === item.id ? (
                <span className="flex gap-2">
                  <button type="button" disabled={remove.isPending} onClick={() => remove.mutate(item.id)} className="rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
                    Confirm delete
                  </button>
                  <button type="button" onClick={() => setConfirmDelete(null)} className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold">
                    Keep
                  </button>
                </span>
              ) : (
                <button type="button" onClick={() => setConfirmDelete(item.id)} className="flex items-center gap-1.5 rounded-full bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-600 dark:text-red-400">
                  {Icons.trash("h-4 w-4")} Remove
                </button>
              ))}
            </li>
          ))}
        </ul>
        </Gate>
      ) : (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          {contentSearch
            ? "Nothing matches this search."
            : "Nothing here yet. When an offerwall, survey network or game partner approves TapOne, add it with the Add item button — it shows to every user right away."}
        </p>
      )}
      <Gate id="admin.content.pager" group="Admin Panel — Content" label="Content page buttons">
      {(list.data?.total ?? 0) > 0 && (
        <AdminPager
          page={contentPage}
          total={list.data?.total ?? 0}
          shown={items.length}
          onPage={setContentPage}
        />
      )}
      </Gate>
    </div>
  );
}

// ------------------------------------------------------------------ inbox

// Email delivery status (owner order 2026-12-18 #13): failed
// emails saaf dikhein "Email nahi gayi" + Resend button.
function EmailDeliveriesSection({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const deliveries = useQuery({
    queryKey: ["admin-email-deliveries", token],
    queryFn: () => api.adminEmailDeliveries({ adminToken: token }),
    refetchInterval: 30_000,
  });
  const resend = useMutation({
    mutationFn: async (deliveryId: number) => api.adminResendEmail({ adminToken: token, deliveryId }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["admin-email-deliveries", token] }),
  });
  const rows = deliveries.data?.deliveries ?? [];
  const failed = rows.filter((r) => r.status === "failed");
  // Owner order 2026-12-19: email delivery band box mein rahe,
  // click par khule — Public Support / User Help tak lakh
  // messages scroll na karna pare.
  const [open, setOpen] = useState(false);
  return (
    <Gate id="admin.inbox.email-delivery" group="Admin Panel — Inbox" label="Email delivery box">
    <section id="inbox-email-deliveries" className="mt-6 rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]" aria-label="Email delivery status">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 text-left">
        <span className="font-display text-lg font-bold">Email delivery</span>
        {failed.length > 0 && (
          <span className="rounded-full bg-red-600 px-2.5 py-0.5 text-xs font-bold text-white">
            {failed.length} emails did not go
          </span>
        )}
        <span className="ms-auto text-sm font-semibold text-[var(--dim)]">{open ? "Band karo ▲" : "Kholo ▼"}</span>
      </button>
      {open && (<>
      {deliveries.data?.quota && (
        <p className={`mt-2 max-w-2xl rounded-xl px-4 py-3 text-sm ${deliveries.data.quota.warning === "ok" ? "bg-[var(--surface-2)] text-[var(--dim)]" : "bg-amber-500/10 font-medium text-amber-800 dark:text-amber-300"}`} role={deliveries.data.quota.warning === "ok" ? undefined : "alert"}>
          Email quota today: {deliveries.data.quota.sentToday}/{deliveries.data.quota.limit} sent · {deliveries.data.quota.queued} in queue
          {deliveries.data.quota.warning !== "ok" ? " — quota is near/full. Code/withdrawal emails go first; the rest wait in queue until quota opens." : ""}
        </p>
      )}
      {deliveries.isPending ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
      ) : rows.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--dim)]">No important emails sent yet. Help replies, withdrawal, face and code emails will show here with sent / failed status.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {rows.slice(0, 30).map((r) => (
            <li key={r.id} className="rounded-2xl bg-[var(--surface)] px-4 py-3 ring-1 ring-[var(--border)]">
              <div className="flex flex-wrap items-center gap-2">
                {r.status === "sent" ? (
                  <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-bold">✓ Email sent</span>
                ) : r.status === "queued" ? (
                  <span className="rounded-full bg-amber-500 px-2 py-0.5 text-xs font-bold text-white">In queue</span>
                ) : (
                  <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-bold text-white">✗ Email did not go</span>
                )}
                <span className="text-sm font-semibold">{r.subject}</span>
                <span className="text-xs text-[var(--dim)]">{r.kind} · {r.toEmail} · {fmtDateTime(r.updatedAt)} · tries {r.attempts}</span>
                {r.canResend && (
                  <button type="button" disabled={resend.isPending} onClick={() => resend.mutate(r.id)} className="ms-auto rounded-full bg-[var(--brand)] px-4 py-1.5 text-xs font-bold text-white disabled:opacity-60">
                    {resend.isPending ? "Sending…" : "Send again (Resend)"}
                  </button>
                )}
              </div>
              {r.status === "failed" && r.error && <p className="mt-1 text-xs text-red-600">{r.error}</p>}
              {r.status === "failed" && !r.canResend && <p className="mt-1 text-xs text-[var(--dim)]">This is a code email — it cannot be resent from Admin; the user should request a new code.</p>}
            </li>
          ))}
        </ul>
      )}
      {resend.isError && <p role="alert" className="mt-2 text-sm font-medium text-red-600">{resend.error.message}</p>}
      </>)}
    </section>
    </Gate>
  );
}

function InboxTab({ token, actor }: { token: string; actor: AdminActorInfo | null }) {
  const queryClient = useQueryClient();
  const [openUserId, setOpenUserId] = useState<number | null>(null);
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [threadPage, setThreadPage] = useState(0);
  const [threadSearch, setThreadSearch] = useState("");
  const [supportPage, setSupportPage] = useState(0);
  const [supportSearch, setSupportSearch] = useState("");
  const threads = useQuery({
    queryKey: ["admin-threads", token, threadPage, threadSearch],
    queryFn: () =>
      api.adminListThreads({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: threadPage * ADMIN_PAGE_SIZE,
        search: threadSearch,
      }),
  });
  const support = useQuery({
    queryKey: ["admin-support", token, supportPage, supportSearch],
    queryFn: () =>
      api.adminListSupportMessages({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: supportPage * ADMIN_PAGE_SIZE,
        search: supportSearch,
      }),
  });
  const [openSupportId, setOpenSupportId] = useState<number | null>(null);
  const markSupportRead = useMutation({
    mutationFn: async (id: number) => api.adminMarkSupportRead({ adminToken: token, id }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["admin-support", token] }),
  });
  const thread = useQuery({
    queryKey: ["admin-thread", token, openUserId],
    queryFn: () => api.adminGetThread({ adminToken: token, userId: openUserId ?? 0 }),
    enabled: openUserId != null,
  });

  const send = useMutation({
    mutationFn: async () => {
      if (openUserId == null) throw new Error("Open a conversation first.");
      return api.adminReply({ adminToken: token, userId: openUserId, body: reply.trim() });
    },
    onSuccess: () => {
      setReply("");
      void queryClient.invalidateQueries({ queryKey: ["admin-thread", token, openUserId] });
      void queryClient.invalidateQueries({ queryKey: ["admin-threads", token] });
    },
    onError: (e) => setError(e.message),
  });

  const approve = useMutation({
    mutationFn: async (messageId: number) =>
      api.adminApproveHelpMessage({ adminToken: token, messageId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-thread", token, openUserId] });
      void queryClient.invalidateQueries({ queryKey: ["admin-threads", token] });
    },
    onError: (e) => setError(e.message),
  });

  if (openUserId != null) {
    const meta = threads.data?.threads.find((t) => t.userId === openUserId);
    return (
      <div>
        <button type="button" onClick={() => setOpenUserId(null)} className="text-sm font-normal text-[var(--dim)]">
          ← All conversations
        </button>
        <h1 className="mt-2 font-display text-2xl font-bold">
          {meta?.userName ?? "User"} <span className="text-base font-normal text-[var(--dim)]">({meta?.userCode ?? ""})</span>
        </h1>
        <p className="text-sm text-[var(--dim)]">{meta?.userEmail ?? ""}</p>
        <Gate id="admin.inbox.thread" group="Admin Panel — Inbox" label="Conversation messages">
        <section className="mt-5 space-y-3" aria-label="Thread">
          {thread.isPending ? (
            <p className="text-sm text-[var(--dim)]">Loading…</p>
          ) : (
            thread.data?.messages.map((m) => (
              <div key={m.id} className={`flex ${m.sender === "admin" ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-3 sm:max-w-[70%] ${
                    m.sender === "admin" ? "bg-[var(--brand)] text-white" : "bg-[var(--surface)] ring-1 ring-[var(--border)]"
                  }`}
                >
                  {m.subject && <p className="text-sm font-semibold">{m.subject}</p>}
                  <p className="whitespace-pre-wrap text-sm leading-relaxed">{m.body}</p>
                  {m.sender === "user" && m.offerToken && (
                    <p className="mt-1.5 text-xs font-normal text-[var(--dim)]">
                      Offer Token: {m.offerToken}
                      {thread.data?.userOfferToken &&
                        m.offerToken !== thread.data.userOfferToken && (
                          <span className="ml-1 font-semibold text-amber-600 dark:text-amber-400">
                            ⚠ does not match this account's Offer Token ({thread.data.userOfferToken})
                          </span>
                        )}
                    </p>
                  )}
                  {m.imageUrl && (
                    <AdminPrivateImageLink url={m.imageUrl} token={token} className="mt-2 block">
                      <AdminPrivateImage
                        url={m.imageUrl}
                        token={token}
                        alt="Photo attached by the user"
                        className="max-h-48 rounded-xl object-cover ring-1 ring-white/40"
                      />
                    </AdminPrivateImageLink>
                  )}
                  {m.sender === "user" && (
                    <span className="mt-2 flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          m.status === "approved" ? "bg-[#f77419] text-white" : "bg-amber-500 text-white"
                        }`}
                      >
                        {m.status === "approved" ? "Approved" : "Pending"}
                      </span>
                      {m.status === "pending" && (
                        <button
                          type="button"
                          disabled={approve.isPending}
                          onClick={() => approve.mutate(m.id)}
                          className="rounded-full bg-[#f77419] px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                        >
                          {approve.isPending ? "Approving…" : "Approve"}
                        </button>
                      )}
                    </span>
                  )}
                  <p className={`mt-1.5 text-xs ${m.sender === "admin" ? "text-white/60" : "text-[var(--dim)]"}`}>
                    {m.sender === "admin" ? "You (admin)" : meta?.userName ?? "User"} · {fmtDateTime(m.createdAt)}
                  </p>
                </div>
              </div>
            ))
          )}
        </section>
        </Gate>
        <Gate id="admin.inbox.reply-form" group="Admin Panel — Inbox" label="Reply form">
        <form
          className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            if (!reply.trim()) {
              setError("Write a reply first.");
              return;
            }
            send.mutate();
          }}
        >
          <label htmlFor="adm-reply" className="font-display text-base font-semibold">
            Reply — sent straight to the user's email
          </label>
          <textarea
            id="adm-reply"
            {...FIELDS.adminReply.body}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            rows={3}
            className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
          />
          {error && (
            <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
          )}
          <button type="submit" disabled={send.isPending} className="mt-3 flex items-center gap-2 rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white disabled:opacity-60">
            {Icons.send("h-4 w-4")} {send.isPending ? "Sending…" : "Send reply"}
          </button>
        </form>
        </Gate>
      </div>
    );
  }

  return (
    <div>
      <Gate id="admin.inbox.title" group="Admin Panel — Inbox" label="Inbox title"><h1 className="font-display text-2xl font-bold">Inbox</h1></Gate>
      {actor?.role === "owner" && <EmailDeliveriesSection token={token} />}
      <p className="mt-1 text-sm text-[var(--dim)]">Help messages from users. Open one to reply — replies are emailed to the user from info@tapone.store.</p>
      {/* Public Support (owner order 2026-12-13): footer form messages
          from anyone, no account needed. */}
      <Gate id="admin.inbox.public-support" group="Admin Panel — Inbox" label="Public Support list">
      <h2 className="mt-6 font-display text-lg font-bold">
        Public Support
        {(support.data?.unread ?? 0) > 0 && (
          <span className="ml-2 rounded-full bg-[var(--gold)] px-2 py-0.5 align-middle text-xs font-semibold text-[var(--ink)]">
            {support.data?.unread} new
          </span>
        )}
      </h2>
      <input
        type="search"
        aria-label="Search public support messages"
        value={supportSearch}
        onChange={(e) => {
          setSupportSearch(e.target.value);
          setSupportPage(0);
        }}
        placeholder="Search email, message or country…"
        className={`${ADMIN_SEARCH_CLS} mt-3`}
      />
      {support.isPending ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
      ) : support.data && support.data.messages.length > 0 ? (
        <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
          {support.data.messages.map((m) => (
            <li key={m.id} className="py-4">
              <button
                type="button"
                className="flex w-full items-center gap-3 text-left"
                onClick={() => {
                  setOpenSupportId(openSupportId === m.id ? null : m.id);
                  if (!m.readByAdmin) markSupportRead.mutate(m.id);
                }}
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--avatar)] avatar-letter font-bold text-white">
                  {m.email.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2 font-display text-sm font-semibold">
                    {m.countryName || m.countryCode} · {m.email}
                    <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-semibold text-[var(--dim)]">
                      {m.userId != null ? "Signed-in user" : "Guest"}
                    </span>
                    {!m.readByAdmin && (
                      <span className="rounded-full bg-[var(--gold)] px-2 py-0.5 text-xs font-semibold text-[var(--ink)]">new</span>
                    )}
                  </span>
                  <span className="block truncate text-sm text-[var(--dim)]">{m.body}</span>
                </span>
                <span className="shrink-0 text-xs text-[var(--dim)]">{fmtDateTime(m.createdAt)}</span>
              </button>
              {openSupportId === m.id && (
                <div className="mt-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3">
                  <p className="text-sm text-[var(--dim)]">
                    Country: {m.countryName} ({m.countryCode}) · Email: {m.email}
                  </p>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{m.body}</p>
                  <a
                    href={`mailto:${m.email}?subject=${encodeURIComponent("Re: your message to TapOne Support")}`}
                    className="mt-3 inline-flex rounded-full bg-[var(--brand)] px-5 py-2 font-display text-sm font-semibold text-white"
                  >
                    Reply by email
                  </a>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-6 text-center text-sm text-[var(--dim)]">
          {supportSearch
            ? "No public support messages match this search."
            : "No public support messages yet."}
        </p>
      )}
      {(support.data?.total ?? 0) > 0 && (
        <AdminPager
          page={supportPage}
          total={support.data?.total ?? 0}
          shown={support.data?.messages.length ?? 0}
          onPage={setSupportPage}
        />
      )}
      </Gate>
      <Gate id="admin.inbox.user-help" group="Admin Panel — Inbox" label="User Help list">
      <h2 className="mt-8 font-display text-lg font-bold">User Help</h2>
      <input
        type="search"
        aria-label="Search user help threads"
        value={threadSearch}
        onChange={(e) => {
          setThreadSearch(e.target.value);
          setThreadPage(0);
        }}
        placeholder="Search name, email or user code…"
        className={`${ADMIN_SEARCH_CLS} mt-3`}
      />
      {threads.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : threads.data && threads.data.threads.length > 0 ? (
        <ul className="mt-4 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
          {threads.data.threads.map((t) => (
            <li key={t.userId}>
              <button type="button" onClick={() => setOpenUserId(t.userId)} className="flex w-full items-center gap-3 py-4 text-left">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--avatar)] avatar-letter font-bold text-white">
                  {t.userName.charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 font-display text-sm font-semibold">
                    {t.userName}
                    {t.unread > 0 && (
                      <span className="rounded-full bg-[var(--gold)] px-2 py-0.5 text-xs font-semibold text-[var(--ink)]">{t.unread} new</span>
                    )}
                    {t.pending > 0 && (
                      <span className="rounded-full bg-amber-500 px-2 py-0.5 text-xs font-semibold text-white">{t.pending} pending</span>
                    )}
                  </span>
                  <span className="block truncate text-sm text-[var(--dim)]">{t.lastBody}</span>
                </span>
                <span className="shrink-0 text-xs text-[var(--dim)]">{fmtDateTime(t.lastAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          {threadSearch
            ? "No conversations match this search."
            : "No messages yet. User help requests will appear here."}
        </p>
      )}
      {(threads.data?.total ?? 0) > 0 && (
        <AdminPager
          page={threadPage}
          total={threads.data?.total ?? 0}
          shown={threads.data?.threads.length ?? 0}
          onPage={setThreadPage}
        />
      )}
      </Gate>
    </div>
  );
}

// --------------------------------------------------------- live chat
//
// Owner moderation view for the public Live Chat inside Help: every
// message live, reply as Official TapOne (verified tick), block /
// unblock users (permanent or 1 / 7 / 30 days) and appoint / remove
// chat managers. A manager's messages carry a Manager tick and a
// manager can also block / unblock users. Only the owner can appoint
// or remove a manager.

function LiveChatTab({ token, actor }: { token: string; actor: AdminActorInfo | null }) {
  const queryClient = useQueryClient();
  const [reply, setReply] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [blockDays, setBlockDays] = useState<Record<number, string>>({});
  const [busyUser, setBusyUser] = useState<number | null>(null);
  const [deleteBusy, setDeleteBusy] = useState<number | null>(null);

  // Fix1031 #20: wohi backoff jo user chat par hai (base 15s).
  const chatIdleRef = useRef({ lastId: 0, changedAt: Date.now() });
  const chat = useQuery({
    queryKey: ["admin-live-chat", token],
    queryFn: () => api.adminGetLiveChat({ adminToken: token }),
    refetchInterval: (query) =>
      chatPollIntervalMs({
        open: true,
        hidden: typeof document !== "undefined" && document.hidden,
        error: query.state.status === "error",
        idleMs: Date.now() - chatIdleRef.current.changedAt,
        baseMs: 15000,
      }),
    refetchIntervalInBackground: false,
  });
  useEffect(() => {
    const msgs = chat.data?.messages ?? [];
    const lastId = msgs[msgs.length - 1]?.id ?? 0;
    if (lastId !== chatIdleRef.current.lastId)
      chatIdleRef.current = { lastId, changedAt: Date.now() };
  }, [chat.data]);

  // Fix1031b #16: 100 se purane message "Previous" se — cursor
  // sab se purani dikhai dene wali id hai, dohri row nahi aati.
  const [olderMessages, setOlderMessages] = useState<NonNullable<typeof chat.data>["messages"]>([]);
  const [olderHasMore, setOlderHasMore] = useState<boolean | null>(null);
  const loadOlder = useMutation({
    mutationFn: async (beforeId: number) => api.adminGetLiveChat({ adminToken: token, beforeId, limit: 100 }),
    onSuccess: (d) => {
      setOlderHasMore(d.hasMore);
      setOlderMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        return [...d.messages.filter((m) => !seen.has(m.id)), ...prev];
      });
    },
    onError: (e) => setError(e.message),
  });
  const messages = [...olderMessages, ...(chat.data?.messages ?? []).filter((m) => !olderMessages.some((o) => o.id === m.id))];
  const chatHasMore = olderHasMore ?? chat.data?.hasMore ?? false;
  const reports = chat.data?.reports ?? [];
  const blockedByUser = new Map(
    (chat.data?.blocked ?? []).map((b) => [b.userId, b.expiresAt]),
  );

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["admin-live-chat", token] });

  // Admin section badges (owner order 2026-12-02): opening this
  // section marks every chat message up to now as seen, so the Live
  // Chat nav badge clears. A message sent after this moment counts
  // as unread again. Runs once per visit — the tab unmounts when the
  // owner switches sections, so each return marks the new messages
  // read. The call is idempotent (it just records the newest id).
  const markRead = useMutation({
    mutationFn: async () => api.adminMarkLiveChatRead({ adminToken: token }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
  });
  useEffect(() => {
    markRead.mutate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = useMutation({
    mutationFn: async () =>
      api.adminSendChatMessage({ adminToken: token, body: reply.trim() }),
    onSuccess: () => {
      setReply("");
      setError(null);
      refresh();
    },
    onError: (e) => setError(e.message),
  });

  const blockUser = useMutation({
    mutationFn: async (args: { userId: number; days?: number }) =>
      api.adminBlockChatUser({
        adminToken: token,
        userId: args.userId,
        ...(args.days ? { days: args.days } : {}),
      }),
    onSuccess: () => {
      setBusyUser(null);
      setError(null);
      refresh();
    },
    onError: (e) => {
      setBusyUser(null);
      setError(e.message);
    },
  });

  const unblockUser = useMutation({
    mutationFn: async (userId: number) =>
      api.adminUnblockChatUser({ adminToken: token, userId }),
    onSuccess: () => {
      setBusyUser(null);
      setError(null);
      refresh();
    },
    onError: (e) => {
      setBusyUser(null);
      setError(e.message);
    },
  });

  const deleteMsg = useMutation({
    mutationFn: async (messageId: number) =>
      api.adminDeleteChatMessage({ adminToken: token, messageId }),
    onSuccess: () => {
      setDeleteBusy(null);
      setError(null);
      refresh();
    },
    onError: (e) => {
      setDeleteBusy(null);
      setError(e.message);
    },
  });

  const setManager = useMutation({
    mutationFn: async (args: { userId: number; isManager: boolean }) =>
      api.adminSetChatManager({
        adminToken: token,
        userId: args.userId,
        isManager: args.isManager,
      }),
    onSuccess: () => {
      setBusyUser(null);
      setError(null);
      refresh();
    },
    onError: (e) => {
      setBusyUser(null);
      setError(e.message);
    },
  });

  return (
    <div>
      <Gate id="admin.livechat.title" group="Admin Panel — Live Chat" label="Live Chat title"><h1 className="font-display text-2xl font-bold">Live Chat</h1></Gate>
      <Gate id="admin.livechat.intro" group="Admin Panel — Live Chat" label="Live Chat intro note">
      <p className="mt-1 text-sm text-[var(--dim)]">
        The public chat inside Help — every message from every user, live.
        Reply as Official TapOne, block or unblock users, delete any
        message, and appoint chat managers.
      </p>
      </Gate>

      {chat.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : chat.isError ? (
        <p role="alert" className="mt-4 text-sm font-medium text-red-600 dark:text-red-400">
          {chat.error.message}
        </p>
      ) : (
        <>
          {reports.length > 0 && (
            <Gate id="admin.livechat.reported" group="Admin Panel — Live Chat" label="Reported messages box">
            <section
              className="mt-5 rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-red-500/40"
              aria-label="Reported messages"
            >
              <h2 className="font-display text-base font-bold">
                Reported messages ({reports.length})
              </h2>
              <ul className="mt-3 space-y-3">
                {reports.map((r) => {
                  const reportedUserId = r.reportedUserId;
                  const reporterName =
                    (chat.data?.people ?? []).find((person) => person.userId === r.reporterId)?.name ??
                    messages.find((m) => m.userId === r.reporterId)?.name ??
                    `user #${r.reporterId}`;
                  const isBlocked = blockedByUser.has(reportedUserId);
                  return (
                    <li key={r.id} className="rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]">
                      <p className="flex flex-wrap items-center gap-1.5 text-sm">
                        <span className="font-semibold">{r.senderNameSnapshot}</span>
                        <span className="text-xs text-[var(--dim)]">
                          reported by {reporterName} · {fmtDateTime(r.createdAt)}
                        </span>
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{r.bodySnapshot}</p>
                      <span className="mt-2 flex flex-wrap items-center gap-2">
                        {isBlocked ? (
                            <button
                              type="button"
                              disabled={busyUser === reportedUserId}
                              onClick={() => {
                                setBusyUser(reportedUserId);
                                unblockUser.mutate(reportedUserId);
                              }}
                              className="rounded-full bg-[#f77419] px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                            >
                              Unblock
                            </button>
                          ) : (
                            <>
                              <select
                                value={blockDays[reportedUserId] ?? "permanent"}
                                onChange={(e) =>
                                  setBlockDays((prev) => ({
                                    ...prev,
                                    [reportedUserId]: e.target.value,
                                  }))
                                }
                                aria-label="Block length"
                                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs font-semibold outline-none"
                              >
                                <option value="permanent">Permanent</option>
                                <option value="1">1 day</option>
                                <option value="7">7 days</option>
                                <option value="30">30 days</option>
                              </select>
                              <button
                                type="button"
                                disabled={busyUser === reportedUserId}
                                onClick={() => {
                                  setBusyUser(reportedUserId);
                                  const v = blockDays[reportedUserId] ?? "permanent";
                                  blockUser.mutate({
                                    userId: reportedUserId,
                                    ...(v === "permanent" ? {} : { days: Number(v) }),
                                  });
                                }}
                                className="rounded-full bg-red-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                              >
                                Block
                              </button>
                            </>
                          )}
                        <button
                          type="button"
                          disabled={deleteBusy === r.messageId}
                          onClick={() => {
                            setDeleteBusy(r.messageId);
                            deleteMsg.mutate(r.messageId);
                          }}
                          className="rounded-full bg-red-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                        >
                          Delete
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
            </Gate>
          )}
          <Gate id="admin.livechat.messages" group="Admin Panel — Live Chat" label="Chat messages box">
          <section
            className="mt-5 space-y-3 rounded-3xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]"
            aria-label="Live Chat messages"
          >
            {chatHasMore && messages.length > 0 && (
              <Gate id="admin.livechat.load-older" group="Admin Panel — Live Chat" label="Previous messages button">
              <button type="button" disabled={loadOlder.isPending} onClick={() => loadOlder.mutate(messages[0]!.id)} className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold disabled:opacity-60">
                Previous
              </button>
              </Gate>
            )}
            {messages.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--dim)]">
                No chat messages yet.
              </p>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="flex items-start gap-2.5">
                  {m.pictureUrl ? (
                    <SafeImage
                      src={m.pictureUrl}
                      alt={m.name}
                      className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-[var(--border)]"
                    />
                  ) : (
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] avatar-letter font-bold text-[var(--brand)] ring-1 ring-[var(--border)]">
                      {(m.name || "?").slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-sm">
                      <span className="font-semibold">
                        {m.role === "owner" ? "TapOne" : m.name}
                      </span>
                      {m.role === "owner" && (
                        <span className="rounded-full bg-[var(--gold)] px-2 py-0.5 text-xs font-semibold text-[var(--ink)]">
                          ✓ Official TapOne
                        </span>
                      )}
                      {m.role === "manager" && (
                        <span className="rounded-full bg-blue-600 px-2 py-0.5 text-xs font-semibold text-white">
                          ✓ Manager
                        </span>
                      )}
                      <span className="text-xs text-[var(--dim)]">
                        {fmtDateTime(m.createdAt)}
                      </span>
                    </p>
                    <p className="whitespace-pre-wrap text-sm leading-relaxed">{m.body}</p>
                    <button
                      type="button"
                      disabled={deleteBusy === m.id}
                      onClick={() => {
                        setDeleteBusy(m.id);
                        deleteMsg.mutate(m.id);
                      }}
                      className="mt-1 rounded-full bg-red-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-60"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>
          </Gate>

          <Gate id="admin.livechat.reply-form" group="Admin Panel — Live Chat" label="Reply as Official TapOne form">
          <form
            className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              if (!reply.trim()) {
                setError("Write a reply first.");
                return;
              }
              send.mutate();
            }}
          >
            <label htmlFor="adm-chat-reply" className="font-display text-base font-semibold">
              Reply as Official TapOne
            </label>
            <textarea
              id="adm-chat-reply"
              {...FIELDS.adminSendChatMessage.body}
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              rows={3}
              className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
            />
            {error && (
              <p role="alert" className="mt-2 text-sm font-medium text-red-600 dark:text-red-400">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={send.isPending}
              className="mt-3 flex items-center gap-2 rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white disabled:opacity-60"
            >
              {Icons.send("h-4 w-4")} {send.isPending ? "Sending…" : "Send reply"}
            </button>
          </form>
          </Gate>

          <Gate id="admin.livechat.chat-users" group="Admin Panel — Live Chat" label="Chat users list">
          <section className="mt-6" aria-label="Chat users">
            <h2 className="font-display text-lg font-semibold">Chat users</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Everyone who has chatted, plus managers and blocked users.
              Blocked users can still read the chat, just not send.
            </p>
            {(chat.data?.people ?? []).length === 0 ? (
              <p className="mt-4 text-sm text-[var(--dim)]">Nobody has chatted yet.</p>
            ) : (
              <Gate id="admin.notifications.list" group="Admin Panel — Notifications" label="Notifications list">
              <ul className="mt-4 space-y-3">
                {(chat.data?.people ?? []).map((p) => {
                  const blockedUntil = blockedByUser.get(p.userId);
                  const isBlocked = blockedUntil !== undefined;
                  return (
                    <li
                      key={p.userId}
                      className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]"
                    >
                      {p.pictureUrl ? (
                        <SafeImage
                          src={p.pictureUrl}
                          alt={p.name}
                          className="h-11 w-11 shrink-0 rounded-full object-cover ring-1 ring-[var(--border)]"
                        />
                      ) : (
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--avatar)] avatar-letter font-bold text-white">
                          {p.name.charAt(0).toUpperCase()}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2 font-display text-sm font-semibold">
                          {p.name}
                          {p.isManager && (
                            <span className="rounded-full bg-blue-600 px-2 py-0.5 text-xs font-semibold text-white">
                              ✓ Manager
                            </span>
                          )}
                          {isBlocked && (
                            <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">
                              Blocked
                              {blockedUntil
                                ? ` until ${fmtDate(blockedUntil)}`
                                : " permanently"}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-2">
                        {actor?.role === "owner" && (p.isManager ? (
                          <button
                            type="button"
                            disabled={busyUser === p.userId}
                            onClick={() => {
                              setBusyUser(p.userId);
                              setManager.mutate({ userId: p.userId, isManager: false });
                            }}
                            className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold disabled:opacity-60"
                          >
                            Remove manager
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busyUser === p.userId}
                            onClick={() => {
                              setBusyUser(p.userId);
                              setManager.mutate({ userId: p.userId, isManager: true });
                            }}
                            className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold disabled:opacity-60"
                          >
                            Make manager
                          </button>
                        ))}
                        {isBlocked ? (
                          <button
                            type="button"
                            disabled={busyUser === p.userId}
                            onClick={() => {
                              setBusyUser(p.userId);
                              unblockUser.mutate(p.userId);
                            }}
                            className="rounded-full bg-[#f77419] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                          >
                            Unblock
                          </button>
                        ) : (
                          <>
                            <select
                              value={blockDays[p.userId] ?? "permanent"}
                              onChange={(e) =>
                                setBlockDays((prev) => ({
                                  ...prev,
                                  [p.userId]: e.target.value,
                                }))
                              }
                              aria-label="Block length"
                              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-2 text-sm font-semibold outline-none"
                            >
                              <option value="permanent">Permanent</option>
                              <option value="1">1 day</option>
                              <option value="7">7 days</option>
                              <option value="30">30 days</option>
                            </select>
                            <button
                              type="button"
                              disabled={busyUser === p.userId}
                              onClick={() => {
                                setBusyUser(p.userId);
                                const v = blockDays[p.userId] ?? "permanent";
                                blockUser.mutate({
                                  userId: p.userId,
                                  ...(v === "permanent" ? {} : { days: Number(v) }),
                                });
                              }}
                              className="rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                            >
                              Block
                            </button>
                          </>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
              </Gate>
            )}
          </section>
          </Gate>
        </>
      )}
    </div>
  );
}

// --------------------------------------------------------- challenge stats

function ClickAdsAdminTab({ token, actor }: { token: string; actor: AdminActorInfo | null }) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const q = useQuery({
    queryKey: ["admin-click-ads", token, page],
    queryFn: () =>
      api.adminListClickAds({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: page * ADMIN_PAGE_SIZE,
      }),
  });
  const totals = q.data?.totals;
  const [verifyCode, setVerifyCode] = useState<string | null>(null);
  const [adCode, setAdCode] = useState<string | null>(null);
  const [codeMsg, setCodeMsg] = useState<string | null>(null);
  const saveCodes = useMutation({
    mutationFn: () => api.adminUpdateClickAdsCodes({
      adminToken: token,
      verifyCode: verifyCode ?? q.data?.verifyCode ?? "",
      adCode: adCode ?? q.data?.adCode ?? "",
    }),
    onSuccess: () => {
      setCodeMsg("Saved. New code is live now — no redeploy needed.");
      void queryClient.invalidateQueries({ queryKey: ["admin-click-ads", token] });
    },
    onError: (e) => setCodeMsg(e.message),
  });
  const rec = q.data?.reconcile;
  const [netRevenue, setNetRevenue] = useState<string | null>(null);
  const [netClicks, setNetClicks] = useState<string | null>(null);
  const [globalCap, setGlobalCap] = useState<string | null>(null);
  const [recMsg, setRecMsg] = useState<string | null>(null);
  const saveRec = useMutation({
    mutationFn: () => api.adminSaveClickAdsReconcile({
      adminToken: token,
      networkRevenueMillicents: Math.round((parseFloat(netRevenue ?? "") || 0) * 100000),
      networkClicks: Math.max(0, Math.trunc(parseFloat(netClicks ?? "") || 0)),
      globalDailyCap: Math.max(0, Math.trunc(parseFloat(globalCap ?? "") || 0)),
    }),
    onSuccess: () => { setRecMsg("Saved. Accounts updated."); void queryClient.invalidateQueries({ queryKey: ["admin-click-ads", token] }); },
    onError: (e) => setRecMsg(e.message),
  });
  const codeFieldCls = "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2.5 font-mono text-xs outline-none focus:border-[var(--brand)]";
  return (
    <div>
      <Gate id="admin.clickads.title" group="Admin Panel — Click Ads" label="Click Ads title"><h1 className="font-display text-2xl font-bold">Click Ads</h1></Gate>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
        Per user: how many ad clicks each person completed and what
        they earned from Click Ads. Each completed click pays the
        user 50% of the gross value set in Settings → Money
        (default $0.002 gross, $0.001 to the user), the user must
        stay on the ad for 10 seconds, and at most 10 completed
        clicks per user per 24 hours count. Earnings add up in
        thousandths of a cent and whole cents reach the balance
        once they total $0.01.
      </p>
      {actor?.role === "owner" && (
      <Gate id="admin.clickads.codes" group="Admin Panel — Click Ads" label="Ad network codes box">
      <div className="mt-5 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5">
        <h2 id="click-ads-codes" className="font-display text-lg font-bold">Ad network codes</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">Change the ad network here — no GitHub, no redeploy. Paste a Smartlink URL or a script code. Empty = no ads.</p>
        <Gate id="admin.clickads.verify-code" group="Admin Panel — Click Ads" label="Website verify code field">
        <label className="mt-4 block text-sm font-semibold" htmlFor="click-ads-verify-code">Website verify code (HTML)</label>
        <textarea id="click-ads-verify-code" rows={3} className={codeFieldCls} value={verifyCode ?? q.data?.verifyCode ?? ""} onChange={(e) => setVerifyCode(e.target.value)} placeholder='<meta name="..." content="...">' />
        </Gate>
        <Gate id="admin.clickads.ad-code" group="Admin Panel — Click Ads" label="Smartlink / ad code field">
        <label className="mt-4 block text-sm font-semibold" htmlFor="click-ads-ad-code">Click Ads Smartlink URL or ad code (script)</label>
        <textarea id="click-ads-ad-code" rows={3} className={codeFieldCls} value={adCode ?? q.data?.adCode ?? ""} onChange={(e) => setAdCode(e.target.value)} placeholder='https://... or <script src="https://..."></script>' />
        </Gate>
        <button type="button" disabled={saveCodes.isPending} onClick={() => saveCodes.mutate()} className="mt-4 rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">Save codes</button>
        {codeMsg && <p className="mt-2 text-sm text-[var(--dim)]">{codeMsg}</p>}
      </div>
      </Gate>
      )}
      {totals && (
        <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ["Users clicking ads", String(totals.users)],
            ["Clicks completed", String(totals.clicksCompleted)],
            ["Total earned by users", fmtMillicents(totals.earnedMillicents)],
            ["Paid to balances", fmt(totals.paidCents)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <p className="font-display text-xl font-extrabold">{value}</p>
              <p className="mt-0.5 text-xs font-normal text-[var(--dim)]">{label}</p>
            </div>
          ))}
        </div>
      )}
      {totals && rec && (() => {
        const assumedGross = totals.grossMillicents;
        const actualPerClick = rec.networkClicks > 0 ? rec.networkRevenueMillicents / rec.networkClicks : null;
        const overpay = actualPerClick !== null && rec.perClickGrossMillicents > actualPerClick;
        const stale = rec.reconciledAtMs === 0 || Date.now() - rec.reconciledAtMs > 7 * 86400000;
        return (
        <div className="mt-5 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5">
          <Gate id="admin.clickads.accounts" group="Admin Panel — Click Ads" label="Network accounts reconcile box">
          <h2 id="click-ads-accounts" className="font-display text-lg font-bold">Network accounts (reconcile)</h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Assumed gross total {fmtMillicents(assumedGross)} · users ko {fmtMillicents(totals.earnedMillicents)} ·
            per click gross ${(rec.perClickGrossMillicents / 100000).toFixed(4)} (Settings → Money).
            Write the real revenue and clicks from the ad network panel here — if the real per-click is lower than assumed, you are overpaying.
          </p>
          {stale && <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">Warning: network accounts {rec.reconciledAtMs === 0 ? "were never saved" : "are older than 7 days"} — check the panel and update.</p>}
          {overpay && <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">Warning: real network per click is ${(actualPerClick! / 100000).toFixed(4)}, assumed ${(rec.perClickGrossMillicents / 100000).toFixed(4)} — lower the gross or you lose money.</p>}
          {actualPerClick !== null && !overpay && <p className="mt-2 text-sm text-[var(--dim)]">Real network per click ${(actualPerClick / 100000).toFixed(4)} — assumed is fine.</p>}
          {actor?.role === "owner" && (
          <>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <label className="text-sm font-semibold">Network revenue ($)<input className={codeFieldCls} inputMode="decimal" value={netRevenue ?? (rec.networkRevenueMillicents / 100000).toFixed(4)} onChange={(e) => setNetRevenue(e.target.value)} /><span className="mt-1 block text-xs font-normal text-[var(--dim)]">Adsterra panel se asal dollar, example 1000 clicks par $2 bane to 2 likhen</span></label>
            <label className="text-sm font-semibold">Network clicks<input className={codeFieldCls} inputMode="numeric" value={netClicks ?? String(rec.networkClicks)} onChange={(e) => setNetClicks(e.target.value)} /><span className="mt-1 block text-xs font-normal text-[var(--dim)]">Adsterra panel ke clicks, example 1000</span></label>
            <label className="text-sm font-semibold">Global daily cap (0 = off)<input className={codeFieldCls} inputMode="numeric" value={globalCap ?? String(rec.globalDailyCap)} onChange={(e) => setGlobalCap(e.target.value)} /><span className="mt-1 block text-xs font-normal text-[var(--dim)]">Maximum clicks per day for the whole website, 0 = off, example 20000</span></label>
          </div>
          <button type="button" disabled={saveRec.isPending} onClick={() => saveRec.mutate()} className="mt-4 rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50">Save accounts</button>
          {recMsg && <p className="mt-2 text-sm text-[var(--dim)]">{recMsg}</p>}
          </>
          )}
          </Gate>
        </div>);
      })()}
      {q.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : q.data && q.data.rows.length > 0 ? (
        <Gate id="admin.callbacks.list" group="Admin Panel — Partner Callbacks" label="Partner callbacks list">
        <ul className="mt-5 space-y-3">
          {q.data.rows.map((u, i) => (
            <li key={u.userId} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-display font-semibold">
                    <span className="text-[var(--dim)]">#{page * ADMIN_PAGE_SIZE + i + 1}</span> {u.name}
                  </p>
                  <p className="break-all text-sm text-[var(--dim)]">{u.email}</p>
                </div>
                <div className="text-right">
                  <p className="font-display text-lg font-extrabold text-[var(--brand)]">{fmtMillicents(u.earnedMillicents)}</p>
                  <p className="text-xs text-[var(--dim)]">earned · {fmt(u.paidCents)} paid to balance</p>
                </div>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                <div>
                  <dt className="font-normal uppercase tracking-wide text-[var(--dim)]">Clicks completed</dt>
                  <dd className="mt-0.5 font-display text-base font-extrabold">{u.clicksCompleted}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
        </Gate>
      ) : (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          No completed clicks yet — users appear here once they
          complete a click in Click Ads.
        </p>
      )}
      {q.data && q.data.total > 0 && (
        <Gate id="admin.clickads.pager" group="Admin Panel — Click Ads" label="Click Ads page buttons">
        <AdminPager page={page} total={q.data.total} shown={q.data.rows.length} onPage={setPage} />
        </Gate>
      )}
    </div>
  );
}

// ------------------------------------------------------------ countries

const COMMON_COUNTRIES: { code: string; name: string; flag: string }[] = [
  { code: "PK", name: "Pakistan", flag: "🇵🇰" },
  { code: "IN", name: "India", flag: "🇮🇳" },
  { code: "BD", name: "Bangladesh", flag: "🇧🇩" },
  { code: "US", name: "United States", flag: "🇺🇸" },
  { code: "GB", name: "United Kingdom", flag: "🇬🇧" },
  { code: "AE", name: "United Arab Emirates", flag: "🇦🇪" },
  { code: "SA", name: "Saudi Arabia", flag: "🇸🇦" },
  { code: "NG", name: "Nigeria", flag: "🇳🇬" },
  { code: "PH", name: "Philippines", flag: "🇵🇭" },
  { code: "ID", name: "Indonesia", flag: "🇮🇩" },
  { code: "BR", name: "Brazil", flag: "🇧🇷" },
  { code: "TR", name: "Turkey", flag: "🇹🇷" },
  { code: "EG", name: "Egypt", flag: "🇪🇬" },
  { code: "KE", name: "Kenya", flag: "🇰🇪" },
  { code: "ZA", name: "South Africa", flag: "🇿🇦" },
  { code: "CA", name: "Canada", flag: "🇨🇦" },
  { code: "AU", name: "Australia", flag: "🇦🇺" },
  { code: "DE", name: "Germany", flag: "🇩🇪" },
  { code: "FR", name: "France", flag: "🇫🇷" },
  { code: "NP", name: "Nepal", flag: "🇳🇵" },
  { code: "LK", name: "Sri Lanka", flag: "🇱🇰" },
  { code: "MM", name: "Myanmar", flag: "🇲🇲" },
  { code: "VN", name: "Vietnam", flag: "🇻🇳" },
  { code: "MX", name: "Mexico", flag: "🇲🇽" },
];

function CountriesTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [flag, setFlag] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [confirmCode, setConfirmCode] = useState<string | null>(null);

  const [countrySearch, setCountrySearch] = useState("");
  const [bannedPage, setBannedPage] = useState(0);
  const [knownPage, setKnownPage] = useState(0);
  const list = useQuery({
    queryKey: ["admin-banned-countries", token, bannedPage, knownPage, countrySearch],
    queryFn: () =>
      api.adminListBannedCountries({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        bannedOffset: bannedPage * ADMIN_PAGE_SIZE,
        knownOffset: knownPage * ADMIN_PAGE_SIZE,
        search: countrySearch,
      }),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-banned-countries", token] });
    void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
  };

  const ban = useMutation({
    mutationFn: async (input: { countryCode: string; countryName: string; flagEmoji?: string }) =>
      api.adminBanCountry({ adminToken: token, ...input }),
    onSuccess: (_r, input) => {
      setOkMsg(`${input.countryName || input.countryCode} is now banned — no new account can be created from there.`);
      setConfirmCode(null);
      setCode("");
      setName("");
      setFlag("");
      refresh();
    },
    onError: (e) => setError(e.message),
  });

  const unban = useMutation({
    mutationFn: async (countryCode: string) =>
      api.adminUnbanCountry({ adminToken: token, countryCode }),
    onSuccess: (_r, countryCode) => {
      setOkMsg(`${countryCode} is unbanned — signups from there work again right away.`);
      setConfirmCode(null);
      refresh();
    },
    onError: (e) => setError(e.message),
  });

  const banned = list.data?.banned ?? [];
  const known = list.data?.knownCountries ?? [];
  const bannedCodes = new Set(
    (list.data?.bannedCodes ?? banned.map((b) => b.countryCode)).map((c) =>
      c.toUpperCase(),
    ),
  );
  const fieldCls =
    "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]";

  return (
    <div>
      <Gate id="admin.countries.title" group="Admin Panel — Countries" label="Countries title"><h1 className="font-display text-2xl font-bold">Countries — ban / unban</h1></Gate>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
        Banning a country stops <strong className="text-[var(--text)]">new account creation</strong> from
        that country completely — anyone signing up from a banned country&apos;s IP sees a clear
        message and no account is made. Existing accounts are not deleted. Unbanning lets
        signups from that country through again immediately. The list is stored on the
        server, so it applies to every visitor.
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {okMsg && (
        <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{okMsg}</p>
      )}

      <Gate id="admin.countries.search" group="Admin Panel — Countries" label="Search countries box">
      <input
        type="search"
        aria-label="Search countries"
        value={countrySearch}
        onChange={(e) => {
          setCountrySearch(e.target.value);
          setBannedPage(0);
          setKnownPage(0);
        }}
        placeholder="Search country…"
        className={`${ADMIN_SEARCH_CLS} mt-4`}
      />
      </Gate>

      {/* currently banned */}
      <Gate id="admin.countries.banned" group="Admin Panel — Countries" label="Banned right now list">
      <section className="mt-5" aria-label="Banned countries">
        <h2 className="font-display text-lg font-semibold">Banned right now ({list.data?.bannedTotal ?? banned.length})</h2>
        {list.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : banned.length > 0 ? (
          <ul className="mt-3 space-y-2.5">
            {banned.map((b) => (
              <li key={b.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-red-300 dark:ring-red-900">
                <FlagImg flagEmoji={b.flagEmoji} countryCode={b.countryCode} className="h-6 w-8 shrink-0 rounded object-cover" />
                <span className="min-w-0 flex-1">
                  <span className="block font-display font-semibold">{b.countryName} ({b.countryCode})</span>
                  <span className="block text-xs text-[var(--dim)]">Banned since {fmtDate(b.createdAt)} · No new signups from here</span>
                </span>
                {confirmCode === `unban-${b.countryCode}` ? (
                  <span className="flex gap-2">
                    <button type="button" disabled={unban.isPending} onClick={() => { setError(null); unban.mutate(b.countryCode); }} className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
                      Confirm unban
                    </button>
                    <button type="button" onClick={() => setConfirmCode(null)} className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold">Keep banned</button>
                  </span>
                ) : (
                  <button type="button" onClick={() => setConfirmCode(`unban-${b.countryCode}`)} className="rounded-full bg-[var(--brand)]/15 px-4 py-2 text-sm font-semibold text-[#f77419] dark:text-[var(--brand)]">
                    Unban country
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">
            {countrySearch
              ? "No banned country matches this search."
              : "No country is banned. Signups are open worldwide."}
          </p>
        )}
        {(list.data?.bannedTotal ?? 0) > 0 && (
          <AdminPager
            page={bannedPage}
            total={list.data?.bannedTotal ?? 0}
            shown={banned.length}
            onPage={setBannedPage}
          />
        )}
      </section>
      </Gate>

      {/* countries seen from users */}
      {(known.length > 0 || (list.data?.knownTotal ?? 0) > 0) && (
        <Gate id="admin.countries.from-users" group="Admin Panel — Countries" label="Countries your users come from list">
        <section className="mt-6" aria-label="Countries from your users">
          <h2 id="countries-list" className="font-display text-lg font-semibold">Countries your users come from</h2>
          <ul className="mt-3 space-y-2.5">
            {known.map((k) => (
              <li key={k.countryCode} className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
                <FlagImg flagEmoji={k.flagEmoji} countryCode={k.countryCode} className="h-6 w-8 shrink-0 rounded object-cover" />
                <span className="min-w-0 flex-1">
                  <span className="block font-display font-semibold">
                    {k.countryName} ({k.countryCode})
                    {k.banned && <span className="ml-2 rounded-full bg-red-500/10 px-2 py-0.5 text-xs font-semibold text-red-600 dark:text-red-400">BANNED</span>}
                  </span>
                  <span className="block text-xs text-[var(--dim)]">{k.userCount} existing account{k.userCount === 1 ? "" : "s"}</span>
                </span>
                {k.banned ? (
                  <button type="button" disabled={unban.isPending} onClick={() => { setError(null); unban.mutate(k.countryCode); }} className="rounded-full bg-[var(--brand)]/15 px-4 py-2 text-sm font-semibold text-[#f77419] disabled:opacity-60 dark:text-[var(--brand)]">
                    Unban
                  </button>
                ) : confirmCode === `ban-${k.countryCode}` ? (
                  <span className="flex gap-2">
                    <button type="button" disabled={ban.isPending} onClick={() => { setError(null); ban.mutate({ countryCode: k.countryCode, countryName: k.countryName, flagEmoji: k.flagEmoji ?? undefined }); }} className="rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">Confirm ban</button>
                    <button type="button" onClick={() => setConfirmCode(null)} className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold">Cancel</button>
                  </span>
                ) : (
                  <button type="button" onClick={() => setConfirmCode(`ban-${k.countryCode}`)} className="flex items-center gap-1.5 rounded-full bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-600 dark:text-red-400">
                    {Icons.ban("h-4 w-4")} Ban country
                  </button>
                )}
              </li>
            ))}
          </ul>
          {(list.data?.knownTotal ?? 0) > 0 && (
            <AdminPager
              page={knownPage}
              total={list.data?.knownTotal ?? 0}
              shown={known.length}
              onPage={setKnownPage}
            />
          )}
        </section>
        </Gate>
      )}

      {/* quick ban list */}
      <Gate id="admin.countries.ban" group="Admin Panel — Countries" label="Ban a country box">
      <section className="mt-6" aria-label="Ban a country">
        <h2 className="font-display text-lg font-semibold">Ban a country</h2>
        <p className="mt-1 text-sm text-[var(--dim)]">Tap a country to ban it, or enter any country below.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {COMMON_COUNTRIES.filter((c) => !bannedCodes.has(c.code)).map((c) => (
            <button
              key={c.code}
              type="button"
              disabled={ban.isPending}
              onClick={() => { setError(null); setOkMsg(null); ban.mutate({ countryCode: c.code, countryName: c.name, flagEmoji: c.flag }); }}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3.5 py-2 text-sm font-semibold ring-1 ring-[var(--border)] transition hover:ring-red-400 disabled:opacity-60"
            >
              <FlagImg flagEmoji={c.flag} countryCode={c.code} /> {c.name}
            </button>
          ))}
        </div>
        <form
          className="mt-4 grid gap-3 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setOkMsg(null);
            const cc = code.trim().toUpperCase();
            if (cc.length !== 2) {
              setError("Country code must be exactly 2 letters, e.g. PK, IN, US, GB.");
              return;
            }
            if (!name.trim()) {
              setError("Please enter the country name.");
              return;
            }
            ban.mutate({ countryCode: cc, countryName: name.trim(), flagEmoji: flag.trim() || undefined });
          }}
        >
          <div>
            <label htmlFor="ban-code" className="text-sm font-normal">Country code</label>
            <input id="ban-code" {...FIELDS.adminBanCountry.countryCode} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. PK" className={fieldCls} />
          </div>
          <div>
            <label htmlFor="ban-name" className="text-sm font-normal">Country name</label>
            <input id="ban-name" {...FIELDS.adminBanCountry.countryName} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Pakistan" className={fieldCls} />
          </div>
          <div>
            <label htmlFor="ban-flag" className="text-sm font-normal">Flag emoji <span className="font-normal text-[var(--dim)]">(optional)</span></label>
            <input id="ban-flag" {...FIELDS.adminBanCountry.flagEmoji} value={flag} onChange={(e) => setFlag(e.target.value)} placeholder="e.g. PK" className={fieldCls} />
          </div>
          <button type="submit" disabled={ban.isPending} className="flex items-center justify-center gap-1.5 rounded-full bg-red-600 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60 sm:col-span-3 sm:w-fit">
            {Icons.ban("h-4 w-4")} {ban.isPending ? "Banning…" : "Ban this country"}
          </button>
        </form>
      </section>
      </Gate>
    </div>
  );
}

// ---------------------------------------------------------- notifications

function NotificationsTab({ token, onOpenFaceTab }: { token: string; onOpenFaceTab?: () => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  // Audit #18: server-paged (50/page) + search, like the other
  // Admin lists — before, only the newest 100 ever showed and
  // older notifications were unreachable.
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const list = useQuery({
    queryKey: ["admin-notifications", token, page, search],
    queryFn: () =>
      api.adminListNotifications({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: page * ADMIN_PAGE_SIZE,
        search,
      }),
  });
  const mark = useMutation({
    mutationFn: async (notificationId?: number) =>
      api.adminMarkNotificationsRead({ adminToken: token, notificationId }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-notifications", token] });
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
    onError: (e) => setError(e.message),
  });

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Gate id="admin.notifications.title" group="Admin Panel — Notifications" label="Notifications title"><h1 className="font-display text-2xl font-bold">Notifications</h1></Gate>
        {list.data && list.data.unreadCount > 0 && (
          <Gate id="admin.notifications.mark-all" group="Admin Panel — Notifications" label="Mark all as read button">
          <button type="button" disabled={mark.isPending} onClick={() => { setError(null); mark.mutate(undefined); }} className="rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-60">
            Mark all as read ({list.data.unreadCount} new)
          </button>
          </Gate>
        )}
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Every new registration lands here the moment the account is created — with the
        user&apos;s name, email, country, flag and IP address. Face verification scans
        land here too, with a Review button that opens the Face verification tab.
      </p>
      <Gate id="admin.notifications.search" group="Admin Panel — Notifications" label="Search notifications box">
      <input
        aria-label="Search notifications"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(0);
        }}
        placeholder="Search name, email, country or IP…"
        className={`${ADMIN_SEARCH_CLS} mt-4`}
      />
      </Gate>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {list.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : list.data && (list.data.notifications.length > 0 || list.data.total > 0) ? (
        <>
        <ul className="mt-4 space-y-3">
          {list.data.notifications.map((n) => (
            <li key={n.id} className={`rounded-2xl bg-[var(--surface)] p-4 ring-1 sm:p-5 ${n.read ? "ring-[var(--border)]" : "ring-[var(--gold)]"}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--avatar)] avatar-letter text-lg font-bold text-white">
                    {n.userName.charAt(0).toUpperCase() || "?"}
                  </span>
                  <div className="min-w-0">
                    <p className="font-display font-semibold">
                      {n.type.endsWith("_alert") ? <>{n.userName}</> : n.type === "face_verification" ? <>Face verification — {n.userName}</> : <>New registration — {n.userName}</>}{" "}
                      {!n.read && <span className="ml-1 rounded-full bg-[var(--gold)] px-2 py-0.5 text-xs font-semibold text-[var(--ink)]">NEW</span>}
                    </p>
                    <p className="break-all text-sm text-[var(--dim)]">{n.userEmail}</p>
                  </div>
                </div>
                <span className="flex gap-2">
                  {n.type === "face_verification" && onOpenFaceTab && (
                    <button type="button" onClick={() => { setError(null); mark.mutate(n.id); onOpenFaceTab(); }} className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">
                      Review
                    </button>
                  )}
                  {!n.read && (
                    <button type="button" disabled={mark.isPending} onClick={() => { setError(null); mark.mutate(n.id); }} className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold disabled:opacity-60">
                      Mark read
                    </button>
                  )}
                </span>
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-4">
                {([
                  ["User ID", n.userCode || "—"],
                  ["Country", <span className="inline-flex items-center gap-1.5"><FlagImg flagEmoji={n.flagEmoji} countryCode={n.countryCode} />{n.countryName ?? "—"}{n.countryCode ? ` (${n.countryCode})` : ""}</span>],
                  ["IP address", n.ip ?? "—"],
                  [n.type === "face_verification" ? "Submitted" : n.type.endsWith("_alert") ? "Alert" : "Registered", fmtDateTime(n.createdAt)],
                ] as [string, ReactNode][]).map(([k, v]) => (
                  <div key={k}>
                    <dt className="font-normal uppercase tracking-wide text-[var(--dim)]">{k}</dt>
                    <dd className="mt-0.5 break-words font-normal">{v}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
        <Gate id="admin.notifications.pager" group="Admin Panel — Notifications" label="Notifications page buttons">
        {list.data.total > 0 && (
          <AdminPager
            page={page}
            total={list.data.total}
            shown={list.data.notifications.length}
            onPage={setPage}
          />
        )}
        </Gate>
        </>
      ) : (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          {search
            ? "No notifications match this search."
            : "No notifications yet. New registrations and face verifications will appear here."}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------- announcements
//
// Owner broadcasts to ALL users: post an announcement and it appears
// in every user's notification bell at once — no deploy, no GitHub,
// no Muse needed. Edit or delete any post from here. Events are
// parked (owner order): no Event type anywhere in Admin; a legacy
// event-kind row still lists here with an Announcement badge.

// Ready announcement options (owner order 2026-12-16): pick one and
// the title/message fill in ready-made — the owner can edit every
// word and the days before posting. "Custom" starts blank.
const ANNOUNCEMENT_TEMPLATES = [
  {
    id: "withdrawal-late",
    label: "⏳ Withdrawal late",
    title: "Withdrawal update",
    body: "Withdrawals may take a little longer than usual. Your money is safe and we will process every withdrawal as soon as possible. Thank you for your patience.",
    days: "7",
  },
  {
    id: "maintenance",
    label: "🛠️ Maintenance",
    title: "Scheduled maintenance",
    body: "TapOne may be unavailable for a short time while we improve the website. Please try again later. Thank you for your patience.",
    days: "3",
  },
  {
    id: "new-offerwall",
    label: "🎉 New offerwall",
    title: "New offerwall added",
    body: "A new offerwall is now available on TapOne. Open Earn to see new surveys, offers and games and start earning.",
    days: "14",
  },
  { id: "custom", label: "✍️ Custom", title: "", body: "", days: "" },
] as const;

function parseExpiryDays(value: string): number | null | "invalid" {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const days = Number(trimmed);
  if (!Number.isInteger(days) || days < 1 || days > 365) return "invalid";
  return days;
}

function ExpiryDaysPicker({
  value,
  onChange,
  id,
  keepCurrent,
  onKeepCurrent,
  currentLabel,
  helperMode,
}: {
  value: string;
  onChange: (value: string) => void;
  id: string;
  // Edit form only: until the owner touches the days, the exact
  // current expiry is kept — an expired post stays expired and a
  // live expiry does not creep ~1 day later on every text edit.
  keepCurrent?: boolean;
  onKeepCurrent?: () => void;
  currentLabel?: string;
  // Fix 26 (2026-12-19): helper announcement hamesha expiry ke
  // saath (max 30 din) — form pehle hi saaf kehta hai.
  helperMode?: boolean;
}) {
  return (
    <div className="mt-3">
      <label htmlFor={id} className="text-sm font-normal">
        Show for how many days? <span className="text-[var(--dim)]">{helperMode ? "(required for helpers — maximum 30 days)" : "(optional — empty = forever)"}</span>
      </label>
      {currentLabel && (
        <p className="mt-1 text-xs text-[var(--dim)]">Current expiry: {currentLabel}</p>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        {onKeepCurrent && (
          <button
            type="button"
            onClick={onKeepCurrent}
            aria-pressed={!!keepCurrent}
            className={`rounded-full px-3.5 py-1.5 text-sm font-semibold ring-1 ${
              keepCurrent
                ? "bg-[var(--brand)] text-white ring-[var(--brand)]"
                : "bg-[var(--surface-2)] text-[var(--dim)] ring-[var(--border)]"
            }`}
          >
            Keep current expiry
          </button>
        )}
        {((helperMode
          ? [["1", "1 day"], ["3", "3 days"], ["7", "7 days"], ["14", "14 days"], ["30", "30 days"]]
          : [
          ["", "No expiry"],
          ["1", "1 day"],
          ["3", "3 days"],
          ["7", "7 days"],
          ["14", "14 days"],
          ["30", "30 days"],
        ]) as readonly (readonly [string, string])[]).map(([days, label]) => (
          <button
            key={label}
            type="button"
            onClick={() => onChange(days)}
            aria-pressed={!keepCurrent && value === days}
            className={`rounded-full px-3.5 py-1.5 text-sm font-semibold ring-1 ${
              !keepCurrent && value === days
                ? "bg-[var(--brand)] text-white ring-[var(--brand)]"
                : "bg-[var(--surface-2)] text-[var(--dim)] ring-[var(--border)]"
            }`}
          >
            {label}
          </button>
        ))}
        <input
          id={id}
          type="number"
          min={1}
          max={365}
          inputMode="numeric"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Days"
          aria-label="Expiry days"
          className="w-24 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 outline-none focus:border-[var(--brand)]"
        />
      </div>
      <p className="mt-1.5 text-xs text-[var(--dim)]">
        After these days it leaves every user&apos;s notification bell by itself.
      </p>
    </div>
  );
}

function AnnouncementsTab({ token, actor }: { token: string; actor: AdminActorInfo | null }) {
  const queryClient = useQueryClient();
  const [templateId, setTemplateId] = useState<string>("custom");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [days, setDays] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editBody, setEditBody] = useState("");
  const [editDays, setEditDays] = useState("");
  const [editInitialDays, setEditInitialDays] = useState("");
  const [editKeepExpiry, setEditKeepExpiry] = useState(true);
  const [editExpiryLabel, setEditExpiryLabel] = useState("");
  const [editWasExpired, setEditWasExpired] = useState(false);
  // Audit #18: server-paged (50/page) + search — before, only the
  // newest 200 posts ever showed, older ones unreachable.
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);

  const list = useQuery({
    queryKey: ["admin-announcements", token, page, search],
    queryFn: () =>
      api.adminListAnnouncements({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: page * ADMIN_PAGE_SIZE,
        search,
      }),
  });
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-announcements", token] });
    void queryClient.invalidateQueries({ queryKey: ["announcements"] });
  };

  const create = useMutation({
    mutationFn: async () =>
      api.adminCreateAnnouncement({
        adminToken: token,
        kind: "announcement",
        title: title.trim(),
        body: body.trim(),
        expiresInDays: parseExpiryDays(days) as number | null,
      }),
    onSuccess: () => {
      setTemplateId("custom");
      setTitle("");
      setBody("");
      setDays("");
      setSearch("");
      setPage(0);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const update = useMutation({
    mutationFn: async (id: number) =>
      api.adminUpdateAnnouncement({
        adminToken: token,
        id,
        // Events parked: saving always writes "announcement", so a
        // legacy event-kind row becomes an announcement on edit
        // (its title/message/expiry are untouched).
        kind: "announcement",
        title: editTitle.trim(),
        body: editBody.trim(),
        // Untouched days = omit the field, so the server keeps the
        // exact current expiry (expired stays expired; no ~1 day
        // creep from rounding the remaining days up).
        ...(editKeepExpiry
          ? {}
          : { expiresInDays: parseExpiryDays(editDays) as number | null }),
      }),
    onSuccess: () => {
      setEditingId(null);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const remove = useMutation({
    mutationFn: async (id: number) => api.adminDeleteAnnouncement({ adminToken: token, id }),
    onSuccess: () => invalidate(),
    onError: (e) => setError(e.message),
  });

  return (
    <div>
      <Gate id="admin.announcements.title" group="Admin Panel — Announcements" label="Announcements title"><h1 className="font-display text-2xl font-bold">Announcements</h1></Gate>
      <p className="mt-1 text-sm text-[var(--dim)]">
        Post once and every user sees it in their notification bell right away — no deploy
        needed.
      </p>

      <form
        className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (!title.trim() || !body.trim()) {
            setError("Write a title and a message first.");
            return;
          }
          if (actor?.role === "helper" && (!days.trim() || Number(days) > 30)) {
            setError("Helper announcements must expire within 30 days — pick 1 to 30 days.");
            return;
          }
          if (parseExpiryDays(days) === "invalid") {
            setError("Days must be a whole number from 1 to 365, or empty for no expiry.");
            return;
          }
          const expiryText = days.trim()
            ? `Shows for ${days.trim()} day${days.trim() === "1" ? "" : "s"}, then leaves every bell.`
            : "No expiry — shows forever until you delete it.";
          if (
            !window.confirm(
              `Post this announcement to ALL users?\n\n${title.trim()}\n\n${body.trim()}\n\n${expiryText}`,
            )
          ) {
            return;
          }
          create.mutate();
        }}
      >
        <p className="font-display text-base font-semibold">📣 Post to all users</p>
        <Gate id="admin.announcements.ready-options" group="Admin Panel — Announcements" label="Ready options">
        <p className="mt-3 text-sm font-normal">Ready options — pick one, then edit if you want</p>
        <div className="mt-1.5 flex flex-wrap gap-2" role="group" aria-label="Ready options">
          {ANNOUNCEMENT_TEMPLATES.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => {
                const alreadyThis =
                  title === tpl.title &&
                  body === tpl.body &&
                  days === tpl.days;
                const isUntouchedTemplate = ANNOUNCEMENT_TEMPLATES.some(
                  (t) => title === t.title && body === t.body && days === t.days,
                );
                const hasTypedText =
                  !isUntouchedTemplate &&
                  (title.trim() !== "" || body.trim() !== "" || days.trim() !== "");
                if (
                  !alreadyThis &&
                  hasTypedText &&
                  !window.confirm(
                    "Replace what you have written with this ready option? Your typed text will be removed.",
                  )
                ) {
                  return;
                }
                setTemplateId(tpl.id);
                setTitle(tpl.title);
                setBody(tpl.body);
                setDays(tpl.days);
                setError(null);
              }}
              aria-pressed={templateId === tpl.id}
              className={`rounded-full px-4 py-2 text-sm font-semibold ring-1 ${
                templateId === tpl.id
                  ? "bg-[var(--brand)] text-white ring-[var(--brand)]"
                  : "bg-[var(--surface-2)] text-[var(--dim)] ring-[var(--border)]"
              }`}
            >
              {tpl.label}
            </button>
          ))}
        </div>
        </Gate>
        <Gate id="admin.announcements.title-field" group="Admin Panel — Announcements" label="Announcement title field">
        <div className="mt-3">
          <label htmlFor="ann-title" className="text-sm font-normal">
            Title
          </label>
          <input
            id="ann-title"
            {...FIELDS.adminCreateAnnouncement.title}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Double rewards weekend"
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
          />
        </div>
        </Gate>
        <Gate id="admin.announcements.message-field" group="Admin Panel — Announcements" label="Announcement message field">
        <div className="mt-3">
          <label htmlFor="ann-body" className="text-sm font-normal">
            Message
          </label>
          <textarea
            id="ann-body"
            {...FIELDS.adminCreateAnnouncement.body}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={3}
            placeholder="What should every user know?"
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
          />
        </div>
        </Gate>
        <ExpiryDaysPicker id="ann-days" value={days} onChange={setDays} helperMode={actor?.role === "helper"} />
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
        )}
        <button
          type="submit"
          disabled={create.isPending}
          className="mt-4 flex items-center gap-2 rounded-full bg-[var(--brand)] px-6 py-3 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {Icons.send("h-4 w-4")} {create.isPending ? "Posting…" : "Post to all users"}
        </button>
      </form>

      <Gate id="admin.announcements.search" group="Admin Panel — Announcements" label="Search announcements box">
      <input
        aria-label="Search announcements"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(0);
        }}
        placeholder="Search title or message…"
        className={`${ADMIN_SEARCH_CLS} mt-6`}
      />
      </Gate>
      {list.isPending ? (
        <p className="mt-6 text-sm text-[var(--dim)]">Loading…</p>
      ) : list.data && (list.data.announcements.length > 0 || list.data.total > 0) ? (
        <>
        <Gate id="admin.announcements.list" group="Admin Panel — Announcements" label="Announcements list">
        <ul className="mt-6 space-y-3">
          {list.data.announcements.map((a) => (
            <li key={a.id} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)] sm:p-5">
              {editingId === a.id ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setError(null);
                    if (!editTitle.trim() || !editBody.trim()) {
                      setError("Write a title and a message first.");
                      return;
                    }
                    if (!editKeepExpiry && parseExpiryDays(editDays) === "invalid") {
                      setError("Days must be a whole number from 1 to 365, or empty for no expiry.");
                      return;
                    }
                    if (
                      editWasExpired &&
                      !editKeepExpiry &&
                      !window.confirm(
                        editDays.trim()
                          ? `This post has expired. Show it to all users again for ${editDays.trim()} day${editDays.trim() === "1" ? "" : "s"}?`
                          : "This post has expired. Show it to all users again forever (no expiry)?",
                      )
                    ) {
                      return;
                    }
                    update.mutate(a.id);
                  }}
                >
                  <input
                    aria-label="Title"
                    {...FIELDS.adminUpdateAnnouncement.title}
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
                  />
                  <textarea
                    aria-label="Message"
                    {...FIELDS.adminUpdateAnnouncement.body}
                    value={editBody}
                    onChange={(e) => setEditBody(e.target.value)}
                    rows={3}
                    className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 outline-none focus:border-[var(--brand)]"
                  />
                  <ExpiryDaysPicker
                    id={`ann-edit-days-${a.id}`}
                    value={editDays}
                    onChange={(value) => {
                      setEditKeepExpiry(false);
                      setEditDays(value);
                    }}
                    keepCurrent={editKeepExpiry}
                    onKeepCurrent={() => {
                      setEditKeepExpiry(true);
                      setEditDays(editInitialDays);
                    }}
                    currentLabel={editExpiryLabel}
                  />
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="submit"
                      disabled={update.isPending}
                      className="rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      {update.isPending ? "Saving…" : "Save changes"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-full bg-[var(--surface-2)] px-5 py-2 text-sm font-semibold"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-display font-semibold">
                        {/* Events are parked (owner order): even a
                            legacy event-kind row shows only the
                            Announcement badge — the row itself is
                            never deleted. */}
                        <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
                          Announcement
                        </span>
                        {a.title}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">{a.body}</p>
                      <p className="mt-1.5 text-xs text-[var(--dim)]">
                        Posted {fmtDateTime(a.createdAt)}
                        {a.updatedAt !== a.createdAt && ` · edited ${fmtDateTime(a.updatedAt)}`}
                        {a.expiresAt
                          ? new Date(a.expiresAt).getTime() <= Date.now()
                            ? ` · expired ${fmtDateTime(a.expiresAt)}`
                            : ` · expires ${fmtDateTime(a.expiresAt)}`
                          : " · no expiry"}
                      </p>
                    </div>
                    {/* Nayi5: editing/deleting announcements is
                        owner-only on the server — helpers do not
                        see these buttons. */}
                    {actor?.role === "owner" && (
                    <span className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const expiresMs = a.expiresAt ? new Date(a.expiresAt).getTime() : null;
                          const initialDays =
                            expiresMs && expiresMs > Date.now()
                              ? String(
                                  Math.max(
                                    1,
                                    Math.ceil((expiresMs - Date.now()) / (24 * 60 * 60 * 1000)),
                                  ),
                                )
                              : "";
                          setEditingId(a.id);
                          setEditTitle(a.title);
                          setEditBody(a.body);
                          setEditDays(initialDays);
                          setEditInitialDays(initialDays);
                          setEditKeepExpiry(true);
                          setEditWasExpired(!!expiresMs && expiresMs <= Date.now());
                          setEditExpiryLabel(
                            a.expiresAt
                              ? expiresMs && expiresMs <= Date.now()
                                ? `expired ${fmtDateTime(a.expiresAt)} — stays expired unless you pick new days`
                                : `expires ${fmtDateTime(a.expiresAt)}`
                              : "no expiry — shows forever",
                          );
                        }}
                        className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={remove.isPending}
                        onClick={() => {
                          if (window.confirm("Delete this post for all users?")) remove.mutate(a.id);
                        }}
                        className="rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                      >
                        Delete
                      </button>
                    </span>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
        </Gate>
        {list.data.total > 0 && (
          <AdminPager
            page={page}
            total={list.data.total}
            shown={list.data.announcements.length}
            onPage={setPage}
          />
        )}
        </>
      ) : (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          {search
            ? "No announcements match this search."
            : "Nothing posted yet. Your first announcement will show in every user's notification bell the moment you post it."}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------- partner callbacks

type PartnerCallbackRow = ApiResponse<typeof api, "adminListPartnerCallbacks">["partners"][number];

const AUTH_METHOD_LABELS: Record<PartnerCallbackRow["authMethod"], string> = {
  none: "No secret check — callbacks refused until a secret is set",
  secret: "Secret parameter",
  hmac_sha1: "HMAC-SHA1 signature",
  hmac_sha256: "HMAC-SHA256 signature",
  md5: "MD5 hash",
  sha1: "SHA1 hash",
  sha256: "SHA256 hash",
};

const SIG_FORMAT_LABELS: Record<PartnerCallbackRow["sigFormat"], string> = {
  params: "sorted name=value pairs",
  colon: "user:transaction:amount",
  custom: "custom template",
};

/**
 * The exact callback address to paste into a partner's dashboard: the
 * site's own address + /partner-callback/<key> + the parameter names
 * the owner configured, with {placeholders} for the values the partner
 * fills in per conversion.
 */
function partnerCallbackUrl(origin: string, p: {
  key: string;
  userParam: string;
  txnParam: string;
  payoutParam: string;
  authMethod: PartnerCallbackRow["authMethod"];   sigFormat: PartnerCallbackRow["sigFormat"];
  secretParam: string;
  statusParam: string;
}): string {
  let url = `${origin}/partner-callback/${p.key}?${p.userParam}={user_id}&${p.txnParam}={transaction_id}&${p.payoutParam}={payout}`;
  if (p.authMethod === "secret" && p.secretParam)
    url += `&${p.secretParam}={secret}`;
  else if (p.authMethod !== "none" && p.secretParam)
    url += `&${p.secretParam}={signature}`;
  if (p.statusParam) url += `&${p.statusParam}={status}`;
  return url;
}

// -------------------------------------------------------------- postbacks

function PostbacksTab({ token, actor }: { token: string; actor: AdminActorInfo | null }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const pager = useCursorStack(); const page = pager.page; const setPage = (n: number) => pager.go(n, null);
  // Manual credit / reverse (#44): one open panel at a time, always
  // a confirm step before money moves.
  const [openPanel, setOpenPanel] = useState<{
    id: number;
    mode: "credit" | "reverse";
    step: "form" | "confirm";
  } | null>(null);
  const [creditUserRef, setCreditUserRef] = useState("");
  const [creditAmount, setCreditAmount] = useState("");
  const [reason, setReason] = useState("");
  const [reasonCode, setReasonCode] = useState<string>("wrong_credit");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  // Audit fix #19: the confirm step shows the RESOLVED user
  // (name + code + email from the server), never just the typed
  // ref — a typo landing on another real email is visible before
  // money moves. Editing ref/amount clears the resolution.
  const [resolvedCreditUser, setResolvedCreditUser] = useState<{
    userId: number;
    userName: string;
    userCode: string;
    email: string;
  } | null>(null);
  const closePanel = () => {
    setOpenPanel(null);
    setCreditUserRef("");
    setCreditAmount("");
    setReason("");
    setResolvedCreditUser(null);
  };
  const refreshPostbacks = () => {
    void queryClient.invalidateQueries({ queryKey: ["admin-postbacks", token] });
    void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
  };
  const manualCredit = useMutation({
    mutationFn: async (postbackId: number) =>
      api.adminManualCreditPostback({
        adminToken: token,
        postbackId,
        userRef: creditUserRef.trim(),
        amountCents: toCents(creditAmount) ?? 0,
        expectedUserId: resolvedCreditUser?.userId,
        reason: reason.trim(),
      }),
    onSuccess: (r) => {
      setError("");
      setNotice(
        `Credited ${fmt(r.creditedCents)} to ${r.userName} (${r.userCode}). New balance ${fmt(r.balanceCents)}.`,
      );
      closePanel();
      refreshPostbacks();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Manual credit failed."),
  });
  const resolveCreditUser = useMutation({
    mutationFn: async (_postbackId: number) =>
      api.adminGetManualCreditUser({
        adminToken: token,
        userRef: creditUserRef.trim(),
      }),
    onSuccess: (r, postbackId) => {
      setError("");
      setResolvedCreditUser(r);
      setOpenPanel({ id: postbackId, mode: "credit", step: "confirm" });
    },
    onError: (e) =>
      setError(e instanceof Error ? e.message : "That user was not found."),
  });
  const reversePostback = useMutation({
    mutationFn: async (postbackId: number) =>
      api.adminReversePostback({
        adminToken: token,
        postbackId,
        reason: reason.trim(),
        reasonCode: reasonCode as never,
      }),
    onSuccess: (r) => {
      setError("");
      setNotice(
        r.shortfallCents > 0
          ? `Reversed: took back ${fmt(r.deductedCents)} of ${fmt(r.creditedCents)} from ${r.userCode ?? "the user"} — the rest was already withdrawn, balance is now ${fmt(r.balanceCents)}.`
          : `Reversed: took back ${fmt(r.deductedCents)} from ${r.userCode ?? "the user"}. New balance ${fmt(r.balanceCents)}.`,
      );
      closePanel();
      refreshPostbacks();
    },
    onError: (e) => setError(e instanceof Error ? e.message : "Reverse failed."),
  });
  const ledger = useQuery({ queryKey: ["admin-partner-ledger", token], queryFn: () => api.adminPartnerLedger({ adminToken: token }), enabled: actor?.role === "owner" });
  const [receiptAmounts, setReceiptAmounts] = useState<Record<string, string>>({});
  // Fix1031b #17: har save-intent ki ek idempotency key — dohri
  // click/retry wohi key bhejti hai, dohri entry nahi banti.
  const receiptKeysRef = useRef<Record<string, string>>({});
  const addReceipt = useMutation({
    mutationFn: async (partner: string) => {
      receiptKeysRef.current[partner] ??= crypto.randomUUID();
      return api.adminAddPartnerReceipt({ adminToken: token, partner, amountCents: toCents(receiptAmounts[partner] ?? "") ?? 0, note: "", idempotencyKey: receiptKeysRef.current[partner] });
    },
    onSuccess: (_d, partner) => { delete receiptKeysRef.current[partner]; setNotice("Partner receipt saved — remaining accounts updated."); void queryClient.invalidateQueries({ queryKey: ["admin-partner-ledger", token] }); },
    onError: (e) => setError(e instanceof Error ? e.message : "Receipt could not be saved."),
  });
  const [receiptEdits, setReceiptEdits] = useState<Record<number, string>>({});
  const updateReceipt = useMutation({
    mutationFn: async (input: { id: number; partner: string; note: string }) =>
      api.adminUpdatePartnerReceipt({ adminToken: token, id: input.id, partner: input.partner, amountCents: toCents(receiptEdits[input.id] ?? "") ?? 0, note: input.note }),
    onSuccess: () => { setNotice("Partner receipt saved — remaining accounts updated."); void queryClient.invalidateQueries({ queryKey: ["admin-partner-ledger", token] }); },
    onError: (e) => setError(e instanceof Error ? e.message : "Receipt could not be saved."),
  });
  const deleteReceipt = useMutation({
    mutationFn: async (id: number) => api.adminDeletePartnerReceipt({ adminToken: token, id }),
    onSuccess: () => { setNotice("Partner receipt saved — remaining accounts updated."); void queryClient.invalidateQueries({ queryKey: ["admin-partner-ledger", token] }); },
    onError: (e) => setError(e instanceof Error ? e.message : "Receipt could not be saved."),
  });
  const list = useQuery({
    queryKey: ["admin-postbacks", token, page, pager.cursor, search],
    queryFn: () =>
      api.adminListPostbacks({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: 0,
        cursor: pager.cursor,
        search,
      }),
  });

  // Admin section badges (owner order 2026-12-02): opening this
  // section marks every postback up to now as reviewed, so the
  // Postbacks nav badge (unreviewed "unknown_user" postbacks) clears.
  // An "unknown_user" postback arriving after this moment counts
  // again. Runs once per visit — the tab unmounts when the owner
  // switches sections. The call is idempotent (it just records the
  // newest id).
  const markReviewed = useMutation({
    mutationFn: async () => api.adminMarkPostbacksReviewed({ adminToken: token }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
  });
  useEffect(() => {
    if (actor?.role === "owner") markReviewed.mutate(); // #21 view tick cannot clear badge
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div>
      <Gate id="admin.postbacks.title" group="Admin Panel — Postbacks" label="Postbacks title"><h1 className="font-display text-2xl font-bold">Postbacks</h1></Gate>
      <Gate id="admin.postbacks.intro" group="Admin Panel — Postbacks" label="Postbacks intro note">
      <p className="mt-1 text-sm text-[var(--dim)]">
        Every conversion partners send, credited to the user. A postback that
        matched no user can be credited manually; a credited one can be
        reversed if the money went by mistake.
      </p>
      </Gate>
      {notice && (
        <p className="mt-3 rounded-2xl bg-[#fff3e5] px-4 py-3 text-sm font-semibold text-[#9a4a00] ring-1 ring-[#ffd9b3] dark:bg-[var(--surface)] dark:text-[var(--gold)]">
          {notice}
        </p>
      )}
      {error && (
        <p className="mt-3 rounded-2xl bg-[#fff3e5] px-4 py-3 text-sm font-semibold text-[#b3261e] ring-1 ring-[#ffd9b3] dark:bg-[var(--surface)]">
          {error}
        </p>
      )}
      {actor?.role === "owner" && ledger.data && (
        <Gate id="admin.postbacks.ledger" group="Admin Panel — Postbacks" label="Partner accounts ledger box">
        <div id="partner-ledger" className="mt-4 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
          <h2 className="font-display text-lg font-bold">Partner accounts (ledger)</h2>
          <p className="text-sm text-[var(--dim)]">How much earned, how much received, how much remaining. When partner money arrives, write the received amount.</p>
          <ul className="mt-3 space-y-2">
            {ledger.data.partners.map((p) => (
              <li key={p.partner} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-2)] px-3 py-2 text-sm">
                <span className="font-semibold">{p.partner}</span>
                <span>Earned {fmt(p.earnedCents)}{p.earnedIsEstimate ? " (estimate — confirm in the Adsterra panel)" : ""}</span><span>Received {fmt(p.receivedCents)}</span>
                <span className="font-bold">Remaining {fmt(p.remainingCents)}</span>
                {p.heldCount > 0 && <span>Held {p.heldCount} ({fmt(p.heldCents)} — not counted in earned/remaining until credited)</span>}
                <input aria-label={`Received amount ${p.partner}`} value={receiptAmounts[p.partner] ?? ""} onChange={(e) => setReceiptAmounts((s) => ({ ...s, [p.partner]: e.target.value }))} placeholder="Received $" className="w-28 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5" />
                <button type="button" disabled={addReceipt.isPending} onClick={() => addReceipt.mutate(p.partner)} className="rounded-full bg-[var(--brand)] px-4 py-1.5 font-semibold text-white disabled:opacity-60">Save received</button>
                {p.receipts.map((r) => (
                  <span key={r.id} className="flex w-full flex-wrap items-center gap-2 text-xs text-[var(--dim)]">
                    <span>{fmtDateTime(r.createdAt)} · {fmt(r.amountCents)}{r.note ? ` · ${r.note}` : ""}</span>
                    <input aria-label={`Received amount ${p.partner} ${r.id}`} value={receiptEdits[r.id] ?? (r.amountCents / 100).toFixed(2)} onChange={(e) => setReceiptEdits((s) => ({ ...s, [r.id]: e.target.value }))} className="w-24 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1" />
                    <button type="button" disabled={updateReceipt.isPending} onClick={() => updateReceipt.mutate({ id: r.id, partner: p.partner, note: r.note })} className="rounded-full bg-[var(--surface)] px-3 py-1 font-semibold ring-1 ring-[var(--border)] disabled:opacity-60">Save</button>
                    <button type="button" disabled={deleteReceipt.isPending} onClick={() => deleteReceipt.mutate(r.id)} className="rounded-full bg-red-600 px-3 py-1 font-semibold text-white disabled:opacity-60">Delete</button>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </div>
        </Gate>
      )}
      <Gate id="admin.postbacks.search" group="Admin Panel — Postbacks" label="Search postbacks box">
      <input
        aria-label="Search postbacks"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(0);
        }}
        placeholder="Search network, transaction or user…"
        className={`${ADMIN_SEARCH_CLS} mt-4`}
      />
      </Gate>
      {list.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : list.data && (list.data.postbacks.length > 0 || list.data.total > 0) ? (
        <>
        <Gate id="admin.postbacks.list" group="Admin Panel — Postbacks" label="Postbacks list">
        <ul className="mt-4 space-y-2.5">
          {list.data.postbacks.map((p) => {
            const panel = openPanel?.id === p.id ? openPanel : null;
            const creditCents = toCents(creditAmount);
            return (
            <li key={p.id} className="rounded-2xl bg-[var(--surface)] px-4 py-3.5 ring-1 ring-[var(--border)]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">
                    {p.network || "Partner"} · <span className="font-mono font-normal">{p.txnId}</span>
                  </p>
                  <p className="text-xs text-[var(--dim)]">
                    User {p.userCode ?? "unknown"}
                    {p.userName ? ` (${p.userName})` : ""} · {fmtDateTime(p.createdAt)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-display text-sm font-bold">
                    payout ${p.payout.toFixed(2)} → credited {fmt(p.creditedCents)}
                  </p>
                  <p className={`text-xs font-semibold ${p.status === "credited" ? "text-[#f77419] dark:text-[var(--brand)]" : "text-[#9a6200] dark:text-[var(--gold)]"}`}>
                    {p.status === "unknown_user" ? "unknown user — not credited" : p.status === "held" ? "held — amount could not be verified, not credited" : p.status}
                  </p>
                </div>
              </div>
              {actor?.role === "owner" && (p.status === "unknown_user" || p.status === "held" || p.status === "credited") && !panel && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {(p.status === "unknown_user" || p.status === "held") && (
                    <button
                      type="button"
                      onClick={() => {
                        setNotice("");
                        setError("");
                        setCreditAmount((p.suggestedCents / 100).toFixed(2));
                        setOpenPanel({ id: p.id, mode: "credit", step: "form" });
                      }}
                      className="rounded-full bg-[#f77419] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      Credit manually
                    </button>
                  )}
                  {p.status === "credited" && p.creditedCents > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setNotice("");
                        setError("");
                        setOpenPanel({ id: p.id, mode: "reverse", step: "confirm" });
                      }}
                      className="rounded-full px-4 py-2 text-sm font-semibold text-[#b3261e] ring-1 ring-[#f3c2bd] disabled:opacity-60"
                    >
                      Reverse — take money back
                    </button>
                  )}
                </div>
              )}
              {panel?.mode === "credit" && panel.step === "form" && (
                <div className="mt-3 space-y-2.5 rounded-2xl bg-[#fff8f1] p-3.5 ring-1 ring-[#ffe3c7] dark:bg-[var(--bg)]">
                  <p className="text-sm font-semibold">Credit this postback manually</p>
                  <input
                    aria-label="User code, Offer Token or email"
                    value={creditUserRef}
                    onChange={(e) => { setCreditUserRef(e.target.value); setResolvedCreditUser(null); }}
                    placeholder="User code, Offer Token or email"
                    className={ADMIN_SEARCH_CLS}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="text-sm text-[var(--dim)]" htmlFor={`credit-amount-${p.id}`}>
                      Amount $
                    </label>
                    <input
                      id={`credit-amount-${p.id}`}
                      aria-label="Credit amount in dollars"
                      inputMode="decimal"
                      value={creditAmount}
                      onChange={(e) => { setCreditAmount(e.target.value); setResolvedCreditUser(null); }}
                      className="w-28 rounded-full bg-[var(--surface)] px-3 py-2 text-sm ring-1 ring-[var(--border)]"
                    />
                    <span className="text-xs text-[var(--dim)]">
                      suggested {fmt(p.suggestedCents)} (user share of payout){p.subcentMicrocents > 0 ? ` · small amount waiting: ${(p.subcentMicrocents / 100000).toFixed(4)} dollars in sub-cent — credit $0.00 to release it` : ""}
                    </span>
                    {creditAmount.trim() && creditCents === null && (
                      <span className="text-xs font-semibold text-[#b3261e]">
                        Type a plain amount like 7.00 — letters are not allowed.
                      </span>
                    )}
                  </div>
                  <MoneyBackReasonChoices value={reasonCode} onChange={setReasonCode} />
                  <input
                    aria-label="Reason (optional)"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Extra note (optional)"
                    className={ADMIN_SEARCH_CLS}
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!creditUserRef.trim() || !(creditCents !== null && (creditCents > 0 || (creditCents === 0 && p.subcentMicrocents > 0))) || resolveCreditUser.isPending}
                      onClick={() => resolveCreditUser.mutate(p.id)}
                      className="rounded-full bg-[#f77419] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                    >
                      {resolveCreditUser.isPending ? "Checking user…" : "Continue"}
                    </button>
                    <button
                      type="button"
                      onClick={closePanel}
                      className="rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {panel?.mode === "credit" && panel.step === "confirm" && (
                <div className="mt-3 space-y-2.5 rounded-2xl bg-[#fff8f1] p-3.5 ring-1 ring-[#ffe3c7] dark:bg-[var(--bg)]">
                  <p className="text-sm">
                    Credit <strong>{fmt(creditCents ?? 0)}</strong> to{" "}
                    <strong>
                      {resolvedCreditUser
                        ? `${resolvedCreditUser.userName} (${resolvedCreditUser.userCode})`
                        : creditUserRef.trim()}
                    </strong>
                    {resolvedCreditUser ? (
                      <>
                        {" "}— email <strong>{resolvedCreditUser.email}</strong>
                      </>
                    ) : null}{" "}
                    for this {p.network || "partner"} postback? Check the
                    name and email are the right person before crediting.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={manualCredit.isPending || !resolvedCreditUser}
                      onClick={() => manualCredit.mutate(p.id)}
                      className="rounded-full bg-[#f77419] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                    >
                      {manualCredit.isPending ? "Crediting…" : "Yes, credit"}
                    </button>
                    <button
                      type="button"
                      disabled={manualCredit.isPending}
                      onClick={() => setOpenPanel({ id: p.id, mode: "credit", step: "form" })}
                      className="rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      disabled={manualCredit.isPending}
                      onClick={closePanel}
                      className="rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {panel?.mode === "reverse" && (
                <div className="mt-3 space-y-2.5 rounded-2xl bg-[#fff8f1] p-3.5 ring-1 ring-[#ffe3c7] dark:bg-[var(--bg)]">
                  <p className="text-sm">
                    Take back <strong>{fmt(p.creditedCents)}</strong> from{" "}
                    <strong>
                      {p.userName ?? "this user"}
                      {p.userCode ? ` (${p.userCode})` : ""}
                    </strong>
                    ? If the balance is lower, only what is left is taken —
                    the balance never goes below $0.00.
                  </p>
                  <input
                    aria-label="Reason (optional)"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Reason (optional)"
                    className={ADMIN_SEARCH_CLS}
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={reversePostback.isPending}
                      onClick={() => reversePostback.mutate(p.id)}
                      className="rounded-full bg-[#b3261e] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                    >
                      {reversePostback.isPending ? "Reversing…" : "Yes, take it back"}
                    </button>
                    <button
                      type="button"
                      disabled={reversePostback.isPending}
                      onClick={closePanel}
                      className="rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </li>
            );
          })}
        </ul>
        </Gate>
        <Gate id="admin.postbacks.pager" group="Admin Panel — Postbacks" label="Postbacks page buttons">
        <AdminPager
          page={page}
          total={list.data.total}
          shown={list.data.postbacks.length}
          onPage={(n) => pager.go(n, list.data.nextCursor)}
        />
        </Gate>
        </>
      ) : (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          {search
            ? "No postbacks match this search."
            : "No postbacks received yet. They will appear here when a partner sends a conversion."}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------- partner callbacks

type PartnerCallbackForm = {
  id: number | null;
  key: string;
  name: string;
  userParam: string;
  txnParam: string;
  payoutParam: string;
  payoutInCents: boolean;
  sigFormat: PartnerCallbackRow["sigFormat"];
  sigTemplate: string;
  statusParam: string;
  statusCreditValue: string;
  linkHashSalt: string;
  linkHashParam: string;
  linkTemplate: string;
  payoutDivisor: number;
  // Strong auth (audit #7): "none" can no longer be chosen/saved.
  authMethod: Exclude<PartnerCallbackRow["authMethod"], "none">;
  secretParam: string;
  secret: string;
  active: boolean;
};

const EMPTY_PARTNER_FORM: PartnerCallbackForm = {
  id: null,
  key: "",
  name: "",
  userParam: "user_id",
  txnParam: "txn_id",
  payoutParam: "payout",
  payoutInCents: false,
  sigFormat: "params",
  sigTemplate: "",
  statusParam: "",
  statusCreditValue: "1",
  linkHashSalt: "",
  linkHashParam: "hash",
  linkTemplate: "",
  payoutDivisor: 1,
  authMethod: "hmac_sha256",
  secretParam: "signature",
  secret: "",
  active: true,
};

function slugifyPartnerKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

// Admin inventory (owner order 2026-12-02, item 7): two SEPARATE tabs —
// Surveys and Games — each built ONLY from live feed data. A source
// with no enumerable per-country feed shows an honest note instead of
// invented numbers. Both tabs share one adminListInventory fetch, and
// the sections follow Admin → Content on their own: removing an
// offerwall removes its inventory; adding one brings it back once its
// feed is set up as usual.
function inventoryCountryName(code: string): string {
  return COUNTRIES.find((c) => c.code === code)?.name ?? code;
}

function SurveysInventoryTab({ token }: { token: string }) {
  const q = useQuery({
    queryKey: ["admin-inventory", token],
    queryFn: () => api.adminListInventory({ adminToken: token }),
  });
  // One box per survey partner (owner order 2026-12-03): clicking a
  // partner opens ONLY that partner's per-country list; the other
  // partners stay hidden until their own box is clicked. Mirrors the
  // Games inventory tab — same buttons, same per-country list, same
  // country drill-down (only where that partner has individual
  // surveys to show; TheoremReach aggregates have counts + totals
  // only, so its country rows are not clickable).
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [countryCode, setCountryCode] = useState<string | null>(null);
  if (q.isPending)
    return (
      <div>
        <h1 className="font-display text-2xl font-bold">Surveys inventory</h1>
        <p className="mt-4 text-sm text-[var(--dim)]">Loading inventory…</p>
      </div>
    );
  if (q.isError || !q.data)
    return (
      <div>
        <h1 className="font-display text-2xl font-bold">Surveys inventory</h1>
        <p className="mt-4 text-sm font-normal text-red-600">Could not load the inventory.</p>
      </div>
    );
  const data = q.data;
  const sources = data.surveys.sources;
  const active = sources.find((s) => s.key === sourceKey) ?? sources[0];
  const activeCountry =
    active?.byCountry.find((c) => c.countryCode === countryCode) ?? active?.byCountry[0];
  return (
    <div>
      <Gate id="admin.inventory-surveys.title" group="Admin Panel — Surveys Inventory" label="Surveys inventory title">
      <h1 className="font-display text-2xl font-bold">Surveys inventory</h1>
      </Gate>
      <p className="mt-1 max-w-3xl text-sm leading-relaxed text-[var(--dim)]">
        Which surveys are available right now, per country — how many, which ones, and the total
        price for one user — from the live feeds only. Each survey partner has its own view —
        pick one to see its countries. A source with no per-country feed shows an honest note
        instead of invented numbers.
      </p>
      <button
        type="button"
        onClick={() => void q.refetch()}
        disabled={q.isFetching}
        className="mt-4 rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
      >
        Refresh
      </button>
      {sources.length === 0 && (
        <p className="mt-6 text-sm text-[var(--dim)]">No survey partner is set up in Admin → Content yet.</p>
      )}
      {sources.length > 0 && (
        <Gate id="admin.inventory-games.partner-picker" group="Admin Panel — Games Inventory" label="Games partner picker buttons">
        <div className="mt-4 flex flex-wrap gap-2">
          {sources.map((src) => (
            <button
              key={src.key}
              type="button"
              onClick={() => {
                setSourceKey(src.key);
                setCountryCode(null);
              }}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
                active?.key === src.key
                  ? "bg-[var(--brand)] text-white"
                  : "bg-[var(--surface-2)] text-[var(--dim)] ring-1 ring-[var(--border)] hover:text-[var(--text)]"
              }`}
            >
              {src.name}
            </button>
          ))}
        </div>
        </Gate>
      )}
      {active && !active.hasFeed && (
        <Gate id="admin.inventory-surveys.summary" group="Admin Panel — Surveys Inventory" label="Surveys partner summary box">
        <section className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label={active.name}>
          <h2 className="font-display text-lg font-semibold">{active.name}</h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">{active.note}</p>
        </section>
        </Gate>
      )}
      {active && active.hasFeed && (
        <>
          <Gate id="admin.inventory-surveys.per-country" group="Admin Panel — Surveys Inventory" label="Surveys per country box">
          <section className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label={`${active.name} per country`}>
            <h2 className="font-display text-lg font-semibold">{active.name} — per country</h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {active.count} surveys · {fmt(active.totalCents)} total for one user ·{" "}
              {active.countries.length >= data.countriesTotal
                ? "all countries"
                : `${active.countries.length} ${active.countries.length === 1 ? "country" : "countries"}`}
            </p>
            <ul className="mt-3 max-h-96 space-y-2 overflow-y-auto pr-1">
              {active.byCountry.map((c) => (
                <li key={c.countryCode}>
                  {c.items.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setCountryCode(c.countryCode)}
                      className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left ring-1 ring-[var(--border)] ${
                        activeCountry?.countryCode === c.countryCode
                          ? "bg-[var(--brand)]/10 font-semibold"
                          : "bg-[var(--surface-2)]"
                      }`}
                    >
                      <span className="text-sm font-semibold">
                        {inventoryCountryName(c.countryCode)} ({c.countryCode})
                      </span>
                      <span className="text-sm text-[var(--dim)]">
                        {c.count} surveys · {fmt(c.totalCents)} total for one user
                      </span>
                    </button>
                  ) : (
                    <span className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]">
                      <span className="text-sm font-semibold">
                        {inventoryCountryName(c.countryCode)} ({c.countryCode})
                      </span>
                      <span className="text-sm text-[var(--dim)]">
                        {c.count} surveys · {fmt(c.totalCents)} total for one user
                      </span>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
          </Gate>
          {activeCountry && activeCountry.items.length > 0 && (
            <section className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label={`${inventoryCountryName(activeCountry.countryCode)} surveys`}>
              <h2 className="font-display text-lg font-semibold">
                {inventoryCountryName(activeCountry.countryCode)} — {activeCountry.count} surveys, {fmt(activeCountry.totalCents)} total
              </h2>
              <ul className="mt-3 space-y-2">
                {activeCountry.items.map((it) => (
                  <li key={it.key} className="flex items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-3 py-2 ring-1 ring-[var(--border)]">
                    {it.imageUrl ? (
                      <SafeImage src={it.imageUrl} alt="" fallbackText={it.title} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <span className="h-10 w-10 shrink-0 rounded-lg bg-[var(--surface)]" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{it.title}</span>
                      <span className="block text-xs text-[var(--dim)]">{fmt(it.payoutCents)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function GamesInventoryTab({ token }: { token: string }) {
  const q = useQuery({
    queryKey: ["admin-inventory", token],
    queryFn: () => api.adminListInventory({ adminToken: token }),
  });
  const [partnerKey, setPartnerKey] = useState<string | null>(null);
  const [countryCode, setCountryCode] = useState<string | null>(null);
  if (q.isPending)
    return (
      <div>
        <h1 className="font-display text-2xl font-bold">Games inventory</h1>
        <p className="mt-4 text-sm text-[var(--dim)]">Loading inventory…</p>
      </div>
    );
  if (q.isError || !q.data)
    return (
      <div>
        <h1 className="font-display text-2xl font-bold">Games inventory</h1>
        <p className="mt-4 text-sm font-normal text-red-600">Could not load the inventory.</p>
      </div>
    );
  const data = q.data;
  const partners = data.games.partners;
  const active = partners.find((pr) => pr.key === partnerKey) ?? partners[0];
  const activeCountry =
    active?.byCountry.find((c) => c.countryCode === countryCode) ?? active?.byCountry[0];
  return (
    <div>
      <Gate id="admin.inventory-games.title" group="Admin Panel — Games Inventory" label="Games inventory title">
      <h1 className="font-display text-2xl font-bold">Games inventory</h1>
      </Gate>
      <p className="mt-1 max-w-3xl text-sm leading-relaxed text-[var(--dim)]">
        Which games are available right now, per country — how many, which ones, and their prices —
        split by offerwall, each in its own view. A partner with no per-country game feed shows an
        honest note instead of invented numbers.
      </p>
      <button
        type="button"
        onClick={() => void q.refetch()}
        disabled={q.isFetching}
        className="mt-4 rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
      >
        Refresh
      </button>
      {partners.length === 0 && (
        <p className="mt-6 text-sm text-[var(--dim)]">No game partner is set up in Admin → Content yet.</p>
      )}
      {partners.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {partners.map((pr) => (
            <button
              key={pr.key}
              type="button"
              onClick={() => {
                setPartnerKey(pr.key);
                setCountryCode(null);
              }}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
                active?.key === pr.key
                  ? "bg-[var(--brand)] text-white"
                  : "bg-[var(--surface-2)] text-[var(--dim)] ring-1 ring-[var(--border)] hover:text-[var(--text)]"
              }`}
            >
              {pr.name}
            </button>
          ))}
        </div>
      )}
      {active && !active.hasFeed && (
        <Gate id="admin.inventory-games.summary" group="Admin Panel — Games Inventory" label="Games partner summary box">
        <section className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label={active.name}>
          <h2 className="font-display text-lg font-semibold">{active.name}</h2>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">{active.note}</p>
        </section>
        </Gate>
      )}
      {active && active.hasFeed && (
        <>
          <Gate id="admin.inventory-games.per-country" group="Admin Panel — Games Inventory" label="Games per country box">
          <section className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label={`${active.name} per country`}>
            <h2 className="font-display text-lg font-semibold">{active.name} — per country</h2>
            <ul className="mt-3 max-h-96 space-y-2 overflow-y-auto pr-1">
              {active.byCountry.map((c) => (
                <li key={c.countryCode}>
                  <button
                    type="button"
                    onClick={() => setCountryCode(c.countryCode)}
                    className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-left ring-1 ring-[var(--border)] ${
                      activeCountry?.countryCode === c.countryCode
                        ? "bg-[var(--brand)]/10 font-semibold"
                        : "bg-[var(--surface-2)]"
                    }`}
                  >
                    <span className="text-sm font-semibold">
                      {inventoryCountryName(c.countryCode)} ({c.countryCode})
                    </span>
                    <span className="text-sm text-[var(--dim)]">
                      {c.count} games · {fmt(c.totalCents)} total
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          </Gate>
          {activeCountry && (
            <section className="mt-6 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label={`${inventoryCountryName(activeCountry.countryCode)} games`}>
              <h2 className="font-display text-lg font-semibold">
                {inventoryCountryName(activeCountry.countryCode)} — {activeCountry.count} games, {fmt(activeCountry.totalCents)} total
              </h2>
              <ul className="mt-3 space-y-2">
                {activeCountry.items.map((it) => (
                  <li key={it.key} className="flex items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-3 py-2 ring-1 ring-[var(--border)]">
                    {it.imageUrl ? (
                      <SafeImage src={it.imageUrl} alt="" fallbackText={it.title} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <span className="h-10 w-10 shrink-0 rounded-lg bg-[var(--surface)]" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{it.title}</span>
                      <span className="block text-xs text-[var(--dim)]">{fmt(it.payoutCents)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function PartnerCallbacksTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<PartnerCallbackForm | null>(null);
  const [keyTouched, setKeyTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fieldCls =
    "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]";

  const [partnerPage, setPartnerPage] = useState(0);
  const [partnerSearch, setPartnerSearch] = useState("");
  const list = useQuery({
    queryKey: ["admin-partner-callbacks", token, partnerPage, partnerSearch],
    queryFn: () =>
      api.adminListPartnerCallbacks({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: partnerPage * ADMIN_PAGE_SIZE,
        search: partnerSearch,
      }),
  });

  const invalidate = () =>
    void queryClient.invalidateQueries({ queryKey: ["admin-partner-callbacks", token] });

  const save = useMutation({
    mutationFn: async (f: PartnerCallbackForm) => {
      if (!f.name.trim()) throw new Error("Give the partner a name.");
      if (!f.key.trim())
        throw new Error("Give the partner a callback key — it is the end of its callback address.");
      if (!f.userParam.trim() || !f.txnParam.trim() || !f.payoutParam.trim())
        throw new Error("Fill in all three parameter names: user ID, transaction ID and payout.");
      if (!Number.isFinite(f.payoutDivisor) || f.payoutDivisor < 1)
        throw new Error("Units per $1 must be 1 or more.");
      if (!f.secretParam.trim())
        throw new Error("Name the parameter that carries the secret / signature.");
      if (f.id === null && !f.secret.trim())
        throw new Error("Type the partner's secret.");
      if (f.secret.trim() && f.secret.trim().length < 8)
        throw new Error("The partner's secret must be at least 8 characters.");
      if (f.sigFormat === "custom" && !f.sigTemplate.trim())
        throw new Error("Type the signature template — e.g. {tx}:{user}:{amount}:{status}.");
      return api.adminUpsertPartnerCallback({
        adminToken: token,
        id: f.id ?? undefined,
        key: f.key.trim(),
        name: f.name.trim(),
        userParam: f.userParam.trim(),
        txnParam: f.txnParam.trim(),
        payoutParam: f.payoutParam.trim(),
        payoutInCents: f.payoutInCents,
        sigFormat: f.sigFormat,
        sigTemplate: f.sigTemplate.trim(),
        statusParam: f.statusParam.trim(),
        statusCreditValue: f.statusCreditValue.trim() || "1",
        linkHashSalt: f.linkHashSalt.trim() === "" ? undefined : f.linkHashSalt.trim(),
        linkHashParam: f.linkHashParam.trim() || "hash",
        linkTemplate: f.linkTemplate.trim(),
        payoutDivisor: f.payoutDivisor,
        authMethod: f.authMethod,
        secretParam: f.secretParam.trim(),
        secret: f.secret.trim() === "" ? undefined : f.secret.trim(),
        active: f.active,
      });
    },
    onSuccess: (_data, f) => {
      setNotice(
        f.id
          ? `"${f.name.trim()}" updated — its callbacks now follow the new settings.`
          : `"${f.name.trim()}" added — paste its callback address (below, and in Overview) into the partner's dashboard and rewards will start crediting.`,
      );
      setForm(null);
      setKeyTouched(false);
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const setActive = useMutation({
    mutationFn: async (input: { id: number; active: boolean }) =>
      api.adminSetPartnerCallbackActive({ adminToken: token, id: input.id, active: input.active }),
    onSuccess: (_data, input) => {
      setNotice(
        input.active
          ? "Partner switched on — its callbacks credit again."
          : "Partner switched off — its callbacks are refused until you switch it back on.",
      );
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const testPartner = useMutation({
    mutationFn: async (id: number) => api.adminTestPartnerCallback({ adminToken: token, id }),
    onSuccess: (r) => { setError(null); setNotice(`${r.message} ${r.callbackPath} params: ${JSON.stringify(r.sampleParams)}`); },
    onError: (e) => setError(e.message),
  });
  const remove = useMutation({
    mutationFn: async (input: { id: number }) =>
      api.adminRemovePartnerCallback({ adminToken: token, id: input.id }),
    onSuccess: () => {
      setNotice("Partner removed — its callback address no longer works. Past credits stay in the postback log.");
      setError(null);
      invalidate();
    },
    onError: (e) => setError(e.message),
  });

  const startEdit = (p: PartnerCallbackRow) => {
    setError(null);
    setNotice(null);
    setKeyTouched(true);
    setForm({
      id: p.id,
      key: p.key,
      name: p.name,
      userParam: p.userParam,
      txnParam: p.txnParam,
      payoutParam: p.payoutParam,
      payoutInCents: p.payoutInCents,
      sigFormat: p.sigFormat,
      sigTemplate: p.sigTemplate ?? "",
      statusParam: p.statusParam,
      statusCreditValue: p.statusCreditValue,
      linkHashSalt: "",
      linkHashParam: p.linkHashParam,
      linkTemplate: p.linkTemplate ?? "",
      payoutDivisor: p.payoutDivisor,
      // A legacy no-secret partner opens as HMAC-SHA256 so saving it
      // sets up a real check (its callbacks are refused until then).
      authMethod: p.authMethod === "none" ? "hmac_sha256" : p.authMethod,
      secretParam: p.secretParam || "signature",
      secret: "",
      active: p.active,
    });
  };

  const origin = getSiteOrigin();

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Gate id="admin.callbacks.title" group="Admin Panel — Partner Callbacks" label="Partner Callbacks title"><h1 className="font-display text-2xl font-bold">Partner Callbacks</h1></Gate>
        <Gate id="admin.callbacks.add-button" group="Admin Panel — Partner Callbacks" label="Add partner button">
        <button
          type="button"
          onClick={() => {
            setError(null);
            setNotice(null);
            setKeyTouched(false);
            setForm({ ...EMPTY_PARTNER_FORM });
          }}
          className="flex items-center gap-1.5 rounded-full bg-[var(--brand)] px-4 py-2.5 text-sm font-semibold text-white"
        >
          {Icons.plus("h-4 w-4")} Add partner
        </button>
        </Gate>
      </div>
      {/* Owner 2026-12-19: lambi English hata di — kaam ki baat choti si. */}
      <Gate id="admin.callbacks.intro" group="Admin Panel — Partner Callbacks" label="Partner Callbacks intro note">
      <p className="mt-1 max-w-3xl text-sm leading-relaxed text-[var(--dim)]">
        Naya partner yahan se jodein — code/redeploy nahi chahiye. Callback
        address partner ke dashboard mein lagayein, rewards khud credit
        honge. User ID = user ka <strong className="text-[var(--text)]">Offer Token</strong>.
      </p>
      </Gate>

      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{notice}</p>
      )}

      <Gate id="admin.callbacks.form" group="Admin Panel — Partner Callbacks" label="Partner form">
      {form && (
        <form
          className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setNotice(null);
            save.mutate(form);
          }}
        >
          <p className="font-display text-lg font-semibold">{form.id ? "Edit partner" : "Add partner"}</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="pc-name" className="text-sm font-normal">Partner name</label>
              <input
                id="pc-name"
                {...FIELDS.adminUpsertPartnerCallback.name}
                value={form.name}
                onChange={(e) => {
                  const name = e.target.value;
                  setForm({
                    ...form,
                    name,
                    key: keyTouched ? form.key : slugifyPartnerKey(name),
                  });
                }}
                className={fieldCls}
                placeholder="e.g. CPX Research"
              />
            </div>
            <div>
              <label htmlFor="pc-key" className="text-sm font-normal">Callback key <span className="font-normal text-[var(--dim)]">(end of the callback address)</span></label>
              <input
                id="pc-key"
                {...FIELDS.adminUpsertPartnerCallback.key}
                value={form.key}
                onChange={(e) => {
                  setKeyTouched(true);
                  setForm({ ...form, key: e.target.value.toLowerCase() });
                }}
                className={fieldCls}
                placeholder="e.g. cpx-research"
              />
            </div>
            <div>
              <label htmlFor="pc-user-param" className="text-sm font-normal">User ID parameter name</label>
              <input id="pc-user-param" {...FIELDS.adminUpsertPartnerCallback.userParam} value={form.userParam} onChange={(e) => setForm({ ...form, userParam: e.target.value })} className={fieldCls} placeholder="e.g. user_id" />
              <p className="mt-1 text-xs text-[var(--dim)]">The parameter that carries the user&apos;s Offer Token.</p>
            </div>
            <div>
              <label htmlFor="pc-txn-param" className="text-sm font-normal">Transaction ID parameter name</label>
              <input id="pc-txn-param" {...FIELDS.adminUpsertPartnerCallback.txnParam} value={form.txnParam} onChange={(e) => setForm({ ...form, txnParam: e.target.value })} className={fieldCls} placeholder="e.g. txn_id" />
              <p className="mt-1 text-xs text-[var(--dim)]">The partner&apos;s unique ID per conversion — this is what stops double credit.</p>
            </div>
            <div>
              <label htmlFor="pc-payout-param" className="text-sm font-normal">Payout parameter name</label>
              <input id="pc-payout-param" {...FIELDS.adminUpsertPartnerCallback.payoutParam} value={form.payoutParam} onChange={(e) => setForm({ ...form, payoutParam: e.target.value })} className={fieldCls} placeholder="e.g. payout" />
            </div>
            <div>
              <label htmlFor="pc-payout-unit" className="text-sm font-normal">Payout arrives as</label>
              <select
                id="pc-payout-unit"
                value={form.payoutInCents ? "cents" : "dollars"}
                onChange={(e) => setForm({ ...form, payoutInCents: e.target.value === "cents" })}
                className={fieldCls}
              >
                <option value="dollars">Dollars (e.g. 1.50)</option>
                <option value="cents">Cents (e.g. 150 = $1.50)</option>
              </select>
            </div>
            <div>
              <label htmlFor="pc-payout-divisor" className="text-sm font-normal">Units per $1 <span className="font-normal text-[var(--dim)]">(1 = payout is already dollars)</span></label>
              <input
                id="pc-payout-divisor"
                {...FIELDS.adminUpsertPartnerCallback.payoutDivisor}
                type="number"
                inputMode="decimal"
                min="1"
                step="any"
                value={form.payoutDivisor}
                onChange={(e) => setForm({ ...form, payoutDivisor: Number(e.target.value) })}
                className={fieldCls}
                placeholder="e.g. 1000"
              />
              <p className="mt-1 text-xs text-[var(--dim)]">How many payout units make $1 — e.g. 1000 for a wall that prices in 1000 units per $1.</p>
            </div>
            <div>
              <label htmlFor="pc-auth" className="text-sm font-normal">Signature / secret check</label>
              <select
                id="pc-auth"
                value={form.authMethod}
                onChange={(e) => {
                  const authMethod = e.target.value as PartnerCallbackForm["authMethod"];
                  setForm({
                    ...form,
                    authMethod,
                    secretParam:
                      form.secretParam ||
                      (authMethod === "secret" ? "secret" : "signature"),
                  });
                }}
                className={fieldCls}
              >
                <option value="secret">Secret — a parameter must match the secret (16+ characters; HMAC is stronger)</option>
                <option value="hmac_sha1">HMAC-SHA1 signature</option>
                <option value="hmac_sha256">HMAC-SHA256 signature</option>
                <option value="md5">MD5 hash of template</option>
                <option value="sha1">SHA1 hash of template</option>
                <option value="sha256">SHA256 hash of template</option>
              </select>
            </div>
            <>
                {((form.authMethod === "hmac_sha1" || form.authMethod === "hmac_sha256") || form.authMethod === "md5" || form.authMethod === "sha1" || form.authMethod === "sha256") && (
                  <div>
                    <label htmlFor="pc-sig-format" className="text-sm font-normal">Signature format</label>
                    <select
                      id="pc-sig-format"
                      value={form.sigFormat}
                      onChange={(e) => setForm({ ...form, sigFormat: e.target.value as PartnerCallbackForm["sigFormat"] })}
                      className={fieldCls}
                    >
                      <option value="params">Parameters — HMAC of sorted, URL-encoded name=value&amp;name=value pairs</option>
                      <option value="colon">User:transaction:amount — HMAC of &quot;{"{user}"}:{"{txn}"}:{"{payout}"}&quot;</option>
                      <option value="custom">Custom template — HMAC of a template you type below</option>
                    </select>
                    <p className="mt-1 text-xs text-[var(--dim)]">Pick the one the partner&apos;s docs describe — the colon format signs the three values joined with colons. A partner with a different order uses Custom template below — no code change needed.</p>
                    {form.sigFormat === "custom" && (
                      <div className="mt-3">
                        <label htmlFor="pc-sig-template" className="text-sm font-normal">Signature template</label>
                        <input id="pc-sig-template" value={form.sigTemplate} onChange={(e) => setForm({ ...form, sigTemplate: e.target.value })} className={fieldCls} placeholder="{tx}:{user}:{amount}:{status}" />
                        <p className="mt-1 text-xs text-[var(--dim)]">Use {"{user}"} {"{tx}"} {"{amount}"} {"{status}"} or any parameter name above in braces, joined exactly as the partner&apos;s docs show. Values are used exactly as received.</p>
                      </div>
                    )}
                  </div>
                )}
                <div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="pc-status-param" className="text-sm font-normal">Status parameter (optional)</label>
                        <input id="pc-status-param" value={form.statusParam} onChange={(e) => setForm({ ...form, statusParam: e.target.value })} className={fieldCls} placeholder="e.g. status" />
                      </div>
                      <div>
                        <label htmlFor="pc-status-credit" className="text-sm font-normal">Status value that credits</label>
                        <input id="pc-status-credit" value={form.statusCreditValue} onChange={(e) => setForm({ ...form, statusCreditValue: e.target.value })} className={fieldCls} placeholder="1" />
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-[var(--dim)]">Only this status value credits. A reversal status (0, rejected, chargeback…) or a negative payout takes back what the matching credit paid; any other value, or no status at all, neither credits nor debits. Leave the parameter blank only if the partner sends no status.</p>
                </div>
                <div>
                  <label htmlFor="pc-secret-param" className="text-sm font-normal">Secret / signature parameter name</label>
                  <input id="pc-secret-param" {...FIELDS.adminUpsertPartnerCallback.secretParam} value={form.secretParam} onChange={(e) => setForm({ ...form, secretParam: e.target.value })} className={fieldCls} placeholder={form.authMethod === "secret" ? "e.g. secret" : "e.g. signature"} />
                </div>
                <div>
                  <label htmlFor="pc-secret" className="text-sm font-normal">
                    Secret value{" "}
                    {form.id !== null && (
                      <span className="font-normal text-[var(--dim)]">(leave blank to keep the saved one)</span>
                    )}
                  </label>
                  <input id="pc-secret" {...FIELDS.adminUpsertPartnerCallback.secret} type="password" autoComplete="off" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} className={fieldCls} placeholder="The secret from the partner's dashboard" />
                </div>
            </>
            <div>
              <label htmlFor="pc-link-template" className="text-sm font-normal">Offerwall link template</label>
              <input id="pc-link-template" value={form.linkTemplate} onChange={(e) => setForm({ ...form, linkTemplate: e.target.value })} className={fieldCls} placeholder="https://partner.example/wall?user={user_id}" />
              <p className="mt-1 text-xs text-[var(--dim)]">A new offerwall is added right here in Admin — no need to open GitHub. If you change the secret, the old secret keeps working for 7 days alongside the new one — give the partner the new secret and switch calmly.</p>
            </div>
            <div>
              <label htmlFor="pc-link-salt" className="text-sm font-normal">
                Wall link salt{" "}
                {form.id !== null && (
                  <span className="font-normal text-[var(--dim)]">(leave blank to keep the saved one)</span>
                )}
              </label>
              <input id="pc-link-salt" type="password" autoComplete="off" value={form.linkHashSalt} onChange={(e) => setForm({ ...form, linkHashSalt: e.target.value })} className={fieldCls} placeholder="Salt from the partner's dashboard, for signed wall links" />
              <p className="mt-1 text-xs text-[var(--dim)]">Optional. When set, each user&apos;s wall link is signed HMAC-SHA256(salt, user Offer Token) and sent as the parameter below, so the partner&apos;s hash check can stay on. Leave blank for an unsigned link.</p>
            </div>
            <div>
              <label htmlFor="pc-link-param" className="text-sm font-normal">Wall link signature parameter</label>
              <input id="pc-link-param" value={form.linkHashParam} onChange={(e) => setForm({ ...form, linkHashParam: e.target.value })} className={fieldCls} placeholder="hash" />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                <input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} className="h-6 w-6 accent-[var(--brand)]" />
                Active (callbacks credit)
              </label>
            </div>
          </div>

          <div className="mt-5">
            <p className="text-sm font-normal">Callback address for this partner</p>
            <p className="mt-1.5 overflow-x-auto rounded-xl bg-[var(--ink)] px-4 py-3 font-mono text-xs leading-relaxed whitespace-nowrap text-[#7ee2b8]">
              {partnerCallbackUrl(origin, form)}
            </p>
            <p className="mt-1.5 text-xs text-[var(--dim)]">
              Paste this into the partner&apos;s dashboard, keeping the{" "}
              <code className="font-normal">{"{...}"}</code> parts as they are — the
              partner replaces them with real values on every conversion.
            </p>
          </div>

          <div className="mt-5 flex gap-2">
            <button type="submit" disabled={save.isPending} className="rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white disabled:opacity-60">
              {save.isPending ? "Saving…" : form.id ? "Save changes" : "Add partner"}
            </button>
            <button
              type="button"
              onClick={() => {
                setForm(null);
                setKeyTouched(false);
              }}
              className="rounded-full bg-[var(--surface-2)] px-6 py-2.5 font-display text-sm font-semibold text-[var(--dim)]"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      </Gate>

      <Gate id="admin.callbacks.search" group="Admin Panel — Partner Callbacks" label="Search partner callbacks box">
      <input
        type="search"
        aria-label="Search partner callbacks"
        value={partnerSearch}
        onChange={(e) => {
          setPartnerSearch(e.target.value);
          setPartnerPage(0);
        }}
        placeholder="Search partner name or key…"
        className={`${ADMIN_SEARCH_CLS} mt-5`}
      />
      </Gate>
      {list.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : list.data && list.data.partners.length > 0 ? (
        <Gate id="admin.clickads.user-list" group="Admin Panel — Click Ads" label="Users clicking ads list">
        <ul className="mt-5 space-y-3">
          {list.data.partners.map((p) => (
            <li key={p.id} className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-display text-base font-semibold">
                    {p.name}{" "}
                    <span className={`ml-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${p.active ? "bg-[#fff3e5] text-[#f77419] dark:text-[var(--brand)]" : "bg-[var(--surface-2)] text-[var(--dim)]"}`}>
                      {p.active ? "Active" : "Off"}
                    </span>
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                    User ID in <code className="font-normal text-[var(--text)]">{p.userParam}</code> ·
                    transaction in <code className="font-normal text-[var(--text)]">{p.txnParam}</code> ·
                    payout in <code className="font-normal text-[var(--text)]">{p.payoutParam}</code> ({p.payoutInCents ? "cents" : "dollars"}
                    {p.payoutDivisor !== 1 ? `, ${p.payoutDivisor} units per $1` : ""}) ·{" "}
                    {AUTH_METHOD_LABELS[p.authMethod]}
                    {(p.authMethod === "hmac_sha1" || p.authMethod === "hmac_sha256") && (
                      <> ({SIG_FORMAT_LABELS[p.sigFormat]})</>
                    )}
                    {p.sigFormat === "custom" && p.sigTemplate && (
                      <> · template <code className="font-normal text-[var(--text)]">{p.sigTemplate}</code></>
                    )}
                    {p.statusParam && (
                      <> · status <code className="font-normal text-[var(--text)]">{p.statusParam}</code>={p.statusCreditValue} credits</>
                    )}
                    {p.linkHashSaltSet && <> · wall link signed</>}
                    {p.authMethod !== "none" ? (
                      <>
                        {" "}in <code className="font-normal text-[var(--text)]">{p.secretParam}</code> ·{" "}
                        {p.secretSet ? "secret saved" : "NO SECRET SAVED — callbacks will be refused"}
                      </>
                    ) : (
                      <> · set a secret / signature to switch callbacks on</>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => startEdit(p)}
                    className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-xs font-semibold text-[var(--dim)] transition hover:text-[var(--text)]"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={setActive.isPending}
                    onClick={() => setActive.mutate({ id: p.id, active: !p.active })}
                    className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-xs font-semibold text-[var(--dim)] transition hover:text-[var(--text)] disabled:opacity-60"
                  >
                    {p.active ? "Switch off" : "Switch on"}
                  </button>
                  <Gate id="admin.callbacks.test-button" group="Admin Panel — Partner Callbacks" label="Test postback button">
                  <button type="button" disabled={testPartner.isPending} onClick={() => testPartner.mutate(p.id)} className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-xs font-semibold disabled:opacity-60">Test postback</button>
                  </Gate>
                  <button
                    type="button"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate({ id: p.id })}
                    className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-xs font-semibold text-red-600 transition hover:text-red-700 disabled:opacity-60 dark:text-red-400"
                  >
                    Remove
                  </button>
                </div>
              </div>
              <p className="mt-3 overflow-x-auto rounded-xl bg-[var(--ink)] px-4 py-3 font-mono text-xs leading-relaxed whitespace-nowrap text-[#7ee2b8]">
                {partnerCallbackUrl(origin, p)}
              </p>
            </li>
          ))}
        </ul>
        </Gate>
      ) : (
        <p className="mt-6 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-10 text-center text-sm text-[var(--dim)]">
          {partnerSearch
            ? "No partner callbacks match this search."
            : "No partner callbacks yet. Tap “Add partner” to connect the first one — its callback address will show here and in Overview."}
        </p>
      )}
      <Gate id="admin.callbacks.pager" group="Admin Panel — Partner Callbacks" label="Partner Callbacks page buttons">
      {(list.data?.total ?? 0) > 0 && (
        <AdminPager
          page={partnerPage}
          total={list.data?.total ?? 0}
          shown={list.data?.partners.length ?? 0}
          onPage={setPartnerPage}
        />
      )}
      </Gate>
    </div>
  );
}

// --------------------------------------------------------------- settings

// ---------------------------------------------------------- redeem codes
//
// Admin → Proof Rewards (owner order 2026-11-28): one-time proof
// rewards from the Redeem Code section. Every submission shows who
// sent it, which task, the Facebook username (Facebook only), the
// proof screenshot (click it to open it full-size), when it was sent
// and its status. Approve credits the reward in full — the amount is
// read fresh from Admin → Settings at that moment, so changing the
// amounts there changes what future Approves pay. Reject credits
// nothing and lets the user send a new proof. Only a pending
// submission can be decided, so an Approve can never pay twice.
function ProofRewardsTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const list = useQuery({
    queryKey: ["admin-proof-rewards", token, page, search],
    queryFn: () =>
      api.adminListProofRewards({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        offset: page * ADMIN_PAGE_SIZE,
        search,
      }),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });
  const submissions = list.data?.submissions ?? [];

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["admin-proof-rewards", token] });

  const decide = useMutation({
    mutationFn: async (args: { id: number; decision: "approved" | "rejected" }) =>
      api.adminDecideProofReward({
        adminToken: token,
        id: args.id,
        decision: args.decision,
      }),
    onSuccess: () => {
      setBusyId(null);
      setError(null);
      refresh();
    },
    onError: (e) => {
      setBusyId(null);
      setError(e.message);
    },
  });

  return (
    <div>
      <Gate id="admin.proof.title" group="Admin Panel — Proof Rewards" label="Proof Rewards title"><h1 className="font-display text-2xl font-bold">Proof Rewards</h1></Gate>
      <Gate id="admin.proof.intro" group="Admin Panel — Proof Rewards" label="Proof Rewards intro note">
      <p className="mt-1 text-sm text-[var(--dim)]">
        One-time proof rewards from the Redeem Code section. Check the
        screenshot, then Approve to pay the reward in full (the amount
        is the one in Settings → Money right now) or Reject to let the
        user send a new proof. An approved task never shows to that
        user again.
      </p>
      </Gate>
      <Gate id="admin.proof.search" group="Admin Panel — Proof Rewards" label="Search proof rewards box">
      <input
        aria-label="Search proof rewards"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setPage(0);
        }}
        placeholder="Search name, email or username…"
        className={`${ADMIN_SEARCH_CLS} mt-4`}
      />
      </Gate>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {list.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : list.isError ? (
        <p role="alert" className="mt-4 text-sm font-medium text-red-600 dark:text-red-400">
          {list.error.message}
        </p>
      ) : submissions.length === 0 ? (
        <p className="mt-4 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">
          {search ? "No proof submissions match this search." : "No proof submissions yet."}
        </p>
      ) : (
        <Gate id="admin.proof.submissions" group="Admin Panel — Proof Rewards" label="Proof submissions list">
        <section className="mt-5 space-y-3" aria-label="Proof submissions">
          {submissions.map((s) => (
            <div
              key={s.id}
              className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]"
            >
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">{s.userName}</span>
                <span className="text-[var(--dim)]">{s.userEmail}</span>
                <span
                  className={
                    s.status === "approved"
                      ? "rounded-full bg-[var(--brand)]/15 px-2.5 py-1 text-xs font-semibold text-[#f77419] dark:text-[var(--brand)]"
                      : s.status === "rejected"
                        ? "rounded-full bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-600 dark:text-red-400"
                        : "rounded-full bg-[var(--gold)]/15 px-2.5 py-1 text-xs font-semibold text-[#9a6200] dark:text-[var(--gold)]"
                  }
                >
                  {s.status === "approved"
                    ? "Approved"
                    : s.status === "rejected"
                      ? "Rejected"
                      : "Pending"}
                </span>
                <span className="ml-auto text-xs text-[var(--dim)]">
                  {fmtDateTime(s.createdAt)}
                </span>
              </p>
              <p className="mt-1 text-sm">
                <span className="font-normal">
                  {s.kind === "facebook_follow"
                    ? "Facebook follow"
                    : "Trustpilot review"}
                </span>
                {s.username && (
                  <span className="text-[var(--dim)]"> · Facebook username: {s.username}</span>
                )}
                {s.amountCents !== null && (
                  <span className="text-[var(--dim)]"> · Paid {fmt(s.amountCents)}</span>
                )}
              </p>
              {s.duplicateWarning && (
                <p role="alert" className="mt-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-700 ring-1 ring-amber-500/40 dark:text-amber-300">
                  This has come before — {s.duplicateWarning.matchType === "exact" ? "the exact same picture" : "a nearly same picture"} was sent earlier by {s.duplicateWarning.userName} ({s.duplicateWarning.userEmail}) on {fmtDateTime(s.duplicateWarning.createdAt)} ({s.duplicateWarning.kind === "facebook_follow" ? "Facebook follow" : "Trustpilot review"}, {s.duplicateWarning.status}). The decision is yours — it was not auto-rejected.
                </p>
              )}
              <AdminPrivateImageLink url={s.imageUrl} token={token} ariaLabel="Open proof screenshot full-size">
                <AdminPrivateImage
                  url={s.imageUrl}
                  token={token}
                  alt="Proof screenshot"
                  className="mt-2 max-h-56 rounded-xl object-contain ring-1 ring-[var(--border)]"
                />
              </AdminPrivateImageLink>
              {s.status === "pending" && (
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    disabled={busyId === s.id}
                    onClick={() => {
                      setBusyId(s.id);
                      decide.mutate({ id: s.id, decision: "approved" });
                    }}
                    className="rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={busyId === s.id}
                    onClick={() => {
                      setBusyId(s.id);
                      decide.mutate({ id: s.id, decision: "rejected" });
                    }}
                    className="rounded-full bg-red-500/10 px-5 py-2 text-sm font-semibold text-red-600 ring-1 ring-red-500/30 transition hover:bg-red-500/20 disabled:opacity-60 dark:text-red-400"
                  >
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))}
        </section>
        </Gate>
      )}
      <Gate id="admin.proof.pager" group="Admin Panel — Proof Rewards" label="Proof Rewards page buttons">
      {(list.data?.total ?? 0) > 0 && (
        <AdminPager
          page={page}
          total={list.data?.total ?? 0}
          shown={submissions.length}
          onPage={setPage}
        />
      )}
      </Gate>
    </div>
  );
}

// ------------------------------------------------------- face verification
//
// Face verification queue (owner order 2026-12-02): every face scan a
// user sends for the withdrawal check, with the user's picture and the
// Approve/Reject decision. The ON/OFF toggle lives here too — ON when
// it goes live (owner: "on kar dena"), and the owner turns it OFF any
// time he wants. A duplicate-picture flag (exact same picture file
// sent from another account, SHA-256 match) shows the owner's own
// words — "Ye picture pehle bhi aa chuki hai, is account se" — with
// that account's name + email and BOTH pictures side by side. This
// catches the exact same file only; the same face in a different
// photo is NOT auto-detected and stays the owner's visual check.
function FaceVerificationTab({ token, actor }: { token: string; actor: AdminActorInfo | null }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const overview = useQuery({
    queryKey: ["admin-overview", token],
    queryFn: () => api.adminGetOverview({ adminToken: token }),
    enabled: actor?.role === "owner", // Fix1031b #19: helper tick par ye query hamesha error deti thi
  });
  const [page, setPage] = useState(0);
  const [faceStatus, setFaceStatus] = useState<"pending" | "approved" | "rejected" | "all">("all");
  const [faceSearch, setFaceSearch] = useState("");
  const list = useQuery({
    queryKey: ["admin-face-verifications", token, page, faceStatus, faceSearch],
    queryFn: () =>
      api.adminListFaceVerifications({
        adminToken: token,
        status: faceStatus,
        search: faceSearch,
        limit: ADMIN_PAGE_SIZE,
        offset: page * ADMIN_PAGE_SIZE,
      }),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });
  const items = list.data?.items ?? [];
  const enabled = overview.data?.settings.faceVerificationEnabled ?? true;
  const [pendingEnabled, setPendingEnabled] = useState<boolean | null>(null);
  const shownEnabled = pendingEnabled ?? enabled;

  const saveToggle = useMutation({
    mutationFn: async (next: boolean) =>
      api.adminUpdateSettings({ adminToken: token, faceVerificationEnabled: next }),
    onSuccess: () => {
      setPendingEnabled(null);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
      void queryClient.invalidateQueries({ queryKey: ["admin-face-verifications", token] });
    },
    onError: (e) => {
      setPendingEnabled(null);
      setError(e.message);
    },
  });

  const decide = useMutation({
    mutationFn: async (args: { id: number; decision: "approved" | "rejected" }) =>
      api.adminDecideFaceVerification({
        adminToken: token,
        id: args.id,
        decision: args.decision,
      }),
    onSuccess: () => {
      setBusyId(null);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin-face-verifications", token] });
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
      void queryClient.invalidateQueries({ queryKey: ["admin-notifications", token] });
    },
    onError: (e) => {
      setBusyId(null);
      setError(e.message);
    },
  });

  const deleteVerification = useMutation({
    mutationFn: async (id: number) =>
      api.adminDeleteFaceVerification({ adminToken: token, id }),
    onSuccess: () => {
      setBusyId(null);
      setConfirmDeleteId(null);
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["admin-face-verifications", token] });
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
      void queryClient.invalidateQueries({ queryKey: ["admin-notifications", token] });
    },
    onError: (e) => {
      setBusyId(null);
      setError(e.message);
    },
  });

  return (
    <div>
      <Gate id="admin.face.title" group="Admin Panel — Face verification" label="Face verification title"><h1 className="font-display text-2xl font-bold">Face verification</h1></Gate>
      <Gate id="admin.face.intro" group="Admin Panel — Face verification" label="Face verification intro note">
      <p className="mt-1 text-sm text-[var(--dim)]">
        Face scans for the withdrawal check. Approve once and that user is
        verified forever; Reject sends the withdrawal amount back to their
        balance and they can send a new scan. The check is the picture
        itself — the same face in a different photo is not auto-detected,
        so compare the pictures yourself when a warning shows.
      </p>
      </Gate>

      {actor?.role === "owner" && (
      <Gate id="admin.face.on-off" group="Admin Panel — Face verification" label="Face verification on/off box">
      <section className="mt-5 rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]" aria-label="Face verification on/off">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-display font-semibold">Face verification</p>
            <p className="text-sm text-[var(--dim)]">
              {shownEnabled
                ? "ON — every unverified user must complete a face scan at their next withdrawal."
                : "OFF — no user is asked for a face scan. Withdrawals held for a scan go back to the normal queue."}
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
            <input
              type="checkbox"
              checked={shownEnabled}
              disabled={saveToggle.isPending || overview.isPending}
              onChange={(e) => {
                setPendingEnabled(e.target.checked);
                saveToggle.mutate(e.target.checked);
              }}
              className="h-6 w-6 accent-[var(--brand)]"
            />
            {shownEnabled ? "On" : "Off"}
          </label>
        </div>
      </section>
      </Gate>
      )}

      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Face verification status filter">
        <Gate id="admin.face.status-filter" group="Admin Panel — Face verification" label="Status filter buttons">
        {([
          ["all", "All"],
          ["pending", "Pending"],
          ["approved", "Approved"],
          ["rejected", "Rejected"],
        ] as const).map(([s, label]) => (
          <button
            key={s}
            type="button"
            role="tab"
            aria-selected={faceStatus === s}
            onClick={() => { setFaceStatus(s); setPage(0); }}
            className={`rounded-full px-4 py-2 text-sm font-semibold ring-1 transition ${
              faceStatus === s ? "bg-[var(--brand)] text-white ring-[var(--brand)]" : "bg-[var(--surface)] ring-[var(--border)]"
            }`}
          >
            {label}
          </button>
        ))}
        </Gate>
        <Gate id="admin.face.search" group="Admin Panel — Face verification" label="Search face verifications box">
        <input
          aria-label="Search face verifications"
          value={faceSearch}
          onChange={(e) => { setFaceSearch(e.target.value); setPage(0); }}
          placeholder="Search name or email…"
          className={ADMIN_SEARCH_CLS}
        />
        </Gate>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}

      {list.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">Loading…</p>
      ) : list.isError ? (
        <p role="alert" className="mt-4 text-sm font-medium text-red-600 dark:text-red-400">{list.error.message}</p>
      ) : items.length === 0 ? (
        <p className="mt-4 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">
          {faceSearch || faceStatus !== "all" ? "No face verifications match this filter." : "No face verifications yet."}
        </p>
      ) : (
        <Gate id="admin.face.submissions" group="Admin Panel — Face verification" label="Face submissions list">
        <section className="mt-5 space-y-3" aria-label="Face verification submissions">
          {items.map((item) => (
            <div key={item.id} className="rounded-2xl bg-[var(--surface)] p-4 ring-1 ring-[var(--border)]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  {item.userPictureUrl ? (
                    <SafeImage src={item.userPictureUrl} alt="" fallbackText={item.userName} className="h-11 w-11 rounded-full object-cover" />
                  ) : (
                    <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--avatar)] text-lg font-bold text-white">
                      {item.userName.charAt(0).toUpperCase() || "?"}
                    </span>
                  )}
                  <div className="min-w-0">
                    <p className="font-display font-semibold">{item.userName}</p>
                    <p className="break-all text-sm text-[var(--dim)]">{item.userEmail}</p>
                    <p className="text-xs text-[var(--dim)]">
                      {item.withdrawalAmountCents != null ? `Withdrawal ${fmt(item.withdrawalAmountCents)} · ` : ""}
                      Submitted {fmtDateTime(item.createdAt)}
                    </p>
                  </div>
                </div>
                <span className={item.status === "approved" ? "rounded-full bg-[var(--brand)]/15 px-2.5 py-1 text-xs font-semibold text-[#f77419] dark:text-[var(--brand)]" : item.status === "rejected" ? "rounded-full bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-600 dark:text-red-400" : "rounded-full bg-[var(--gold)]/15 px-2.5 py-1 text-xs font-semibold text-[#9a6200] dark:text-[var(--gold)]"}>
                  {item.status === "approved" ? "Approved" : item.status === "rejected" ? "Rejected" : "Pending"}
                </span>
              </div>

              {(() => {
                // Four direction photos (migration 0041); old
                // single-photo rows fall back to the one legacy picture.
                const photos =
                  item.photos.length > 0
                    ? item.photos
                    : [
                        {
                          direction: "photo",
                          imageUrl: item.imageUrl,
                          imageHash: item.imageHash,
                          duplicateOfUserId: item.duplicateOfUserId,
                          duplicateOfUsername: item.duplicateOfUsername,
                          duplicateOfEmail: item.duplicateOfEmail,
                          duplicateOfImageUrl: item.duplicateOfImageUrl,
                          perceptualHash: null,
                          similarOfUserId: null,
                          similarOfUsername: null,
                          similarOfEmail: null,
                          similarOfImageUrl: null,
                          similarDistance: null,
                        },
                      ];
                const dupPhotos = photos.filter((p) => p.duplicateOfUserId != null);
                const simPhotos = photos.filter((p) => p.duplicateOfUserId == null && p.similarOfUserId != null);
                const dirLabel = (d: string) => (d === "photo" ? "Photo" : d.charAt(0).toUpperCase() + d.slice(1));
                return (
                  <>
                    {dupPhotos.length > 0 && (
                      <div className="mt-4 rounded-2xl bg-amber-500/10 p-4 ring-1 ring-amber-500/40">
                        <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                          {dupPhotos.map((p) => (
                            <span key={p.direction} className="block">
                              This picture has come before, from this account — {p.duplicateOfUsername}
                              {p.duplicateOfEmail ? ` (${p.duplicateOfEmail})` : ""} ({dirLabel(p.direction)} photo)
                            </span>
                          ))}
                        </p>
                        <p className="mt-1 text-xs text-[var(--dim)]">
                          The exact same picture file was already submitted from another account. Compare the pictures below before approving.
                        </p>
                        {dupPhotos.map((p) => (
                          <div key={p.direction} className="mt-3 grid grid-cols-2 gap-3">
                            <figure>
                              <AdminPrivateImage url={p.imageUrl} token={token} alt={`This submission (${dirLabel(p.direction)})`} className="w-full rounded-xl object-cover" />
                              <figcaption className="mt-1 text-xs font-normal">This submission — {item.userName} ({dirLabel(p.direction)})</figcaption>
                            </figure>
                            {p.duplicateOfImageUrl && (
                              <figure>
                                <AdminPrivateImage url={p.duplicateOfImageUrl} token={token} alt="Earlier submission" className="w-full rounded-xl object-cover" />
                                <figcaption className="mt-1 text-xs font-normal">Earlier — {p.duplicateOfUsername}</figcaption>
                              </figure>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {simPhotos.length > 0 && (
                      <div className="mt-4 rounded-2xl bg-amber-500/10 p-4 ring-1 ring-amber-500/40">
                        <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                          {simPhotos.map((p) => (
                            <span key={p.direction} className="block">
                              This face seems to have come before, from this account — {p.similarOfUsername}
                              {p.similarOfEmail ? ` (${p.similarOfEmail})` : ""} ({dirLabel(p.direction)} photo)
                            </span>
                          ))}
                        </p>
                        <p className="mt-1 text-xs text-[var(--dim)]">
                          A very similar picture was already submitted from another account. Compare both pictures below before approving.
                        </p>
                        {simPhotos.map((p) => (
                          <div key={p.direction} className="mt-3 grid grid-cols-2 gap-3">
                            <figure>
                              <AdminPrivateImage url={p.imageUrl} token={token} alt={`This submission (${dirLabel(p.direction)})`} className="w-full rounded-xl object-cover" />
                              <figcaption className="mt-1 text-xs font-normal">This submission — {item.userName} ({dirLabel(p.direction)})</figcaption>
                            </figure>
                            {p.similarOfImageUrl && (
                              <figure>
                                <AdminPrivateImage url={p.similarOfImageUrl} token={token} alt="Earlier similar submission" className="w-full rounded-xl object-cover" />
                                <figcaption className="mt-1 text-xs font-normal">Earlier — {p.similarOfUsername}</figcaption>
                              </figure>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="mt-4 grid grid-cols-2 gap-3">
                      {photos.map((p) => (
                        <figure key={p.direction}>
                          <AdminPrivateImage url={p.imageUrl} token={token} alt={`Face verification photo (${dirLabel(p.direction)})`} className="w-full rounded-xl object-cover" />
                          <figcaption className="mt-1 text-xs font-normal">
                            {dirLabel(p.direction)}
                            {p.duplicateOfUserId != null ? " — same picture as another account" : p.similarOfUserId != null ? " — similar picture from another account" : ""}
                          </figcaption>
                        </figure>
                      ))}
                    </div>
                  </>
                );
              })()}

              <div className="mt-4 flex flex-wrap gap-2">
                {item.status === "pending" && (
                  <>
                    <button
                      type="button"
                      disabled={busyId === item.id || decide.isPending || deleteVerification.isPending}
                      onClick={() => { if (!window.confirm(`Approve face verification for ${item.userName}? They will be verified forever.`)) return; setBusyId(item.id); decide.mutate({ id: item.id, decision: "approved" }); }}
                      className="rounded-full bg-[var(--brand)] px-5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id || decide.isPending || deleteVerification.isPending}
                      onClick={() => { if (!window.confirm(`Reject face verification for ${item.userName}? Any held withdrawal amount returns to their balance.`)) return; setBusyId(item.id); decide.mutate({ id: item.id, decision: "rejected" }); }}
                      className="rounded-full bg-[var(--surface-2)] px-5 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-60"
                    >
                      Reject
                    </button>
                  </>
                )}
                {actor?.role === "owner" && (
                <button
                  type="button"
                  disabled={busyId === item.id || decide.isPending || deleteVerification.isPending}
                  onClick={() => { setError(null); setConfirmDeleteId(item.id); }}
                  className="rounded-full bg-[var(--surface-2)] px-5 py-2 text-sm font-semibold text-red-600 ring-1 ring-[var(--border)] transition hover:ring-red-400 disabled:opacity-60 dark:text-red-400"
                >
                  Delete
                </button>
                )}
              </div>
              {confirmDeleteId === item.id && (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-red-500/10 p-3 ring-1 ring-red-500/40">
                  <p className="w-full text-sm font-semibold text-red-700 dark:text-red-300">
                    {item.status === "approved"
                      ? "Delete this verification? Only the photos and this card will be permanently deleted. This user stays verified and will not need to verify again."
                      : item.status === "pending"
                        ? "Delete this verification? Only the photos and this card will be permanently deleted. This user is not verified yet and can send a new scan."
                        : "Delete this verification? Only the photos and this card will be permanently deleted. Nothing changes for this user."}
                  </p>
                  <button
                    type="button"
                    disabled={deleteVerification.isPending}
                    onClick={() => { setBusyId(item.id); deleteVerification.mutate(item.id); }}
                    className="rounded-full bg-red-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-red-700 disabled:opacity-60"
                  >
                    {deleteVerification.isPending && busyId === item.id ? "Deleting…" : "Delete permanently"}
                  </button>
                  <button
                    type="button"
                    disabled={deleteVerification.isPending}
                    onClick={() => setConfirmDeleteId(null)}
                    className="rounded-full bg-[var(--surface)] px-5 py-2 text-sm font-semibold ring-1 ring-[var(--border)] disabled:opacity-60"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          ))}
        </section>
        </Gate>
      )}
      {list.data && list.data.total > 0 && (
        <Gate id="admin.face.pager" group="Admin Panel — Face verification" label="Face verification page buttons">
        <AdminPager page={page} total={list.data.total} shown={items.length} onPage={setPage} />
        </Gate>
      )}
    </div>
  );
}


// Admin → Redeem Codes (owner order 2026-11-27): the owner creates a
// code — the code text is typed by the owner (TAPONE10, EID2026, any
// text), plus the dollar amount and the max number of uses. A code
// stops working when its uses run out or the owner switches it off.
// The list shows every code with its used count, and below it every
// redemption (who, which code, how much, when).
function RedeemCodesTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [code, setCode] = useState("");
  const [amount, setAmount] = useState("");
  const [maxUses, setMaxUses] = useState("");
  const [expiresInDays, setExpiresInDays] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  // Audit #18: codes and redemptions page separately — one shared
  // page made the two pagers fight (clamping one list yanked the
  // other back) whenever their totals differed.
  const [codesPage, setCodesPage] = useState(0);
  const [redemptionsPage, setRedemptionsPage] = useState(0);

  const list = useQuery({
    queryKey: ["admin-redeem-codes", token, codesPage, redemptionsPage, search],
    queryFn: () =>
      api.adminListRedeemCodes({
        adminToken: token,
        limit: ADMIN_PAGE_SIZE,
        codesOffset: codesPage * ADMIN_PAGE_SIZE,
        redemptionsOffset: redemptionsPage * ADMIN_PAGE_SIZE,
        search,
      }),
  });

  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["admin-redeem-codes", token] });

  const create = useMutation({
    mutationFn: async () => {
      const amountCents = toCents(amount);
      if (amountCents === null || amountCents < 1)
        throw new Error("The amount must be a dollar amount above $0 (e.g. 1, 2 or 0.10).");
      const uses = Number.parseInt(maxUses, 10);
      if (!Number.isFinite(uses) || uses < 1)
        throw new Error("Max uses must be a whole number above 0 (e.g. 10 or 20).");
      // Nayi16: optional expiry — blank means the code never expires.
      const expiryText = expiresInDays.trim();
      const expiryDays = expiryText === "" ? null : Number.parseInt(expiryText, 10);
      if (expiryDays !== null && (!/^\d+$/.test(expiryText) || expiryDays < 1 || expiryDays > 365))
        throw new Error("Expiry days must be a whole number from 1 to 365, or blank for no expiry.");
      return api.adminCreateRedeemCode({
        adminToken: token,
        ...(code.trim() !== "" ? { code: code.trim() } : {}),
        amountCents,
        maxUses: uses,
        ...(expiryDays !== null ? { expiresInDays: expiryDays } : {}),
      });
    },
    onSuccess: (r) => {
      setCode("");
      setAmount("");
      setMaxUses("");
      setExpiresInDays("");
      setError(null);
      setOkMsg(`Code ${r.code} created — share it and users can redeem it.`);
      refresh();
    },
    onError: (e) => {
      setOkMsg(null);
      setError(e.message);
    },
  });

  const setActive = useMutation({
    mutationFn: async (args: { id: number; active: boolean }) =>
      api.adminSetRedeemCodeActive({
        adminToken: token,
        id: args.id,
        active: args.active,
      }),
    onSuccess: () => {
      setBusyId(null);
      setError(null);
      refresh();
    },
    onError: (e) => {
      setBusyId(null);
      setError(e.message);
    },
  });

  const remove = useMutation({
    mutationFn: async (id: number) =>
      api.adminDeleteRedeemCode({ adminToken: token, id }),
    onSuccess: () => {
      setBusyId(null);
      setError(null);
      setOkMsg("Code deleted. Its past redemptions stay in the list below.");
      refresh();
    },
    onError: (e) => {
      setBusyId(null);
      setError(e.message);
    },
  });

  const codes = list.data?.codes ?? [];
  const redemptions = list.data?.redemptions ?? [];

  return (
    <div>
      <Gate id="admin.redeem.title" group="Admin Panel — Redeem Codes" label="Redeem Codes title"><h1 className="font-display text-2xl font-bold">Redeem Codes</h1></Gate>
      <Gate id="admin.redeem.intro" group="Admin Panel — Redeem Codes" label="Redeem Codes intro note">
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Create a code, share it on your social channels, and every user who
        enters it in the Redeem Code section gets its full amount in their
        balance. A code stops working when its uses run out or you switch it
        off. One user can use the same code only once.
      </p>
      </Gate>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {okMsg && (
        <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{okMsg}</p>
      )}

      <Gate id="admin.redeem.create" group="Admin Panel — Redeem Codes" label="Create a code box">
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 id="redeem-create" className="font-display text-lg font-semibold">Create a code</h2>
        <form
          className="mt-3 grid gap-4 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            setOkMsg(null);
            create.mutate();
          }}
        >
          <div>
            <label htmlFor="redeem-code" className="text-sm font-normal">Code text</label>
            <input
              id="redeem-code"
              {...FIELDS.adminCreateRedeemCode.code}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. TAPONE10 (leave blank to generate one)"
              autoCapitalize="characters"
              autoComplete="off"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold uppercase outline-none focus:border-[var(--brand)]"
            />
          </div>
          <div>
            <label htmlFor="redeem-amount" className="text-sm font-normal">Amount ($)</label>
            <input
              id="redeem-amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="e.g. 1, 2 or 0.10"
              inputMode="decimal"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
            />
          </div>
          <div>
            <label htmlFor="redeem-uses" className="text-sm font-normal">Max uses (users)</label>
            <input
              id="redeem-uses"
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
              placeholder="e.g. 10 or 20"
              inputMode="numeric"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
            />
          </div>
          <div>
            <label htmlFor="redeem-expiry" className="text-sm font-normal">Expiry days (optional)</label>
            <input
              id="redeem-expiry"
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              placeholder="1–365, blank = never expires"
              inputMode="numeric"
              min={1}
              max={365}
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={create.isPending}
              className="rounded-full bg-[var(--brand)] px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
            >
              {create.isPending ? "Creating…" : "Create code"}
            </button>
          </div>
        </form>
      </section>
      </Gate>

      <Gate id="admin.redeem.search" group="Admin Panel — Redeem Codes" label="Search redeem codes box">
      <input
        aria-label="Search redeem codes"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setCodesPage(0);
          setRedemptionsPage(0);
        }}
        placeholder="Search code or user…"
        className={`${ADMIN_SEARCH_CLS} mt-4`}
      />
      </Gate>
      <Gate id="admin.redeem.all-codes" group="Admin Panel — Redeem Codes" label="All codes box">
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 id="redeem-codes" className="font-display text-lg font-semibold">All codes</h2>
        {list.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : list.isError ? (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">
            {list.error.message}
          </p>
        ) : codes.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            {search ? "No codes match this search." : "No codes yet. Create your first one above."}
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {codes.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]"
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-sm font-semibold">{c.code}</span>
                  <span className="mt-0.5 block text-xs text-[var(--dim)]">
                    {fmt(c.amountCents)} · used {c.usedCount} of {c.maxUses}
                    {c.usedCount >= c.maxUses ? " — used up" : ""} · created{" "}
                    {fmtDate(c.createdAt)}
                    {c.expiresAt
                      ? new Date(c.expiresAt).getTime() <= Date.now()
                        ? ` · expired ${fmtDateTime(c.expiresAt)}`
                        : ` · expires ${fmtDateTime(c.expiresAt)}`
                      : " · never expires"}
                  </span>
                </span>
                <span
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                    c.active === 1
                      ? "bg-[var(--brand)]/15 text-[#f77419] dark:text-[var(--brand)]"
                      : "bg-red-500/10 text-red-600 dark:text-red-400"
                  }`}
                >
                  {c.active === 1 ? "Active" : "Off"}
                </span>
                <button
                  type="button"
                  disabled={busyId === c.id}
                  onClick={() => {
                    setBusyId(c.id);
                    setActive.mutate({ id: c.id, active: c.active !== 1 });
                  }}
                  className="rounded-full bg-[var(--surface)] px-4 py-2 text-xs font-semibold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] disabled:opacity-60"
                >
                  {c.active === 1 ? "Switch off" : "Switch on"}
                </button>
                <button
                  type="button"
                  disabled={busyId === c.id}
                  onClick={() => {
                    setBusyId(c.id);
                    remove.mutate(c.id);
                  }}
                  className="rounded-full bg-red-500/10 px-4 py-2 text-xs font-semibold text-red-600 transition hover:bg-red-500/20 disabled:opacity-60 dark:text-red-400"
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        {(list.data?.codesTotal ?? 0) > 0 && (
          <AdminPager
            page={codesPage}
            total={list.data?.codesTotal ?? 0}
            shown={codes.length}
            onPage={setCodesPage}
          />
        )}
      </section>
      </Gate>

      <Gate id="admin.redeem.redemptions" group="Admin Panel — Redeem Codes" label="Redemptions box">
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 id="redeem-redemptions" className="font-display text-lg font-semibold">Redemptions</h2>
        {redemptions.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            {search ? "No redemptions match this search." : "No one has redeemed a code yet."}
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {redemptions.map((r) => (
              <li
                key={r.id}
                className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3 text-sm ring-1 ring-[var(--border)]"
              >
                <span className="font-semibold">{r.userName}</span>
                <span className="font-mono font-semibold">{r.code}</span>
                <span className="font-bold text-[#f77419] dark:text-[var(--brand)]">
                  {fmt(r.amountCents)}
                </span>
                <span className="ml-auto text-xs text-[var(--dim)]">
                  {fmtDateTime(r.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {(list.data?.redemptionsTotal ?? 0) > 0 && (
          <AdminPager
            page={redemptionsPage}
            total={list.data?.redemptionsTotal ?? 0}
            shown={redemptions.length}
            onPage={setRedemptionsPage}
          />
        )}
      </section>
      </Gate>
    </div>
  );
}

type ManyWaysGame = ApiResponse<typeof api, "adminListManyWaysGames">["picks"][number];

type ManyWaysCatalog = ApiResponse<typeof api, "adminListManyWaysGames">;

// One Admin game-picker section (owner order 2026-12-13): used twice —
// "Top sign-in games (3)" for the 3 big games at the top of the
// sign-in page (1st pick = centre card) and "Sign-in page games" for
// the 12 carousel games below. The two lists are separate; changing
// one never changes the other. Both pick from the same catalogue.
function GamePickerSection({
  id,
  title,
  description,
  max,
  picks,
  setPicks,
  catalog,
  onLoadCatalog,
  positionLabels,
}: {
  id: string;
  title: string;
  description: string;
  max: number;
  picks: ManyWaysGame[];
  setPicks: React.Dispatch<React.SetStateAction<ManyWaysGame[]>>;
  catalog: ManyWaysCatalog | undefined;
  onLoadCatalog: () => void;
  positionLabels?: string[];
}) {
  const [search, setSearch] = useState("");
  const fieldCls =
    "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]";
  return (
    <section id={id} className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label={title}>
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">{description}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-[var(--surface-2)] px-3 py-1.5 text-sm font-semibold ring-1 ring-[var(--border)]">
          Picked {picks.length} / {max}
        </span>
        <button
          type="button"
          onClick={onLoadCatalog}
          className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)]"
        >
          {catalog ? "Refresh game list" : "Load game picker"}
        </button>
        {catalog && (
          <span className="text-xs text-[var(--dim)]">
            {catalog.games.length} games · {catalog.countriesSwept} of {catalog.countriesTotal}{" "}
            countries swept — the list keeps growing in the background.
          </span>
        )}
      </div>
      {picks.length > 0 && (
        <ul className="mt-3 space-y-2">
          {picks.map((g, i) => {
            const inCatalog = catalog ? catalog.games.some((c) => c.key === g.key) : true;
            return (
              <li key={g.key} className="flex items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-3 py-2 ring-1 ring-[var(--border)]">
                {g.imageUrl ? (
                  <SafeImage src={g.imageUrl} alt="" fallbackText={g.title} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                ) : (
                  <span className="h-10 w-10 shrink-0 rounded-lg bg-[var(--surface)]" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">
                    {positionLabels?.[i] ? `${positionLabels[i]} · ` : ""}{g.title}
                  </span>
                  <span className="block text-xs text-[var(--dim)]">
                    {fmt(g.payoutCents)}{g.priceCountry ? ` · ${g.priceCountry}` : ""}
                    {!inCatalog ? " · no longer in the live catalogue — still shows until you swap it" : ""}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setPicks((prev) => prev.filter((x) => x.key !== g.key))}
                  className="shrink-0 rounded-full bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold ring-1 ring-[var(--border)]"
                >
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {catalog && (
        <>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search games…"
            className={`${fieldCls} mt-4`}
          />
          <ul className="mt-3 max-h-96 space-y-2 overflow-y-auto pr-1">
            {catalog.games
              .filter((g) => {
                const q = search.trim().toLowerCase();
                return q === "" || g.title.toLowerCase().includes(q) || g.provider.toLowerCase().includes(q);
              })
              .slice(0, 200)
              .map((g) => {
                const picked = picks.some((x) => x.key === g.key);
                const full = !picked && picks.length >= max;
                return (
                  <li key={g.key} className="flex items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-3 py-2 ring-1 ring-[var(--border)]">
                    <input
                      type="checkbox"
                      checked={picked}
                      disabled={full}
                      onChange={() => {
                        setPicks((prev) =>
                          picked
                            ? prev.filter((x) => x.key !== g.key)
                            : prev.length >= max
                              ? prev
                              : [...prev, {
                                  key: g.key, offerId: g.offerId, provider: g.provider,
                                  title: g.title, imageUrl: g.imageUrl,
                                  payoutCents: g.payoutCents, priceCountry: g.priceCountry,
                                }],
                        );
                      }}
                      className="h-6 w-6 shrink-0 accent-[var(--brand)]"
                      aria-label={`Feature ${g.title}`}
                    />
                    {g.imageUrl ? (
                      <SafeImage src={g.imageUrl} alt="" fallbackText={g.title} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                    ) : (
                      <span className="h-10 w-10 shrink-0 rounded-lg bg-[var(--surface)]" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{g.title}</span>
                      <span className="block text-xs text-[var(--dim)]">
                        {fmt(g.payoutCents)}{g.priceCountry ? ` · ${g.priceCountry}` : ""} · {g.provider} · in{" "}
                        {g.countries.length} {g.countries.length === 1 ? "country" : "countries"}
                      </span>
                    </span>
                  </li>
                );
              })}
          </ul>
        </>
      )}
    </section>
  );
}


function SettingsTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const overview = useQuery({
    queryKey: ["admin-overview", token],
    queryFn: () => api.adminGetOverview({ adminToken: token }),
  });
  const s = overview.data?.settings;

  const [googleClientId, setGoogleClientId] = useState("");
  const [minWithdraw, setMinWithdraw] = useState("");
  const [dailyContestTotal, setDailyContestTotal] = useState("");
  const [affiliateContestTotal, setAffiliateContestTotal] = useState("");
  // Contest unlock gate (owner order 2026-12-04): the lifetime
  // earnings that unlock the Daily + Affiliate contests. Default
  // $1.00. The owner raises/lowers it here; never $0 (no zero /
  // disable for this gate).
  const [contestUnlockAmount, setContestUnlockAmount] = useState("");
  // One-time proof rewards (owner order 2026-11-28): what Approve pays
  // for a Facebook follow proof and for a Trustpilot review proof.
  // Default $0.10 each; 0 = Approve pays nothing.
  const [facebookProofAmount, setFacebookProofAmount] = useState("");
  const [trustpilotProofAmount, setTrustpilotProofAmount] = useState("");
  // Welcome bonus popup (owner order 2026-12-02, corrected
  // 2026-12-02: default $0.50 + separate Admin section with an
  // ON/OFF toggle): the one-time amount a NEW user gets for clicking
  // Continue on the welcome popup, and whether the popup shows at
  // all. Default $0.50, ON. The owner raises/lowers the amount and
  // flips the toggle here.
  const [welcomeBonusAmount, setWelcomeBonusAmount] = useState("");
  const [welcomeBonusEnabled, setWelcomeBonusEnabled] = useState(true);
  // "Sign ups in the last 24 hours" line on the sign-in card (owner
  // order 2026-12-02): OFF by default — the line shows to nobody
  // until the owner turns it ON here.
  const [showSignupCount24h, setShowSignupCount24h] = useState(false);
  // New signups emergency switch (owner fix #41): saves IMMEDIATELY
  // on tap (not with the big Settings save below), so in an
  // emergency one tap stops new accounts even if another field on
  // this page is half-edited. Existing users keep signing in.
  const [pendingSignupsEnabled, setPendingSignupsEnabled] = useState<boolean | null>(null);
  const signupsEnabled = pendingSignupsEnabled ?? s?.signupsEnabled ?? true;
  const saveSignupsToggle = useMutation({
    mutationFn: async (next: boolean) =>
      api.adminUpdateSettings({ adminToken: token, signupsEnabled: next, expectedSettingsVersion: settingsVersionRef.current }),
    onSuccess: (d, next) => {
      settingsVersionRef.current = d.settingsVersion;
      setPendingSignupsEnabled(null);
      setError(null);
      setOkMsg(
        next
          ? "New signups are ON — new users can create accounts again."
          : "New signups are OFF — no new account can be created. Existing users can still sign in.",
      );
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
      void queryClient.invalidateQueries({ queryKey: ["public-home"] });
    },
    onError: async (e) => {
      setPendingSignupsEnabled(null);
      if (/changed in another Admin tab/i.test(e.message) && await refreshSettingsVersion())
        setError(settingsConflictMsg);
      else setError(e.message);
    },
  });
  // Sign-in page games carousel picks (owner order 2026-12-02, 12 games since 2026-12-18): the 12
  // games the sign-in page shows to everyone. The picker lists
  // Playtime games from every country (Android + iOS); the price on
  // each row is the game's own feed price — never typed here. The list
  // loads on demand so opening Settings never waits on the feeds.
  const [manyWaysPicks, setManyWaysPicks] = useState<ManyWaysGame[]>([]);
  // Top sign-in games (owner order 2026-12-13): separate 3 picks for
  // the top of the sign-in page, 1st pick in the centre.
  const [topSignInPicks, setTopSignInPicks] = useState<ManyWaysGame[]>([]);
  const manyWaysCatalog = useQuery({
    queryKey: ["admin-many-ways", token],
    queryFn: () => api.adminListManyWaysGames({ adminToken: token }),
    enabled: false,
  });
  // One-time proof rewards INVITE message (owner order 2026-11-28):
  // the English text every user sees once in their notification bell
  // when they sign up / log in and still have a proof task to
  // complete. {facebook_amount} / {trustpilot_amount} in the text are
  // replaced with the rewards above when the message is sent.
  const [proofNotificationMessage, setProofNotificationMessage] = useState("");
  const [userSharePct, setUserSharePct] = useState("");
  // Click Ads (owner order 2026-12-12): gross value of ONE
  // completed click, in dollars (4 decimals in the field, stored
  // as millicents). Default $0.002 gross; the user keeps 50%
  // ($0.001).
  const [clickAdsGross, setClickAdsGross] = useState("");
  // Affiliate commission rates (owner order 2026-11-28): the first
  // rate is the inviter's % of an invitee's FIRST approved
  // withdrawal; the second is the inviter's % of every later approved
  // withdrawal, for life. The server setting keys keep their old
  // names (affiliate_earning_pct / affiliate_spending_pct) so saved
  // values keep working — only their meaning changed.
  const [affiliateFirstWithdrawalPct, setAffiliateFirstWithdrawalPct] = useState("");
  const [affiliateLifetimePct, setAffiliateLifetimePct] = useState("");
  const [theoremReachSecret, setTheoremReachSecret] = useState("");
  const [pubscaleSecretKey, setPubscaleSecretKey] = useState("");
  const [pubscalePubKey, setPubscalePubKey] = useState("");
  const [gemiadSecretKey, setGemiadSecretKey] = useState("");
  const [clearKeys, setClearKeys] = useState({ tr: false, ps: false, pub: false, gm: false });
  const [checkinGoal, setCheckinGoal] = useState("");
  const [checkinDays, setCheckinDays] = useState<string[]>(["", "", "", "", "", "", ""]);
  const [centsPerLevel, setCentsPerLevel] = useState("");
  const [titleRows, setTitleRows] = useState<
    { name: string; level: string; standardPct: string; enhancedPct: string; reward: string }[]
  >([]);
  // Social links — the full admin-managed list for the Redeem Code
  // section: each link has a name, a link, a logo image link, and a
  // show/hide switch. Saved as JSON (socialLinksJson) with the rest
  // of the settings; whatever is switched ON here is what shows in
  // the Redeem Code section for every user.
  const [socialLinks, setSocialLinks] = useState<
    { id: string; label: string; url: string; imageUrl: string; active: number }[]
  >([]);
  const [adminUsername, setAdminUsername] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  // Audit #15: changing the Admin username/password re-asks the
  // current password (server enforces it too).
  const [currentAdminPassword, setCurrentAdminPassword] = useState("");
  // Security question (fix #45): set/change/remove from here; the
  // answer is never read back (hashed on the server), and setting
  // it shows a one-time recovery code exactly once.
  const [securityQuestion, setSecurityQuestion] = useState("");
  const [securityAnswer, setSecurityAnswer] = useState("");
  // Audit #20: typing the masked answer twice (with a show toggle)
  // stops a typo from becoming the saved answer.
  const [securityAnswerConfirm, setSecurityAnswerConfirm] = useState("");
  const [showSecurityAnswer, setShowSecurityAnswer] = useState(false);
  const [securityCurrentPassword, setSecurityCurrentPassword] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);
  const [recoveryCopied, setRecoveryCopied] = useState<"idle" | "ok" | "fail">("idle");
  const [securityMsg, setSecurityMsg] = useState<string | null>(null);
  const [securityError, setSecurityError] = useState<string | null>(null);
  // TOTP 2FA (#78) card state.
  const [totpPassword, setTotpPassword] = useState("");
  const [totpSetupSecret, setTotpSetupSecret] = useState<string | null>(null);
  const [totpSetupUri, setTotpSetupUri] = useState("");
  const [totpInputCode, setTotpInputCode] = useState("");
  const [totpRecoveryCodes, setTotpRecoveryCodes] = useState<string[] | null>(null);
  const [totpMsg, setTotpMsg] = useState<string | null>(null);
  const [totpError, setTotpError] = useState<string | null>(null);
  const [loginMsg, setLoginMsg] = useState<string | null>(null);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  // Fix1031b #19: form jis settings version par khula; purani tab
  // ka save server mana kar dega (naya data nahi udega).
  const settingsVersionRef = useRef<number | undefined>(undefined);
  // Fix 33 (2026-12-19): doosri tab ne settings badal di hon to
  // ye tab phansi nahi rehti — latest version le lo, typed values
  // yahin rehte hain, owner dobara Save dabata hai.
  const refreshSettingsVersion = async (): Promise<boolean> => {
    try {
      const r = await overview.refetch();
      const v = r.data?.settings?.settingsVersion;
      if (typeof v === "number") { settingsVersionRef.current = v; return true; }
    } catch { /* message neeche */ }
    return false;
  };
  const settingsConflictMsg = "Settings were changed in another Admin tab. Your typed values are kept here — check them, then press Save again.";

  useEffect(() => {
    if (s && !hydrated) {
      settingsVersionRef.current = s.settingsVersion;
      setGoogleClientId(s.googleClientId);
      setMinWithdraw((s.minWithdrawCents / 100).toFixed(2));
      setDailyContestTotal((s.dailyContestTotalCents / 100).toFixed(2));
      setAffiliateContestTotal((s.affiliateContestTotalCents / 100).toFixed(2));
      setContestUnlockAmount((s.contestUnlockCents / 100).toFixed(2));
      setFacebookProofAmount((s.facebookProofAmountCents / 100).toFixed(2));
      setTrustpilotProofAmount((s.trustpilotProofAmountCents / 100).toFixed(2));
      setWelcomeBonusAmount((s.welcomeBonusAmountCents / 100).toFixed(2));
      setWelcomeBonusEnabled(s.welcomeBonusEnabled !== false);
      setShowSignupCount24h(s.showSignupCount24h === true);
      setManyWaysPicks(s.manyWaysGames ?? []);
      setTopSignInPicks(s.topSignInGames ?? []);
      setProofNotificationMessage(s.proofNotificationMessage);
      setUserSharePct(String(s.userSharePct));
      setClickAdsGross((s.clickAdsGrossMillicents / 100000).toFixed(4));
      setAffiliateFirstWithdrawalPct(String(s.affiliateEarningPct));
      setAffiliateLifetimePct(String(s.affiliateSpendingPct));
      setAdminUsername(s.adminUsername);
      setSecurityQuestion(s.adminSecurityQuestion ?? "");
      setCheckinGoal((s.checkinGoalCents / 100).toFixed(2));
      setCheckinDays(s.checkinRewardsCents.map((c) => (c / 100).toFixed(2)));
      setCentsPerLevel((s.levelCentsPerLevel / 100).toFixed(2));
      setTitleRows(
        s.levelTitles.map((t) => ({
          name: t.name,
          level: String(t.level),
          standardPct: String(t.standardPct),
          enhancedPct: String(t.enhancedPct),
          reward: (t.rewardCents / 100).toFixed(2),
        })),
      );
      setSocialLinks(s.socialLinksList ?? []);
      setHydrated(true);
    }
  }, [s, hydrated]);

  const save = useMutation({
    mutationFn: async () => {
      const minWithdrawCents = toCents(minWithdraw);
      if (minWithdrawCents === null)
        throw new Error("Minimum withdrawal must be a valid dollar amount.");
      // Daily Contest: total prize pool paid out every day (0 = no prizes).
      const dailyContestTotalCents = toCents(dailyContestTotal);
      if (dailyContestTotalCents === null)
        throw new Error("Daily Contest total must be a valid dollar amount (0 = no contest prizes).");
      // Affiliate Contest: total prize pool paid out every week (0 = no prizes).
      const affiliateContestTotalCents = toCents(affiliateContestTotal);
      if (affiliateContestTotalCents === null)
        throw new Error("Affiliate Contest total must be a valid dollar amount (0 = no contest prizes).");
      // Contest unlock gate: the lifetime earnings that unlock the
      // Daily + Affiliate contests. Must be above $0 — the owner
      // ordered no zero/disable for this gate.
      const contestUnlockCents = toCents(contestUnlockAmount);
      if (contestUnlockCents === null || contestUnlockCents < 1)
        throw new Error("The contest unlock amount must be a valid amount above $0.");
      // One-time proof rewards: what Approve pays for each task.
      const facebookProofAmountCents = toCents(facebookProofAmount);
      if (facebookProofAmountCents === null)
        throw new Error("Facebook follow reward must be a valid dollar amount (0 = no reward).");
      const trustpilotProofAmountCents = toCents(trustpilotProofAmount);
      if (trustpilotProofAmountCents === null)
        throw new Error("Trustpilot review reward must be a valid dollar amount (0 = no reward).");
      // One-time welcome bonus for NEW users: what clicking Continue
      // on the welcome popup pays. Must be above $0 — a $0 "bonus"
      // would show a $0.00 popup.
      const welcomeBonusAmountCents = toCents(welcomeBonusAmount);
      if (welcomeBonusAmountCents === null || welcomeBonusAmountCents < 1)
        throw new Error("The welcome bonus must be a valid amount above $0.");
      // Proof tasks invite message: the English description line sent
      // once to every user in their notification bell. It MAY be
      // empty (fix round 2, 2026-11-29): empty means the notification
      // is the title alone ("Two quick tasks — earn $0.20") with no
      // description line, which is what the owner wants.
      const pct = (raw: string, label: string) => {
        const n = Number.parseInt(raw, 10);
        if (!Number.isFinite(n) || n < 0 || n > 100)
          throw new Error(`${label} must be between 0 and 100.`);
        return n;
      };
      // Click Ads: gross value of one completed click. 0 =
      // Click Ads pays nothing.
      const clickAdsGrossMillicents = toMillicents(clickAdsGross);
      if (clickAdsGrossMillicents === null)
        throw new Error("Click Ads gross per click must be a valid dollar amount (0 = Click Ads pays nothing).");
      // Weekly check-in: daily goal + the 7 day amounts (Mon..Sun).
      const checkinGoalCents = toCents(checkinGoal);
      if (checkinGoalCents === null || checkinGoalCents < 1)
        throw new Error("The check-in daily goal must be a valid amount above $0.");
      const checkinRewardsCents = checkinDays.map((d) => toCents(d));
      if (checkinRewardsCents.some((c) => c === null))
        throw new Error("Every check-in day amount (Monday to Sunday) must be a valid dollar amount.");
      // Levels: earnings per level + the title table.
      const levelCentsPerLevel = toCents(centsPerLevel);
      if (levelCentsPerLevel === null || levelCentsPerLevel < 1)
        throw new Error("Earnings per level must be a valid amount above $0.");
      if (titleRows.length === 0)
        throw new Error("Keep at least one title in the Levels table.");
      const levelTitles = titleRows.map((t, i) => {
        const level = Number.parseInt(t.level, 10);
        if (!t.name.trim())
          throw new Error(`Title ${i + 1}: give it a name.`);
        if (!Number.isFinite(level) || level < 1)
          throw new Error(`Title "${t.name}": its level must be a whole number above 0.`);
        const rewardCents = toCents(t.reward);
        if (rewardCents === null || rewardCents < 0)
          throw new Error(`Title "${t.name}": its one-time reward must be a valid dollar amount (0 = no reward).`);
        return {
          name: t.name.trim(),
          level,
          standardPct: pct(t.standardPct, `Title "${t.name}" standard bonus`),
          enhancedPct: pct(t.enhancedPct, `Title "${t.name}" enhanced bonus`),
          rewardCents,
        };
      });
      for (let i = 1; i < levelTitles.length; i++) {
        if ((levelTitles[i]?.level ?? 0) <= (levelTitles[i - 1]?.level ?? 0))
          throw new Error("Title levels must increase from one title to the next.");
      }
      // Social links: every row needs a name; a link or image link,
      // when set, must start with https://. The whole list is saved
      // as JSON — the server validates it again before storing.
      const cleanSocialLinks = socialLinks.map((l) => ({
        id: l.id,
        label: l.label.trim(),
        url: l.url.trim(),
        imageUrl: l.imageUrl.trim(),
        active: l.active === 1 ? 1 : 0,
      }));
      for (const l of cleanSocialLinks) {
        if (!l.label)
          throw new Error("Every social link needs a name.");
        if (
          l.url !== "" &&
          !l.url.startsWith("http://") &&
          !l.url.startsWith("https://")
        )
          throw new Error(`"${l.label}": the link must start with https://.`);
        if (
          l.imageUrl !== "" &&
          !l.imageUrl.startsWith("http://") &&
          !l.imageUrl.startsWith("https://")
        )
          throw new Error(`"${l.label}": the image link must start with https://.`);
      }
      if (
        (adminPassword !== "" ||
          (adminUsername.trim() !== "" &&
            adminUsername.trim() !== (s?.adminUsername ?? ""))) &&
        currentAdminPassword === ""
      )
        throw new Error(
          "Type your current admin password to change the admin username or password.",
        );
      for (const [label, v] of [["TheoremReach secret key", theoremReachSecret], ["PubScale S2S secret key", pubscaleSecretKey], ["PubScale Pub-Key", pubscalePubKey], ["GemiAd secret key", gemiadSecretKey]] as const)
        if (v.trim() && v.trim().length < 8)
          throw new Error(`The ${label} must be at least 8 characters.`);
      if (minWithdrawCents < 1)
        throw new Error("Minimum withdrawal must be above $0.");
      // Retest #47: money changes need an explicit confirm listing
      // old -> new, so a typo (extra zero) cannot save silently.
      // The server refuses changed money without this confirmation.
      const moneyChanges: string[] = [];
      if (s) {
        const cents = (label: string, next: number, cur: number) => {
          if (next !== cur)
            moneyChanges.push(`${label}: $${(cur / 100).toFixed(2)} -> $${(next / 100).toFixed(2)}`);
        };
        const pctChange = (label: string, next: number, cur: number) => {
          if (next !== cur) moneyChanges.push(`${label}: ${cur}% -> ${next}%`);
        };
        cents("Minimum withdrawal", minWithdrawCents, s.minWithdrawCents);
        cents("Daily Contest pool", dailyContestTotalCents, s.dailyContestTotalCents);
        cents("Affiliate Contest pool", affiliateContestTotalCents, s.affiliateContestTotalCents);
        cents("Contest unlock", contestUnlockCents, s.contestUnlockCents);
        cents("Facebook proof reward", facebookProofAmountCents, s.facebookProofAmountCents);
        cents("Trustpilot proof reward", trustpilotProofAmountCents, s.trustpilotProofAmountCents);
        cents("Welcome bonus", welcomeBonusAmountCents, s.welcomeBonusAmountCents);
        pctChange("User share", pct(userSharePct, "User share"), s.userSharePct);
        pctChange("First withdrawal commission", pct(affiliateFirstWithdrawalPct, "First withdrawal commission"), s.affiliateEarningPct);
        pctChange("Lifetime commission", pct(affiliateLifetimePct, "Lifetime withdrawal commission"), s.affiliateSpendingPct);
        if (clickAdsGrossMillicents !== s.clickAdsGrossMillicents)
          moneyChanges.push(`Click Ads gross: $${(s.clickAdsGrossMillicents / 100000).toFixed(4)} -> $${(clickAdsGrossMillicents / 100000).toFixed(4)}`);
        cents("Check-in daily goal", checkinGoalCents, s.checkinGoalCents);
        if ((checkinRewardsCents as number[]).join(",") !== s.checkinRewardsCents.join(","))
          moneyChanges.push("Check-in day rewards changed");
        cents("Earnings per level", levelCentsPerLevel, s.levelCentsPerLevel);
        if (JSON.stringify(levelTitles) !== JSON.stringify(s.levelTitles))
          moneyChanges.push("Level titles/rewards changed");
      }
      if (
        moneyChanges.length > 0 &&
        !window.confirm(
          `Money settings will change:\n\n${moneyChanges.join("\n")}\n\nSave these changes?`,
        )
      )
        throw new Error("Save cancelled — money settings were not changed.");
      return api.adminUpdateSettings({
        expectedSettingsVersion: settingsVersionRef.current,
        confirmMoneyChanges: moneyChanges.length > 0 || undefined,
        adminToken: token,
        googleClientId: googleClientId.trim(),
        minWithdrawCents,
        dailyContestTotalCents,
        affiliateContestTotalCents,
        contestUnlockCents,
        facebookProofAmountCents,
        trustpilotProofAmountCents,
        welcomeBonusAmountCents,
        welcomeBonusEnabled,
        showSignupCount24h,
        manyWaysGames: manyWaysPicks,
        topSignInGames: topSignInPicks,
        proofNotificationMessage: proofNotificationMessage.trim(),
        userSharePct: pct(userSharePct, "User share"),
        clickAdsGrossMillicents,
        affiliateEarningPct: pct(affiliateFirstWithdrawalPct, "First withdrawal commission"),
        affiliateSpendingPct: pct(affiliateLifetimePct, "Lifetime withdrawal commission"),
        theoremReachSecret: theoremReachSecret.trim() === "" ? undefined : theoremReachSecret.trim(),
        pubscaleSecretKey: pubscaleSecretKey.trim() === "" ? undefined : pubscaleSecretKey.trim(),
        pubscalePubKey: pubscalePubKey.trim() === "" ? undefined : pubscalePubKey.trim(),
        gemiadSecretKey: gemiadSecretKey.trim() === "" ? undefined : gemiadSecretKey.trim(),
        clearTheoremReachSecret: clearKeys.tr || undefined,
        clearPubscaleSecretKey: clearKeys.ps || undefined,
        clearPubscalePubKey: clearKeys.pub || undefined,
        clearGemiadSecretKey: clearKeys.gm || undefined,
        checkinGoalCents,
        checkinRewardsCents: checkinRewardsCents as number[],
        levelCentsPerLevel,
        levelTitles,
        socialLinksJson: JSON.stringify(cleanSocialLinks),
        adminUsername: adminUsername.trim() || undefined,
        adminPassword: adminPassword === "" ? undefined : adminPassword,
        currentAdminPassword:
          currentAdminPassword === "" ? undefined : currentAdminPassword,
      });
    },
    onSuccess: (d) => {
      settingsVersionRef.current = d.settingsVersion;
      setOkMsg("Settings saved — they apply across the whole site right away.");
      setTheoremReachSecret("");
      setPubscaleSecretKey("");
      setPubscalePubKey("");
      setGemiadSecretKey("");
      setClearKeys({ tr: false, ps: false, pub: false, gm: false });
      setAdminPassword("");
      setCurrentAdminPassword("");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
      void queryClient.invalidateQueries({ queryKey: ["public-home"] });
    },
    onError: async (e) => {
      if (/changed in another Admin tab/i.test(e.message) && await refreshSettingsVersion())
        setError(settingsConflictMsg);
      else setError(e.message);
    },
  });

  // Dedicated save for the Admin login section ONLY: writes the new
  // username/password to the server settings, where adminLogin checks
  // them — so after saving, the old credentials stop working and the
  // next admin login works only with the new ones. The current admin
  // session stays signed in.
  const saveLogin = useMutation({
    mutationFn: async () => {
      const u = adminUsername.trim();
      if (u.length < 3)
        throw new Error("Admin username must be at least 3 characters.");
      if (adminPassword !== "" && adminPassword.length < 8)
        throw new Error(
          "New admin password must be at least 8 characters — or leave it blank to keep the current password.",
        );
      if (
        (adminPassword !== "" || u !== (s?.adminUsername ?? "")) &&
        currentAdminPassword === ""
      )
        throw new Error(
          "Type your current admin password to change the admin username or password.",
        );
      return api.adminUpdateSettings({
        expectedSettingsVersion: settingsVersionRef.current,
        adminToken: token,
        adminUsername: u,
        adminPassword: adminPassword === "" ? undefined : adminPassword,
        currentAdminPassword:
          currentAdminPassword === "" ? undefined : currentAdminPassword,
      });
    },
    onSuccess: (d) => {
      settingsVersionRef.current = d.settingsVersion;
      setLoginError(null);
      setLoginMsg(
        "Admin login saved on the server. Next time, sign in with the new username and password — the old ones no longer work.",
      );
      setAdminPassword("");
      setCurrentAdminPassword("");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
    onError: async (e) => {
      setLoginMsg(null);
      if (/changed in another Admin tab/i.test(e.message) && await refreshSettingsVersion())
        setLoginError(settingsConflictMsg);
      else setLoginError(e.message);
    },
  });

  // Security question set/change/remove (fix #45): dedicated
  // actions, current password re-asked on the server. Setting it
  // returns the one-time recovery code, shown here exactly once.
  const saveSecurityQuestion = useMutation({
    mutationFn: async () => {
      if (securityQuestion.trim().length < 5)
        throw new Error("Write your security question first (at least 5 characters).");
      if (securityAnswer.trim().length < 4)
        throw new Error("The answer must be at least 4 characters.");
      const normalizeAnswer = (v: string) =>
        v.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
      if (normalizeAnswer(securityAnswer) !== normalizeAnswer(securityAnswerConfirm))
        throw new Error("The two answers do not match — type the same answer in both boxes.");
      if (!securityCurrentPassword)
        throw new Error("Type your current admin password to save the security question.");
      return api.adminSetSecurityQuestion({
        adminToken: token,
        currentPassword: securityCurrentPassword,
        question: securityQuestion.trim(),
        answer: securityAnswer,
      });
    },
    onSuccess: (r) => {
      setSecurityError(null);
      setRecoveryCode(r.recoveryCode);
      setRecoveryCopied("idle");
      setSecurityMsg(
        "Security question saved. Next sign-in asks it after your password. Save the recovery code below somewhere safe — it is shown only once.",
      );
      setSecurityAnswer("");
      setSecurityAnswerConfirm("");
      setShowSecurityAnswer(false);
      setSecurityCurrentPassword("");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
    onError: (e) => {
      setSecurityMsg(null);
      setSecurityError(e.message);
    },
  });

  const totpBegin = useMutation({
    mutationFn: async () => {
      if (!totpPassword) throw new Error("Type your current admin password first.");
      return api.adminBeginTotpSetup({ adminToken: token, currentPassword: totpPassword });
    },
    onSuccess: (r) => { setTotpError(null); setTotpSetupSecret(r.secret); setTotpSetupUri(r.otpauthUri);
      setTotpMsg("Add this secret to your authenticator app (Google Authenticator / Authy), then enter the 6-digit code it shows."); },
    onError: (e) => { setTotpMsg(null); setTotpError(e.message); },
  });
  const totpConfirm = useMutation({
    mutationFn: async () => api.adminConfirmTotpSetup({ adminToken: token, code: totpInputCode.trim() }),
    onSuccess: (r) => { setTotpError(null); setTotpRecoveryCodes(r.recoveryCodes);
      setTotpSetupSecret(null); setTotpInputCode(""); setTotpPassword("");
      setTotpMsg("Two-factor is ON. Save the recovery codes below — shown only once. Other Admin sessions were signed out.");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] }); },
    onError: (e) => { setTotpMsg(null); setTotpError(e.message); },
  });
  const totpStepUp = useMutation({
    mutationFn: async () => api.adminStepUpVerify({ adminToken: token, code: totpInputCode.trim() }),
    onSuccess: () => { setTotpError(null); setTotpInputCode("");
      setTotpMsg("Verified. Sensitive actions are unlocked for this sign-in session."); },
    onError: (e) => { setTotpMsg(null); setTotpError(e.message); },
  });
  const totpRegen = useMutation({
    mutationFn: async () => {
      if (!totpPassword) throw new Error("Type your current admin password first.");
      return api.adminRegenerateTotpRecovery({ adminToken: token, currentPassword: totpPassword, code: totpInputCode.trim() });
    },
    onSuccess: (r) => { setTotpError(null); setTotpRecoveryCodes(r.recoveryCodes); setTotpInputCode(""); setTotpPassword("");
      setTotpMsg("New recovery codes — old ones no longer work. Save them now, shown only once."); },
    onError: (e) => { setTotpMsg(null); setTotpError(e.message); },
  });
  const totpDisable = useMutation({
    mutationFn: async () => {
      if (!totpPassword) throw new Error("Type your current admin password first.");
      if (!window.confirm("Turn OFF two-factor authentication?")) throw new Error("Cancelled.");
      return api.adminDisableTotp({ adminToken: token, currentPassword: totpPassword, code: totpInputCode.trim() });
    },
    onSuccess: () => { setTotpError(null); setTotpInputCode(""); setTotpPassword(""); setTotpRecoveryCodes(null);
      setTotpMsg("Two-factor is OFF.");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] }); },
    onError: (e) => { if (e.message !== "Cancelled.") { setTotpMsg(null); setTotpError(e.message); } },
  });
  const removeSecurityQuestion = useMutation({
    mutationFn: async () => {
      if (!securityCurrentPassword)
        throw new Error("Type your current admin password to remove the security question.");
      return api.adminRemoveSecurityQuestion({
        adminToken: token,
        currentPassword: securityCurrentPassword,
      });
    },
    onSuccess: () => {
      setSecurityError(null);
      setRecoveryCode(null);
      setRecoveryCopied("idle");
      setSecurityQuestion("");
      setSecurityAnswer("");
      setSecurityAnswerConfirm("");
      setShowSecurityAnswer(false);
      setSecurityCurrentPassword("");
      setSecurityMsg("Security question removed. Sign-in is username + password only again.");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
    onError: (e) => {
      setSecurityMsg(null);
      setSecurityError(e.message);
    },
  });

  const fieldCls =
    "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]";

  if (overview.isPending) return <p className="text-sm text-[var(--dim)]">Loading…</p>;

  return (
    <div>
      <Gate id="admin.settings.title" group="Admin Panel — Settings" label="Settings title"><h1 className="font-display text-2xl font-bold">Settings</h1></Gate>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {okMsg && (
        <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{okMsg}</p>
      )}
      <Gate id="admin.settings.route-words" group="Admin Panel — Settings" label="Route words box">
      <div className="mt-5">
        <div id="set-route-words"><RouteWordsCard token={token} /></div>
      </div>
      </Gate>
      <Gate id="admin.settings.health-link" group="Admin Panel — Settings" label="Health link box">
      <div className="mt-5">
        <HealthLinkCard token={token} />
      </div>
      </Gate>
      <form
        className="mt-5 space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          setOkMsg(null);
          save.mutate();
        }}
      >
        <Gate id="admin.settings.google-sign-in" group="Admin Panel — Settings" label="Google sign-in group">
        <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
          <h2 className="font-display text-lg font-semibold">Google sign-in</h2>
          <div className="mt-3">
            <label htmlFor="set-gcid" className="text-sm font-normal">Google OAuth Client ID</label>
            <input id="set-gcid" {...FIELDS.adminUpdateSettings.googleClientId} value={googleClientId} onChange={(e) => setGoogleClientId(e.target.value)} className={fieldCls} />
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              Project TapOne (tapone-515305). Sign-in verifies against this ID, and Google
              only allows it from web addresses approved in Google Cloud Console.
            </p>
            <div className="mt-3 rounded-xl bg-[var(--surface-2)] p-3 ring-1 ring-[var(--border)]">
              <p className="text-xs font-normal">
                This version's address — add it in Google Cloud Console → Credentials → the
                TapOne OAuth client, or Google refuses sign-in here:
              </p>
              <p className="mt-2 text-xs text-[var(--dim)]">Authorized JavaScript origins:</p>
              <p className="mt-0.5 select-all break-all font-mono text-xs">{getSiteOrigin()}</p>
              <p className="mt-2 text-xs text-[var(--dim)]">Authorized redirect URIs (for the full-page sign-in):</p>
              <p className="mt-0.5 select-all break-all font-mono text-xs">{getGoogleRedirectUri()}</p>
              <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                https://tapone.store is already approved. The test version runs on the
                address above, so its Google button stays empty until this address is
                added too. While the OAuth app is in Testing mode, the Google account
                must also be listed under Test users in the consent screen.
              </p>
            </div>
          </div>
        </section>
        </Gate>

        <Gate id="admin.settings.social-links" group="Admin Panel — Settings" label="Social links group">
        <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
          <h2 id="set-social-links" className="font-display text-lg font-semibold">Social links — shown in the Redeem Code section</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            Add a link, remove one, or switch one on or off — only the
            links switched ON show in the Redeem Code section, each with
            its logo image. The public footer still lists every link that
            has a URL, as before. Press “Save settings” at the bottom to
            save the whole list.
          </p>
          <div className="mt-3 space-y-3">
            {socialLinks.map((l, i) => (
              <div
                key={l.id}
                className="rounded-2xl bg-[var(--surface-2)] p-4 ring-1 ring-[var(--border)]"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor={`set-social-name-${i}`} className="text-sm font-normal">Name</label>
                    <input
                      id={`set-social-name-${i}`}
                      value={l.label}
                      onChange={(e) =>
                        setSocialLinks((prev) =>
                          prev.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)),
                        )
                      }
                      placeholder="e.g. Facebook"
                      className={fieldCls}
                    />
                  </div>
                  <div>
                    <label htmlFor={`set-social-url-${i}`} className="text-sm font-normal">Link</label>
                    <input
                      id={`set-social-url-${i}`}
                      value={l.url}
                      onChange={(e) =>
                        setSocialLinks((prev) =>
                          prev.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)),
                        )
                      }
                      placeholder="https://… your page"
                      inputMode="url"
                      className={fieldCls}
                    />
                  </div>
                  <div>
                    <label htmlFor={`set-social-img-${i}`} className="text-sm font-normal">Image link (logo)</label>
                    <input
                      id={`set-social-img-${i}`}
                      value={l.imageUrl}
                      onChange={(e) =>
                        setSocialLinks((prev) =>
                          prev.map((x, j) => (j === i ? { ...x, imageUrl: e.target.value } : x)),
                        )
                      }
                      placeholder="https://… logo image"
                      inputMode="url"
                      className={fieldCls}
                    />
                  </div>
                  <div className="flex items-end justify-between gap-3 pb-1">
                    <label className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                      <input
                        type="checkbox"
                        checked={l.active === 1}
                        onChange={(e) =>
                          setSocialLinks((prev) =>
                            prev.map((x, j) =>
                              j === i ? { ...x, active: e.target.checked ? 1 : 0 } : x,
                            ),
                          )
                        }
                        className="h-6 w-6 accent-[var(--brand)]"
                      />
                      Show in Redeem Code
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setSocialLinks((prev) => prev.filter((_, j) => j !== i))
                      }
                      className="rounded-full bg-red-500/10 px-4 py-2 text-xs font-semibold text-red-600 transition hover:bg-red-500/20 dark:text-red-400"
                    >
                      Remove
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() =>
              setSocialLinks((prev) => [
                ...prev,
                {
                  id: `custom-${Date.now().toString(36)}`,
                  label: "",
                  url: "",
                  imageUrl: "",
                  active: 1,
                },
              ])
            }
            className="mt-3 rounded-full bg-[var(--surface-2)] px-5 py-2.5 text-sm font-semibold ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
          >
            + Add a link
          </button>
        </section>
        </Gate>

        <Gate id="admin.settings.money" group="Admin Panel — Settings" label="Money group">
        <section id="set-money" className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
          <h2 className="font-display text-lg font-semibold">Money</h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="set-min" className="text-sm font-normal">Minimum withdrawal ($)</label>
              <input id="set-min" value={minWithdraw} onChange={(e) => setMinWithdraw(e.target.value)} inputMode="decimal" className={fieldCls} />
            </div>
            <div>
              <label htmlFor="set-contest" className="text-sm font-normal">Daily Contest total prize per day ($)</label>
              <input id="set-contest" value={dailyContestTotal} onChange={(e) => setDailyContestTotal(e.target.value)} inputMode="decimal" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                Top 30 by each day&apos;s earnings share this pool; prizes are paid in full at midnight UTC. The ladder
                rescales to this total and always pays exactly this much per day.
                {(() => {
                  const total = toCents(dailyContestTotal);
                  if (total === null) return "";
                  const ladder = dailyContestLadderPreview(total);
                  return ` Top 3 win ${fmt(ladder[0] ?? 0)} / ${fmt(ladder[1] ?? 0)} / ${fmt(ladder[2] ?? 0)}.`;
                })()}
              </p>
            </div>
            <div>
              <label htmlFor="set-affiliate-contest" className="text-sm font-normal">Affiliate Contest total prize per week ($)</label>
              <input id="set-affiliate-contest" value={affiliateContestTotal} onChange={(e) => setAffiliateContestTotal(e.target.value)} inputMode="decimal" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                Top 30 by valid invites each week share this pool; prizes are paid in full on Monday 00:00 UTC. The
                ladder rescales to this total and always pays exactly this much per week.
                {(() => {
                  const total = toCents(affiliateContestTotal);
                  if (total === null) return "";
                  const ladder = affiliateContestLadderPreview(total);
                  return ` Top 3 win ${fmt(ladder[0] ?? 0)} / ${fmt(ladder[1] ?? 0)} / ${fmt(ladder[2] ?? 0)}.`;
                })()}
              </p>
            </div>
            <div id="set-contest-unlock">
              <label htmlFor="set-contest-unlock-amount" className="text-sm font-normal">Contest unlock amount ($)</label>
              <input id="set-contest-unlock-amount" value={contestUnlockAmount} onChange={(e) => setContestUnlockAmount(e.target.value)} inputMode="decimal" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                Lifetime earnings a user must reach before the Daily Contest and the Affiliate Contest unlock for
                them. One amount for both contests. Users who already unlocked stay unlocked even if you raise it
                later. Must be above $0 — there is no way to turn this gate off.
              </p>
            </div>
            <div>
              <label htmlFor="set-fb-proof" className="text-sm font-normal">Facebook follow reward ($)</label>
              <input id="set-fb-proof" value={facebookProofAmount} onChange={(e) => setFacebookProofAmount(e.target.value)} inputMode="decimal" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                Paid in full when you Approve a Facebook follow proof. Applies to future Approves.
              </p>
            </div>
            <div>
              <label htmlFor="set-tp-proof" className="text-sm font-normal">Trustpilot review reward ($)</label>
              <input id="set-tp-proof" value={trustpilotProofAmount} onChange={(e) => setTrustpilotProofAmount(e.target.value)} inputMode="decimal" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                Paid in full when you Approve a Trustpilot review proof. Applies to future Approves.
              </p>
            </div>
            <div>
              <label htmlFor="set-proof-msg" className="text-sm font-normal">Proof tasks invite message (English)</label>
              <textarea
                id="set-proof-msg"
                value={proofNotificationMessage}
                onChange={(e) => setProofNotificationMessage(e.target.value)}
                rows={4}
                className={fieldCls}
              />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                The description line under the title "Two quick tasks — earn $0.20". Leave it empty to send
                only the title, with no description line. Sent once to every user in their notification bell
                when they sign up or log in and still have a proof task to complete. Write
                {"{facebook_amount}"}, {"{trustpilot_amount}"} or {"{total_amount}"} in the text — they are
                replaced with the rewards above, so the message stays true when you change an amount. Editing
                this sends the new message once to users who still have a task left; users who already saw this
                version, or finished both tasks, do not get it again.
              </p>
            </div>
            <div>
              <label htmlFor="set-checkin-goal" className="text-sm font-normal">Check-in daily goal ($)</label>
              <input id="set-checkin-goal" value={checkinGoal} onChange={(e) => setCheckinGoal(e.target.value)} inputMode="decimal" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                A check-in day completes automatically when the user earns
                this much that day (offers, surveys or invite commissions).
              </p>
            </div>

            <div>
              <label htmlFor="set-share" className="text-sm font-normal">User share of payouts (%)</label>
              <input id="set-share" {...FIELDS.adminUpdateSettings.userSharePct} value={userSharePct} onChange={(e) => setUserSharePct(e.target.value)} inputMode="numeric" className={fieldCls} />
            </div>
            <div>
              <label htmlFor="set-click-ads" className="text-sm font-normal">Click Ads gross per click ($)</label>
              <input id="set-click-ads" value={clickAdsGross} onChange={(e) => setClickAdsGross(e.target.value)} inputMode="decimal" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                What ONE completed click is worth in total. The user keeps 50% ($0.001 at the $0.002
                default), must stay on the ad for 10 seconds, and at most 20 completed clicks per IP per
                hour count. Clicks add up in thousandths of a cent; whole cents reach the balance once
                they total $0.01. 0 = Click Ads pays nothing.
              </p>
            </div>
            <div>
              <label htmlFor="set-aep" className="text-sm font-normal">First withdrawal commission (%)</label>
              <input id="set-aep" {...FIELDS.adminUpdateSettings.affiliateEarningPct} value={affiliateFirstWithdrawalPct} onChange={(e) => setAffiliateFirstWithdrawalPct(e.target.value)} inputMode="numeric" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                What the inviter earns from an invitee&apos;s first approved withdrawal.
              </p>
            </div>
            <div>
              <label htmlFor="set-asp" className="text-sm font-normal">Lifetime withdrawal commission (%)</label>
              <input id="set-asp" {...FIELDS.adminUpdateSettings.affiliateSpendingPct} value={affiliateLifetimePct} onChange={(e) => setAffiliateLifetimePct(e.target.value)} inputMode="numeric" className={fieldCls} />
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                What the inviter earns from every later approved withdrawal, for life.
              </p>
            </div>
          </div>
          <div className="mt-5 border-t border-[var(--border)] pt-4">
            <p className="text-sm font-normal">Weekly check-in — each day's bonus ($)</p>
            <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
              Each calendar day pays its own amount when the user reaches the
              daily goal above; the bonus is credited at that moment. A missed
              day loses only that day — the next day still pays its own full
              amount. Week total:{" "}
              <strong className="text-[var(--text)]">
                $
                {checkinDays
                  .reduce((sum, d) => sum + (Number.parseFloat(d) || 0), 0)
                  .toFixed(2)}
              </strong>
            </p>
            <div className="mt-3 grid grid-cols-4 gap-3 sm:grid-cols-7">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((day, i) => (
                <div key={day}>
                  <label htmlFor={`set-checkin-${i}`} className="text-sm font-normal">{day}</label>
                  <input
                    id={`set-checkin-${i}`}
                    value={checkinDays[i] ?? ""}
                    onChange={(e) =>
                      setCheckinDays((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))
                    }
                    inputMode="decimal"
                    className={fieldCls}
                  />
                </div>
              ))}
            </div>
          </div>
        </section>
        </Gate>

        {/* New signups emergency switch (owner fix #41): one tap,
            saved immediately — it does NOT wait for "Save settings"
            at the bottom. OFF stops new Google/email accounts and
            unverified activations; existing users sign in as usual. */}
        <Gate id="admin.settings.new-signups" group="Admin Panel — Settings" label="New signups group">
        <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="New signups">
          <h2 className="font-display text-lg font-semibold">New signups</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            Emergency switch. OFF stops every new account at once — Google
            sign-up, email sign-up and email code activation. People who
            already have an account keep signing in exactly as before.
            This switch saves immediately when you tap it.
          </p>
          <div className={`mt-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-2xl px-4 py-3 ring-1 ${signupsEnabled ? "bg-[var(--surface-2)] ring-[var(--border)]" : "bg-red-50 ring-red-200 dark:bg-red-950/40 dark:ring-red-900"}`}>
            <label htmlFor="set-signups-enabled" className="flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap text-sm font-semibold">
              <input
                id="set-signups-enabled"
                type="checkbox"
                checked={signupsEnabled}
                disabled={saveSignupsToggle.isPending}
                onChange={(e) => {
                  setPendingSignupsEnabled(e.target.checked);
                  saveSignupsToggle.mutate(e.target.checked);
                }}
                className="h-6 w-6 accent-[var(--brand)]"
              />
              New signups {signupsEnabled ? "ON" : "OFF"}
            </label>
            <span className="shrink-0 text-xs text-[var(--dim)]">
              {saveSignupsToggle.isPending
                ? "Saving…"
                : signupsEnabled
                  ? "New users can create accounts."
                  : "No new account can be created."}
            </span>
          </div>
        </section>
        </Gate>

        {/* Welcome bonus — SEPARATE section (owner order 2026-12-02,
            corrected 2026-12-02): the one-time popup every NEW user
            gets right after signup + login. The toggle is the
            owner's own switch — OFF means no new user sees the popup
            at all and no bonus can be claimed; ON means it works as
            specified. The amount is what clicking Continue pays.
            Both save with the rest of Settings below. */}
        <Gate id="admin.settings.welcome-bonus" group="Admin Panel — Settings" label="Welcome bonus group">
        <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="Welcome bonus">
          <h2 className="font-display text-lg font-semibold">Welcome bonus</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            One-time popup for every NEW user right after signup + login. The user clicks Continue and the amount
            below is added to their balance only — never to contests or check-in. If they leave without clicking
            Continue, the popup comes back on every return until they do. After claiming, it never shows again.
            Old users never get it.
          </p>
          <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]">
            <label htmlFor="set-welcome-bonus-enabled" className="flex cursor-pointer items-center gap-2 text-sm font-normal">
              <input
                id="set-welcome-bonus-enabled"
                type="checkbox"
                checked={welcomeBonusEnabled}
                onChange={(e) => setWelcomeBonusEnabled(e.target.checked)}
                className="h-6 w-6 accent-[var(--brand)]"
              />
              Welcome bonus {welcomeBonusEnabled ? "ON" : "OFF"}
            </label>
            <span className="shrink-0 text-xs text-[var(--dim)]">
              {welcomeBonusEnabled
                ? "New users see the popup."
                : "No new user sees the popup at all."}
            </span>
          </div>
          <div className="mt-4 max-w-xs">
            <label htmlFor="set-welcome-bonus" className="text-sm font-normal">Welcome bonus for new users ($)</label>
            <input id="set-welcome-bonus" value={welcomeBonusAmount} onChange={(e) => setWelcomeBonusAmount(e.target.value)} inputMode="decimal" className={fieldCls} />
            <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
              Default $0.50. Applies to bonuses still waiting — a bonus already paid never changes.
            </p>
          </div>
        </section>
        </Gate>

        {/* "Sign ups in the last 24 hours" line on the sign-in card
            (owner order 2026-12-02): the card shows the REAL number
            of verified signups in the last 24 hours, below the
            buttons — "{N} sign ups in the last 24 hours". The count
            is exact, recomputed on every page load; an email signup
            that never entered its code is NOT a user and never counts.
            OFF (default) means the line shows nowhere at all. Saves
            with the rest of Settings below. */}
        <Gate id="admin.settings.signups-24h" group="Admin Panel — Settings" label="Sign ups in last 24 hours group">
        <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6" aria-label="Sign ups in the last 24 hours">
          <h2 className="font-display text-lg font-semibold">Sign ups in the last 24 hours</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            Shows the real number of verified signups in the last 24 hours on the sign-in card, below the buttons.
            The count is exact — never rounded up, never with a "+" — and it is recomputed from the database on every
            page load. When this is OFF, nothing about the count shows anywhere on the sign-in page.
          </p>
          <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]">
            <label htmlFor="set-signup-count-24h" className="flex cursor-pointer items-center gap-2 text-sm font-normal">
              <input
                id="set-signup-count-24h"
                type="checkbox"
                checked={showSignupCount24h}
                onChange={(e) => setShowSignupCount24h(e.target.checked)}
                className="h-6 w-6 accent-[var(--brand)]"
              />
              Sign ups line {showSignupCount24h ? "ON" : "OFF"}
            </label>
            <span className="shrink-0 text-xs text-[var(--dim)]">
              {showSignupCount24h
                ? "The card shows the real 24-hour count."
                : "Nothing shows on the sign-in card."}
            </span>
          </div>
        </section>
        </Gate>

        {/* Top sign-in games + carousel games (owner order
            2026-12-13): two SEPARATE Admin pickers. The top 3 big
            games are chosen on their own (1st pick = centre card);
            the 12 carousel games below are unchanged. Changing one
            list never changes the other. Prices come from each
            game's own feed data — never typed. Saves with the rest
            of Settings below. */}
        <Gate id="admin.settings.top-games" group="Admin Panel — Settings" label="Top sign-in games picker">
        <GamePickerSection
          id="set-top-games"
          title="Top sign-in games (3)"
          description="Pick any 3 games for the top of the sign-in page, in your own choice — separate from the 12 carousel games below. The 1st game you pick shows in the centre (bigger), the 2nd on the left and the 3rd on the right. If you pick none here, the first 3 carousel games show at the top. Saves with the rest of Settings below."
          max={3}
          picks={topSignInPicks}
          setPicks={setTopSignInPicks}
          catalog={manyWaysCatalog.data}
          onLoadCatalog={() => void manyWaysCatalog.refetch()}
          positionLabels={["Centre", "Left", "Right"]}
        />
        </Gate>

        <Gate id="admin.settings.carousel-games" group="Admin Panel — Settings" label="Sign-in page games picker">
        <GamePickerSection
          id="set-many-ways"
          title="Sign-in page games"
          description="Pick any 12 games for the carousel on the sign-in page. The list covers every country (Android + iOS) — the price on each row is that game's own price, and the country next to it is where that price comes from. The 12 you pick show to everyone. If you pick fewer, the rest fill automatically from the games catalogue. New games appear here automatically. Saves with the rest of Settings below."
          max={12}
          picks={manyWaysPicks}
          setPicks={setManyWaysPicks}
          catalog={manyWaysCatalog.data}
          onLoadCatalog={() => void manyWaysCatalog.refetch()}
        />
        </Gate>

        <Gate id="admin.settings.levels" group="Admin Panel — Settings" label="Levels and Title Rewards group">
        <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
          <h2 id="set-levels" className="font-display text-lg font-semibold">Levels &amp; Title Rewards</h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            A user's level is their lifetime earnings divided by the amount
            per level. The moment a user reaches a title, that title's
            one-time reward is credited to their balance automatically —
            once per title per user, never twice. With the built-in amounts
            (Bronze $5, Silver $5, Gold $15, Diamond $25, Champion $50,
            Master $900) the rewards total exactly $1,000 per user. A user
            who already passed a title gets its reward on their next
            earning. Changing an amount here applies to rewards paid after
            the save; a title already paid to a user is never paid again.
            (The Standard/Enhanced % columns are kept from the old bonus
            table and no longer pay anything.)
          </p>
          <div className="mt-3 max-w-xs">
            <label htmlFor="set-per-level" className="text-sm font-normal">Earnings per level ($)</label>
            <input id="set-per-level" value={centsPerLevel} onChange={(e) => setCentsPerLevel(e.target.value)} inputMode="decimal" className={fieldCls} />
          </div>
          <div className="mt-4 space-y-2">
            {titleRows.map((t, i) => (
              <div key={i} className="grid grid-cols-2 gap-3 rounded-2xl bg-[var(--surface-2)] p-3 ring-1 ring-[var(--border)] sm:grid-cols-[1fr_110px_110px_110px_110px_auto]">
                <div>
                  <label htmlFor={`title-name-${i}`} className="text-xs font-normal text-[var(--dim)]">Title</label>
                  <input
                    id={`title-name-${i}`}
                    value={t.name}
                    onChange={(e) =>
                      setTitleRows((prev) => prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))
                    }
                    className={fieldCls}
                  />
                </div>
                <div>
                  <label htmlFor={`title-level-${i}`} className="text-xs font-normal text-[var(--dim)]">From level</label>
                  <input
                    id={`title-level-${i}`}
                    value={t.level}
                    onChange={(e) =>
                      setTitleRows((prev) => prev.map((x, j) => (j === i ? { ...x, level: e.target.value } : x)))
                    }
                    inputMode="numeric"
                    className={fieldCls}
                  />
                </div>
                <div>
                  <label htmlFor={`title-std-${i}`} className="text-xs font-normal text-[var(--dim)]">Standard %</label>
                  <input
                    id={`title-std-${i}`}
                    value={t.standardPct}
                    onChange={(e) =>
                      setTitleRows((prev) => prev.map((x, j) => (j === i ? { ...x, standardPct: e.target.value } : x)))
                    }
                    inputMode="numeric"
                    className={fieldCls}
                  />
                </div>
                <div>
                  <label htmlFor={`title-enh-${i}`} className="text-xs font-normal text-[var(--dim)]">Enhanced %</label>
                  <input
                    id={`title-enh-${i}`}
                    value={t.enhancedPct}
                    onChange={(e) =>
                      setTitleRows((prev) => prev.map((x, j) => (j === i ? { ...x, enhancedPct: e.target.value } : x)))
                    }
                    inputMode="numeric"
                    className={fieldCls}
                  />
                </div>
                <div>
                  <label htmlFor={`title-reward-${i}`} className="text-xs font-normal text-[var(--dim)]">One-time reward ($)</label>
                  <input
                    id={`title-reward-${i}`}
                    value={t.reward}
                    onChange={(e) =>
                      setTitleRows((prev) => prev.map((x, j) => (j === i ? { ...x, reward: e.target.value } : x)))
                    }
                    inputMode="decimal"
                    className={fieldCls}
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    aria-label={`Remove title ${t.name || i + 1}`}
                    disabled={titleRows.length <= 1}
                    onClick={() => setTitleRows((prev) => prev.filter((_, j) => j !== i))}
                    className="rounded-xl px-3 py-2.5 text-sm font-semibold text-red-600 ring-1 ring-[var(--border)] disabled:opacity-40 dark:text-red-400"
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm font-normal">
            Total one-time rewards across all titles: $
            {titleRows.reduce((sum, t) => sum + (Number.parseFloat(t.reward) || 0), 0).toFixed(2)}
            {" "}per user
          </p>
          {titleRows.length < 8 && (
            <button
              type="button"
              onClick={() =>
                setTitleRows((prev) => [
                  ...prev,
                  { name: "", level: "", standardPct: "", enhancedPct: "", reward: "" },
                ])
              }
              className="mt-3 rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
            >
              + Add a title
            </button>
          )}
        </section>
        </Gate>

        <Gate id="admin.settings.postback-security" group="Admin Panel — Settings" label="Postback security group">
        <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
          <h2 className="font-display text-lg font-semibold">Postback security</h2>
          <div className="mt-3">
            <label htmlFor="set-tr-secret" className="text-sm font-normal">
              TheoremReach secret key {s?.theoremReachSecretSet ? <span className="text-[#f77419] dark:text-[var(--brand)]">(currently set — callbacks are signature-checked)</span> : <span className="text-[var(--dim)]">(not set — TheoremReach callbacks are refused, not credited)</span>}
            </label>
            <input id="set-tr-secret" {...FIELDS.adminUpdateSettings.theoremReachSecret} value={theoremReachSecret} onChange={(e) => { setTheoremReachSecret(e.target.value); setClearKeys((c) => ({ ...c, tr: false })); }} placeholder="Paste the Secret Key from your TheoremReach app" className={fieldCls} />
            {s?.theoremReachSecretSet && (
              <label className="mt-1.5 flex items-center gap-2 text-xs text-[var(--dim)]">
                <input type="checkbox" checked={clearKeys.tr} onChange={(e) => setClearKeys((c) => ({ ...c, tr: e.target.checked }))} />
                Clear the saved key on save (blank alone keeps it)
              </label>
            )}
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              Find it in the TheoremReach publisher dashboard, in the TapOne
              app&apos;s details. TapOne uses it to verify the signature on
              every TheoremReach reward callback — a callback with a wrong
              signature never credits anyone. Set the callback URL in the
              same app (see Overview → TheoremReach callback).
            </p>
          </div>
          <div className="mt-5">
            <label htmlFor="set-ps-secret" className="text-sm font-normal">
              PubScale S2S secret key {s?.pubscaleSecretSet ? <span className="text-[#f77419] dark:text-[var(--brand)]">(currently set — PubScale callbacks are signature-checked)</span> : <span className="text-[var(--dim)]">(not set — PubScale callbacks are refused, nothing credits)</span>}
            </label>
            <input id="set-ps-secret" value={pubscaleSecretKey} onChange={(e) => { setPubscaleSecretKey(e.target.value); setClearKeys((c) => ({ ...c, ps: false })); }} placeholder="Paste the S2S secret key from your PubScale dashboard (Settings → API Key)" className={fieldCls} />
            {s?.pubscaleSecretSet && (
              <label className="mt-1.5 flex items-center gap-2 text-xs text-[var(--dim)]">
                <input type="checkbox" checked={clearKeys.ps} onChange={(e) => setClearKeys((c) => ({ ...c, ps: e.target.checked }))} />
                Clear the saved key on save (blank alone keeps it)
              </label>
            )}
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              Server-only — TapOne uses it to verify the MD5 signature on
              every PubScale reward callback, and it is never shown to
              users. Find it in the PubScale dashboard, provided along
              with the App API key. The PubScale wall card also needs the
              S2S Callback URL set in the PubScale dashboard to
              {getSiteOrigin()}/pubscale-callback — without it,
              wall completions never reach TapOne.
            </p>
          </div>
          <div className="mt-5">
            <label htmlFor="set-ps-pubkey" className="text-sm font-normal">
              PubScale Pub-Key (Offers API) {s?.pubscalePubKeySet ? <span className="text-[#f77419] dark:text-[var(--brand)]">(currently set — PubScale games list in Games)</span> : <span className="text-[var(--dim)]">(not set — no PubScale games list in Games)</span>}
            </label>
            <input id="set-ps-pubkey" value={pubscalePubKey} onChange={(e) => { setPubscalePubKey(e.target.value); setClearKeys((c) => ({ ...c, pub: false })); }} placeholder="Paste the Pub-Key from your PubScale dashboard (generated 7 Dec 2026)" className={fieldCls} />
            {s?.pubscalePubKeySet && (
              <label className="mt-1.5 flex items-center gap-2 text-xs text-[var(--dim)]">
                <input type="checkbox" checked={clearKeys.pub} onChange={(e) => setClearKeys((c) => ({ ...c, pub: e.target.checked }))} />
                Clear the saved key on save (blank alone keeps it)
              </label>
            )}
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              Server-only — TapOne uses it to fetch PubScale games from
              the Offers API, and it is never shown to users. This is a
              DIFFERENT key from the S2S secret key above: the Pub-Key
              fetches the games list, the S2S secret verifies reward
              callbacks. Without it, Games shows no PubScale games.
            </p>
          </div>
          <div className="mt-5">
            <label htmlFor="set-gm-secret" className="text-sm font-normal">
              GemiAd secret key {s?.gemiadSecretSet ? <span className="text-[#f77419] dark:text-[var(--brand)]">(currently set — GemiAd callbacks are signature-checked)</span> : <span className="text-[var(--dim)]">(not set — GemiAd callbacks are refused, nothing credits)</span>}
            </label>
            <input id="set-gm-secret" value={gemiadSecretKey} onChange={(e) => { setGemiadSecretKey(e.target.value); setClearKeys((c) => ({ ...c, gm: false })); }} placeholder="Paste the Secret Key from your GemiAd dashboard (Profile Settings)" className={fieldCls} />
            {s?.gemiadSecretSet && (
              <label className="mt-1.5 flex items-center gap-2 text-xs text-[var(--dim)]">
                <input type="checkbox" checked={clearKeys.gm} onChange={(e) => setClearKeys((c) => ({ ...c, gm: e.target.checked }))} />
                Clear the saved key on save (blank alone keeps it)
              </label>
            )}
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
              Server-only — TapOne uses it to verify the SHA256 signature on
              every GemiAd reward and reversal callback, and it is never shown to
              users. Find it in the GemiAd publisher dashboard, in Profile
              Settings. The same key is also tried first as the GemiAd Offers
              API key, so the Games tab can list GemiAd games (if the API
              refuses it, the Games tab stays empty until a different key is
              saved here). The GemiAd wall card also needs the Server Postback URL set in the
              GemiAd placement settings to
              {getSiteOrigin()}/partner-callback/gemiad — without it,
              wall completions never reach TapOne.
            </p>
          </div>
        </section>
        </Gate>

        <section className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
          <Gate id="admin.settings.admin-login" group="Admin Panel — Settings" label="Admin login group">
          <h2 className="font-display text-lg font-semibold">Admin login — change username &amp; password</h2>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
            Change the username and password for this admin panel. The
            change is saved on the server: after saving, the old username
            and password stop working, and the next admin login works only
            with the new ones. You stay signed in here.
          </p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="set-admuser" className="text-sm font-normal">Admin username</label>
              <input id="set-admuser" {...FIELDS.adminUpdateSettings.adminUsername} value={adminUsername} onChange={(e) => setAdminUsername(e.target.value)} className={fieldCls} />
            </div>
            <div>
              <label htmlFor="set-admpass" className="text-sm font-normal">New admin password <span className="font-normal text-[var(--dim)]">(blank = keep current)</span></label>
              <input id="set-admpass" type="password" {...FIELDS.adminUpdateSettings.adminPassword} value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} className={fieldCls} />
            </div>
            <div>
              <label htmlFor="set-admcurrent" className="text-sm font-normal">Current admin password <span className="font-normal text-[var(--dim)]">(needed to change username or password)</span></label>
              <input id="set-admcurrent" type="password" autoComplete="current-password" value={currentAdminPassword} onChange={(e) => setCurrentAdminPassword(e.target.value)} className={fieldCls} />
            </div>
          </div>
          {loginError && (
            <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{loginError}</p>
          )}
          {loginMsg && (
            <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{loginMsg}</p>
          )}
          <button
            type="button"
            disabled={saveLogin.isPending}
            onClick={() => { setLoginMsg(null); setLoginError(null); saveLogin.mutate(); }}
            className="mt-4 rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {saveLogin.isPending ? "Saving…" : "Save admin login"}
          </button>

          </Gate>
          <Gate id="admin.settings.security-question" group="Admin Panel — Settings" label="Security question group">
          <div className="mt-6 border-t border-[var(--border)] pt-5">
            <h3 id="set-security-question" className="font-display text-base font-semibold">
              Security question — second step{" "}
              {s?.adminSecurityQuestion ? (
                <span className="text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">(ON)</span>
              ) : (
                <span className="text-sm font-medium text-[var(--dim)]">(OFF)</span>
              )}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
              After your username and password, sign-in asks this
              question — only you should know the answer, so do not
              use anything public like your city or birthday. The
              answer is saved hashed, never readable. You can change
              the question and answer here any time. If you forget
              the answer, the one-time recovery code signs you in
              and turns the question off.
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="set-sec-question" className="text-sm font-normal">Your question</label>
                <input id="set-sec-question" value={securityQuestion} onChange={(e) => setSecurityQuestion(e.target.value)} placeholder="e.g. What is my secret word?" className={fieldCls} />
              </div>
              <div>
                <label htmlFor="set-sec-answer" className="text-sm font-normal">Your answer</label>
                <input id="set-sec-answer" type={showSecurityAnswer ? "text" : "password"} value={securityAnswer} onChange={(e) => setSecurityAnswer(e.target.value)} autoComplete="new-password" placeholder="Only you know this" className={fieldCls} />
              </div>
              <div>
                <label htmlFor="set-sec-answer-confirm" className="text-sm font-normal">Type the answer again</label>
                <input id="set-sec-answer-confirm" type={showSecurityAnswer ? "text" : "password"} value={securityAnswerConfirm} onChange={(e) => setSecurityAnswerConfirm(e.target.value)} autoComplete="new-password" placeholder="Same answer again" className={fieldCls} />
                <button type="button" onClick={() => setShowSecurityAnswer((v) => !v)} className="mt-1.5 text-xs font-semibold text-[#f77419] dark:text-[var(--brand)]">
                  {showSecurityAnswer ? "Hide answer" : "Show answer"}
                </button>
              </div>
              <div>
                <label htmlFor="set-sec-current" className="text-sm font-normal">Current admin password</label>
                <input id="set-sec-current" type="password" value={securityCurrentPassword} onChange={(e) => setSecurityCurrentPassword(e.target.value)} autoComplete="current-password" className={fieldCls} />
              </div>
            </div>
            {securityError && (
              <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{securityError}</p>
            )}
            {securityMsg && (
              <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{securityMsg}</p>
            )}
            {recoveryCode && (
              <div className="mt-3 rounded-xl bg-[var(--surface-2)] p-3 ring-1 ring-[var(--border)]">
                <p className="text-xs font-normal">Recovery code — save it now, shown only once:</p>
                <p className="mt-1 select-all font-mono text-base font-semibold tracking-wider">{recoveryCode}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void copyTextToClipboard(recoveryCode).then((ok) =>
                        setRecoveryCopied(ok ? "ok" : "fail"),
                      );
                    }}
                    className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white"
                  >
                    {recoveryCopied === "ok" ? "Copied" : recoveryCopied === "fail" ? "Copy failed" : "Copy recovery code"}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setRecoveryCode(null); setRecoveryCopied("idle"); }}
                    className="rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
                  >
                    I saved it — hide code
                  </button>
                </div>
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                disabled={saveSecurityQuestion.isPending}
                onClick={() => { setSecurityMsg(null); setSecurityError(null); saveSecurityQuestion.mutate(); }}
                className="rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
              >
                {saveSecurityQuestion.isPending ? "Saving…" : s?.adminSecurityQuestion ? "Change question & answer" : "Turn on security question"}
              </button>
              {s?.adminSecurityQuestion && (
                <button
                  type="button"
                  disabled={removeSecurityQuestion.isPending}
                  onClick={() => { setSecurityMsg(null); setSecurityError(null); removeSecurityQuestion.mutate(); }}
                  className="rounded-full px-6 py-2.5 font-display text-sm font-semibold ring-1 ring-[var(--border)] transition hover:bg-[var(--surface-2)] disabled:opacity-60"
                >
                  {removeSecurityQuestion.isPending ? "Removing…" : "Remove security question"}
                </button>
              )}
            </div>
          </div>
          </Gate>

          <Gate id="admin.settings.totp" group="Admin Panel — Settings" label="Two-factor authentication group">
          <div className="mt-6 border-t border-[var(--border)] pt-5">
            <h3 id="set-totp" className="font-display text-base font-semibold">
              Two-factor authentication (authenticator app){" "}
              {s?.adminTotpEnabled ? (
                <span className="text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">(ON — {s.adminTotpRecoveryLeft} recovery codes left)</span>
              ) : (
                <span className="text-sm font-medium text-[var(--dim)]">(OFF)</span>
              )}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
              Optional second lock: after your password, sign-in asks
              for the 6-digit code from your authenticator app.
              The code you enter at sign-in unlocks sensitive
              actions (withdrawal decisions, balance changes,
              settings, backup/CSV download, restore) for this
              sign-in session.
            </p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="set-totp-pass" className="text-sm font-normal">Current admin password</label>
                <input id="set-totp-pass" type="password" autoComplete="current-password" value={totpPassword} onChange={(e) => setTotpPassword(e.target.value)} className={fieldCls} />
              </div>
              <div>
                <label htmlFor="set-totp-code" className="text-sm font-normal">Authenticator / recovery code</label>
                <input id="set-totp-code" inputMode="numeric" autoComplete="one-time-code" value={totpInputCode} onChange={(e) => setTotpInputCode(e.target.value)} placeholder="6-digit code" className={fieldCls} />
              </div>
            </div>
            {totpSetupSecret && (
              <div className="mt-3 rounded-xl bg-[var(--surface-2)] p-3 ring-1 ring-[var(--border)]">
                <p className="text-xs font-normal">Secret key — type this into your authenticator app (manual entry):</p>
                <p className="mt-1 select-all break-all font-mono text-base font-semibold tracking-wider">{totpSetupSecret}</p>
                <p className="mt-2 break-all text-xs text-[var(--dim)]">{totpSetupUri}</p>
                <button type="button" onClick={() => void copyTextToClipboard(totpSetupSecret)} className="mt-2 rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white">Copy secret key</button>
              </div>
            )}
            {totpRecoveryCodes && (
              <div className="mt-3 rounded-xl bg-[var(--surface-2)] p-3 ring-1 ring-[var(--border)]">
                <p className="text-xs font-normal">Recovery codes — save them now, shown only once. Each works once:</p>
                <p className="mt-1 select-all whitespace-pre-line font-mono text-base font-semibold tracking-wider">{totpRecoveryCodes.join("\n")}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" onClick={() => void copyTextToClipboard(totpRecoveryCodes.join("\n"))} className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white">Copy recovery codes</button>
                  <button type="button" onClick={() => setTotpRecoveryCodes(null)} className="rounded-full px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]">I saved them — hide codes</button>
                </div>
              </div>
            )}
            {totpError && <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{totpError}</p>}
            {totpMsg && <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{totpMsg}</p>}
            <div className="mt-4 flex flex-wrap gap-3">
              {!s?.adminTotpEnabled && !totpSetupSecret && (
                <button type="button" disabled={totpBegin.isPending} onClick={() => { setTotpMsg(null); setTotpError(null); totpBegin.mutate(); }}
                  className="rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60">
                  {totpBegin.isPending ? "Starting…" : "Set up two-factor"}
                </button>
              )}
              {!s?.adminTotpEnabled && totpSetupSecret && (
                <button type="button" disabled={totpConfirm.isPending || totpInputCode.trim() === ""} onClick={() => { setTotpMsg(null); setTotpError(null); totpConfirm.mutate(); }}
                  className="rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60">
                  {totpConfirm.isPending ? "Turning on…" : "Confirm code & turn on"}
                </button>
              )}
              {s?.adminTotpEnabled && (
                <>
                  <button type="button" disabled={totpStepUp.isPending || totpInputCode.trim() === ""} onClick={() => { setTotpMsg(null); setTotpError(null); totpStepUp.mutate(); }}
                    className="rounded-full bg-[var(--brand)] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60">
                    {totpStepUp.isPending ? "Verifying…" : "Verify for sensitive actions"}
                  </button>
                  <button type="button" disabled={totpRegen.isPending || totpInputCode.trim() === ""} onClick={() => { setTotpMsg(null); setTotpError(null); totpRegen.mutate(); }}
                    className="rounded-full px-6 py-2.5 font-display text-sm font-semibold ring-1 ring-[var(--border)] transition hover:bg-[var(--surface-2)] disabled:opacity-60">
                    New recovery codes
                  </button>
                  <button type="button" disabled={totpDisable.isPending || totpInputCode.trim() === ""} onClick={() => { setTotpMsg(null); setTotpError(null); totpDisable.mutate(); }}
                    className="rounded-full px-6 py-2.5 font-display text-sm font-semibold ring-1 ring-[var(--border)] transition hover:bg-[var(--surface-2)] disabled:opacity-60">
                    Turn off two-factor
                  </button>
                </>
              )}
            </div>
          </div>
          </Gate>
        </section>

        <button type="submit" disabled={save.isPending} className="rounded-full bg-[var(--brand)] px-8 py-3 font-display text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60">
          {save.isPending ? "Saving…" : "Save settings"}
        </button>
      </form>
    </div>
  );
}

// ---------------------------------------------------------- site controls
// Owner order 2026-11-28: everything he used to do in GitHub should be
// doable from the Admin panel. This tab controls the signed-in
// dashboard itself — which sections show, what they are called, and
// the owner's own menu links. Saved as one JSON setting
// (site_controls_json) through adminUpdateSettings; it applies to
// every user immediately, with no deploy. The Dashboard section
// itself can be renamed but never hidden, or users would have nowhere
// to land.
function SiteControlsTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const overview = useQuery({
    queryKey: ["admin-overview", token],
    queryFn: () => api.adminGetOverview({ adminToken: token }),
  });
  const s = overview.data?.settings;

  const [tabRows, setTabRows] = useState<
    { id: string; label: string; visible: boolean; canHide: boolean }[]
  >([]);
  const [homeRows, setHomeRows] = useState<
    { id: string; label: string; visible: boolean }[]
  >([]);
  const [links, setLinks] = useState<{ id: string; label: string; url: string }[]>([]);
  // Har cheez ka Show/Hide switch (owner order 2026-12-19): registry
  // ki har cheez, groups mein, upar Search. Sirf hidden ids save
  // hotay hain; baaki sab Show.
  const [hiddenSet, setHiddenSet] = useState<Set<string>>(new Set());
  const [switchSearch, setSwitchSearch] = useState("");
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const settingsVersionRef = useRef<number | undefined>(undefined); // Fix1031b #19

  useEffect(() => {
    if (s && !hydrated) {
      settingsVersionRef.current = s.settingsVersion;
      const c: SiteControls = normalizeSiteControls(s.siteControls);
      setTabRows(
        SITE_CONTROL_TABS.map((t) => ({
          id: t.id,
          label: c.tabs[t.id]?.label ?? t.label,
          visible: c.tabs[t.id]?.visible ?? true,
          canHide: t.canHide,
        })),
      );
      setHomeRows(
        SITE_CONTROL_HOME.map((h) => ({
          id: h.id,
          label: c.home[h.id]?.label ?? h.label,
          visible: c.home[h.id]?.visible ?? true,
        })),
      );
      setLinks(c.customLinks.map((l) => ({ ...l })));
      setHiddenSet(new Set(c.hidden));
      setHydrated(true);
    }
  }, [s, hydrated]);

  const buildConfig = (): SiteControls => ({
    tabs: Object.fromEntries(
      tabRows.map((r) => [
        r.id,
        {
          visible: r.visible,
          label:
            r.label.trim() ||
            SITE_CONTROL_TABS.find((t) => t.id === r.id)?.label ||
            r.id,
        },
      ]),
    ),
    home: Object.fromEntries(
      homeRows.map((r) => [
        r.id,
        {
          visible: r.visible,
          label:
            r.label.trim() ||
            SITE_CONTROL_HOME.find((h) => h.id === r.id)?.label ||
            r.id,
        },
      ]),
    ),
    customLinks: links
      .filter((l) => l.label.trim() !== "" && l.url.trim() !== "")
      .map((l) => ({ id: l.id, label: l.label.trim(), url: l.url.trim() })),
    hidden: [...hiddenSet],
  });

  const save = useMutation({
    mutationFn: async (json: string) => {
      // Custom links are validated here too — the server re-checks,
      // but the owner should see which link is wrong.
      for (const l of links) {
        if (l.label.trim() === "" && l.url.trim() === "") continue;
        if (l.label.trim() === "") throw new Error("Every custom link needs a name.");
        if (!l.url.startsWith("http://") && !l.url.startsWith("https://"))
          throw new Error(`"${l.label.trim()}": the link must start with https://.`);
      }
      return api.adminUpdateSettings({ adminToken: token, siteControlsJson: json, expectedSettingsVersion: settingsVersionRef.current });
    },
    onSuccess: (d) => {
      settingsVersionRef.current = d.settingsVersion;
      setError(null);
      setOkMsg("Site Controls saved. Every user sees the change right away — no deploy needed.");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
    onError: (e) => {
      setOkMsg(null);
      setError(e.message);
    },
  });

  const reset = useMutation({
    mutationFn: async () =>
      api.adminUpdateSettings({ adminToken: token, siteControlsJson: "", expectedSettingsVersion: settingsVersionRef.current }),
    onSuccess: (res) => {
      settingsVersionRef.current = res.settingsVersion;
      const d = defaultSiteControls();
      setTabRows(
        SITE_CONTROL_TABS.map((t) => ({
          id: t.id,
          label: d.tabs[t.id]?.label ?? t.label,
          visible: true,
          canHide: t.canHide,
        })),
      );
      setHomeRows(
        SITE_CONTROL_HOME.map((h) => ({
          id: h.id,
          label: d.home[h.id]?.label ?? h.label,
          visible: true,
        })),
      );
      setLinks([]);
      setHiddenSet(new Set());
      setError(null);
      setOkMsg("Site Controls reset to the built-in layout — every section visible with its normal name.");
      void queryClient.invalidateQueries({ queryKey: ["admin-overview", token] });
    },
    onError: (e) => {
      setOkMsg(null);
      setError(e.message);
    },
  });

  const fieldCls =
    "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]";

  if (overview.isPending) return <p className="text-sm text-[var(--dim)]">Loading…</p>;

  return (
    <div>
      <h1 className="font-display text-2xl font-bold">Site Controls</h1>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-[var(--dim)]">
        Har cheez yahan se Show/Hide karein — Sign up/Log in page,
        Dashboard aur Admin Panel ki choti-bari har cheez. Hide matlab
        sirf dikhna band; peeche ka kaam, data aur recording chalta
        rehta hai. Save karte hi sab par lag jata hai — no GitHub, no
        deploy. Site Controls, Dashboard tab aur kam az kam ek login
        rasta hamesha Show rehta hai taake aap khud lock na ho jayein.
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-red-600 dark:text-red-400">{error}</p>
      )}
      {okMsg && (
        <p role="status" className="mt-3 text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">{okMsg}</p>
      )}

      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 id="sc-sections" className="font-display text-lg font-semibold">Dashboard sections</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          The name is what users see in the menu and at the top of the page.
          The Dashboard itself can be renamed but never hidden.
        </p>
        <div className="mt-4 space-y-2">
          {tabRows.map((r, i) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-3.5 py-3 ring-1 ring-[var(--border)]">
              <label className="flex min-w-24 items-center gap-2 text-sm font-normal">
                <input
                  type="checkbox"
                  checked={r.visible}
                  disabled={!r.canHide}
                  onChange={(e) =>
                    setTabRows((rows) =>
                      rows.map((x, j) => (j === i ? { ...x, visible: e.target.checked } : x)),
                    )
                  }
                  className="h-5 w-5 accent-[var(--brand)] disabled:opacity-40"
                />
                Show
              </label>
              <input
                aria-label={`Name for ${r.id}`}
                value={r.label}
                onChange={(e) =>
                  setTabRows((rows) =>
                    rows.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)),
                  )
                }
                className={fieldCls + " min-w-40 flex-1"}
                maxLength={30}
              />
              {!r.canHide && (
                <span className="text-xs font-normal text-[var(--dim)]">Always shown</span>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 id="sc-blocks" className="font-display text-lg font-semibold">Dashboard home blocks</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          The blocks on the Dashboard home tab. Weekly check-in sits at the
          top of the Surveys tabs.
        </p>
        <div className="mt-4 space-y-2">
          {homeRows.map((r, i) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-3.5 py-3 ring-1 ring-[var(--border)]">
              <label className="flex min-w-24 items-center gap-2 text-sm font-normal">
                <input
                  type="checkbox"
                  checked={r.visible}
                  onChange={(e) =>
                    setHomeRows((rows) =>
                      rows.map((x, j) => (j === i ? { ...x, visible: e.target.checked } : x)),
                    )
                  }
                  className="h-6 w-6 accent-[var(--brand)]"
                />
                Show
              </label>
              <span className="text-sm font-normal">{r.label}</span>
            </div>
          ))}
        </div>
      </section>


      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 id="sc-switches" className="font-display text-lg font-semibold">Har cheez — Show / Hide</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          {SITE_CONTROL_REGISTRY.length} switches — Sign up/Log in, Footer,
          pages, Dashboard aur Admin Panel ke andar ki har cheez. Tick =
          Show, tick hatao = Hide. Misaal: Footer mein Privacy Policy
          hide karne se link gayab ho jayega, page direct link se phir
          bhi khulega. Admin mein Audit Log hide karne se menu se gayab,
          recording peeche chalti rahegi.
          {hiddenSet.size > 0 ? ` Abhi ${hiddenSet.size} cheezein hidden hain.` : ""}
        </p>
        <input
          aria-label="Search switches"
          placeholder="Search — e.g. Privacy, Audit Log, Profile…"
          value={switchSearch}
          onChange={(e) => setSwitchSearch(e.target.value)}
          className={fieldCls + " mt-4"}
        />
        <div className="mt-4 space-y-2">
          {(() => {
            const q = switchSearch.trim().toLowerCase().length >= 2 ? switchSearch.trim().toLowerCase() : "";
            const groups = new Map<string, typeof SITE_CONTROL_REGISTRY>();
            for (const e of SITE_CONTROL_REGISTRY) {
              if (q && !matchesSwitchSearch(e, q)) continue;
              const arr = groups.get(e.group) ?? [];
              arr.push(e);
              groups.set(e.group, arr);
            }
            if (groups.size === 0)
              return <p className="text-sm text-[var(--dim)]">Koi cheez nahi mili — doosra naam likh kar dekhein.</p>;
            return [...groups.entries()].map(([group, entries]) => {
              const open = q !== "" || openGroups.has(group);
              const hiddenInGroup = entries.filter((e) => hiddenSet.has(e.id)).length;
              return (
                <div key={group} className="rounded-2xl bg-[var(--surface-2)] ring-1 ring-[var(--border)]">
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() =>
                      setOpenGroups((prev) => {
                        const next = new Set(prev);
                        if (next.has(group)) next.delete(group);
                        else next.add(group);
                        return next;
                      })
                    }
                    className="flex w-full flex-wrap items-center gap-2 px-3.5 py-3 text-left text-sm font-semibold"
                  >
                    <span>{group}</span>
                    <span className="text-xs font-normal text-[var(--dim)]">
                      {entries.length} cheezein{hiddenInGroup > 0 ? ` · ${hiddenInGroup} hidden` : ""}
                    </span>
                    <span className="ms-auto text-xs font-normal text-[var(--dim)]">{open ? "Band karein" : "Kholein"}</span>
                  </button>
                  {open && (
                    <div className="space-y-1.5 px-3.5 pb-3.5">
                      {entries.map((e) => (
                        <label key={e.id} className="flex flex-wrap items-center gap-3 rounded-xl bg-[var(--surface)] px-3 py-2.5 ring-1 ring-[var(--border)]">
                          <input
                            type="checkbox"
                            checked={!hiddenSet.has(e.id)}
                            onChange={(ev) =>
                              setHiddenSet((prev) => {
                                const next = new Set(prev);
                                if (ev.target.checked) next.delete(e.id);
                                else next.add(e.id);
                                return next;
                              })
                            }
                            className="h-5 w-5 accent-[var(--brand)]"
                          />
                          <span className="text-sm font-normal">{e.label}</span>
                          <span className="text-xs font-normal text-[var(--dim)]">
                            {hiddenSet.has(e.id) ? "Hide" : "Show"}
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            });
          })()}
        </div>
      </section>

      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 id="sc-links" className="font-display text-lg font-semibold">Custom menu links</h2>
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          Your own links in the menu — they open in a new tab for every
          user, on desktop in the sidebar and on phones in All sections.
          Leave a row empty to ignore it.
        </p>
        <div className="mt-4 space-y-2">
          {links.map((l, i) => (
            <div key={l.id} className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-3.5 py-3 ring-1 ring-[var(--border)]">
              <input
                aria-label="Link name"
                placeholder="Name — e.g. YouTube"
                value={l.label}
                onChange={(e) =>
                  setLinks((rows) =>
                    rows.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)),
                  )
                }
                className={fieldCls + " min-w-32 flex-1"}
                maxLength={40}
              />
              <input
                aria-label="Link address"
                placeholder="https://…"
                value={l.url}
                onChange={(e) =>
                  setLinks((rows) =>
                    rows.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)),
                  )
                }
                className={fieldCls + " min-w-48 flex-[2]"}
                maxLength={500}
              />
              <button
                type="button"
                aria-label={`Remove ${l.label || "link"}`}
                onClick={() => setLinks((rows) => rows.filter((_, j) => j !== i))}
                className="rounded-full bg-red-500/10 p-2 text-red-600 transition hover:bg-red-500/20 dark:text-red-400"
              >
                {Icons.trash("h-4 w-4")}
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          disabled={links.length >= 20}
          onClick={() =>
            setLinks((rows) => [
              ...rows,
              { id: `link_${Date.now().toString(36)}${rows.length}`, label: "", url: "" },
            ])
          }
          className="mt-3 flex items-center gap-2 rounded-full bg-[var(--surface-2)] px-5 py-2.5 text-sm font-semibold text-[var(--text)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] disabled:opacity-60"
        >
          {Icons.plus("h-4 w-4")} Add link
        </button>
      </section>

      <div className="mt-5 flex flex-wrap gap-3">
        <button
          type="button"
          disabled={save.isPending || reset.isPending}
          onClick={() => { setError(null); setOkMsg(null); save.mutate(JSON.stringify(buildConfig())); }}
          className="rounded-full bg-[var(--brand)] px-8 py-3 font-display text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {save.isPending ? "Saving…" : "Save Site Controls"}
        </button>
        <button
          type="button"
          disabled={save.isPending || reset.isPending}
          onClick={() => { setError(null); setOkMsg(null); reset.mutate(); }}
          className="rounded-full bg-[var(--surface)] px-6 py-3 font-display text-sm font-semibold text-[var(--text)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] disabled:opacity-60"
        >
          {reset.isPending ? "Resetting…" : "Reset to defaults"}
        </button>
      </div>
    </div>
  );
}
