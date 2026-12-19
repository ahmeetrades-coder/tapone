import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { FlagImg, Icons, fmt, fmtDate, getSiteOrigin, useCopyFeedback } from "./lib";
import { Gate } from "./visibility";

// Admin → Promoter Panels (owner order 2026-12-12): the owner searches
// any existing user (old or new) by email / username / user code,
// picks the user, and creates a statistics panel for them with a panel
// ID + password he sets himself. He can change a panel's password and
// delete a panel. Promoters open the one shared panel link (shown
// below, from the current panel route word) and sign in with that ID +
// password. Commission rules are unchanged — panels only read them.
const fieldCls =
  "mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--brand)]";
const labelCls = "block text-sm font-semibold";

type PanelRow = ApiResponse<
  typeof api,
  "adminListPromoterPanels"
>["panels"][number];
type SearchUser = ApiResponse<
  typeof api,
  "adminSearchPromoterUsers"
>["users"][number];

const PANEL_PAGE_SIZE = 50;

function PanelPager({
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
  const pages = Math.max(1, Math.ceil(total / PANEL_PAGE_SIZE));
  const safePage = Math.min(Math.max(0, page), pages - 1);
  useEffect(() => {
    if (page !== safePage) onPage(safePage);
  }, [page, safePage, onPage]);
  const from = total === 0 || shown === 0 ? 0 : safePage * PANEL_PAGE_SIZE + 1;
  const to =
    total === 0 || shown === 0
      ? 0
      : Math.min(total, safePage * PANEL_PAGE_SIZE + shown);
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

export function PromoterPanelsTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const [panelPage, setPanelPage] = useState(0);
  const [panelSearch, setPanelSearch] = useState("");
  const panels = useQuery({
    queryKey: ["admin-promoter-panels", token, panelPage, panelSearch],
    queryFn: () =>
      api.adminListPromoterPanels({
        adminToken: token,
        limit: PANEL_PAGE_SIZE,
        offset: panelPage * PANEL_PAGE_SIZE,
        search: panelSearch,
      }),
  });
  const routeWords = useQuery({
    queryKey: ["admin-route-words", token],
    queryFn: () => api.adminGetRouteWords({ adminToken: token }),
  });
  const panelLink = routeWords.data
    ? `${getSiteOrigin()}/#/${routeWords.data.panelRouteWord}`
    : getSiteOrigin();

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchUser[] | null>(null);
  const [picked, setPicked] = useState<SearchUser | null>(null);
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const { copyState, copy } = useCopyFeedback();

  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: ["admin-promoter-panels", token],
    });

  const search = useMutation({
    mutationFn: () =>
      api.adminSearchPromoterUsers({ adminToken: token, query: query.trim() }),
    onSuccess: (data) => {
      setError(null);
      setResults(data.users);
    },
    onError: (e) => setError(e.message),
  });

  const create = useMutation({
    mutationFn: () => {
      if (!picked) throw new Error("Search and pick the user first.");
      return api.adminCreatePromoterPanel({
        adminToken: token,
        userId: picked.id,
        loginId: loginId.trim(),
        password,
      });
    },
    onSuccess: (data) => {
      setError(null);
      setOkMsg(
        `Panel created. Give ${picked?.name ?? "the promoter"} this link: ${panelLink} — panel ID: ${data.loginId}, with the password you set.`,
      );
      setPicked(null);
      setResults(null);
      setQuery("");
      setLoginId("");
      setPassword("");
      void invalidate();
    },
    onError: (e) => {
      setOkMsg(null);
      setError(e.message);
    },
  });

  return (
    <div>
      <Gate id="admin.promoter.title" group="Admin Panel — Promoter Panels" label="Promoter Panels title"><h1 className="font-display text-2xl font-bold">Promoter Panels</h1></Gate>
      <p className="mt-1 max-w-3xl text-sm leading-relaxed text-[var(--dim)]">
        Make a statistics panel for a user who brings many invites. Search the
        user, pick them, and set the panel ID and password yourself. They open
        the panel link, sign in with that ID and password, and see their
        invites, valid invites and commission. One panel per user. The panel
        link word can be changed in Settings → Route words.
      </p>

      <Gate id="admin.promoter.panel-link" group="Admin Panel — Promoter Panels" label="Panel link for promoters box">
      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 className="font-display text-lg font-semibold">Panel link for promoters</h2>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <code className="flex-1 truncate rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm">
            {panelLink}
          </code>
          <button
            type="button"
            aria-live="polite"
            onClick={() => copy(panelLink)}
            className="rounded-full bg-[var(--brand)] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)]"
          >
            {copyState === "copied"
              ? "Copied!"
              : copyState === "failed"
                ? "Copy failed"
                : "Copy link"}
          </button>
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]">
          The same link works for every promoter — their own panel ID and
          password open only their own panel.
        </p>
      </section>
      </Gate>

      <Gate id="admin.promoter.create" group="Admin Panel — Promoter Panels" label="Create a panel box">
      <section
        id="promoter-create"
        className="mt-4 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
      >
        <h2 className="font-display text-lg font-semibold">Create a panel</h2>
        <Gate id="admin.promoter.search-user" group="Admin Panel — Promoter Panels" label="Search user row">
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <label className="flex-1">
            <span className={labelCls}>Search user by email, username or user code</span>
            <input
              id="promoter-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && query.trim()) search.mutate();
              }}
              placeholder="e.g. ali@example.com or Ali"
              className={fieldCls}
            />
          </label>
          <button
            type="button"
            disabled={!query.trim() || search.isPending}
            onClick={() => search.mutate()}
            className="flex items-center justify-center gap-2 self-end rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
          >
            {Icons.search("h-4 w-4")} {search.isPending ? "Searching…" : "Search"}
          </button>
        </div>
        </Gate>

        {results !== null && (
          <div className="mt-4">
            {results.length === 0 ? (
              <p className="text-sm text-[var(--dim)]">
                No user found. Check the email or username and search again.
              </p>
            ) : (
              <ul className="space-y-2">
                {results.map((u) => (
                  <li key={u.id}>
                    <button
                      type="button"
                      disabled={u.hasPanel}
                      onClick={() => setPicked(u)}
                      aria-pressed={picked?.id === u.id}
                      className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl px-4 py-3 text-left ring-1 transition ${
                        picked?.id === u.id
                          ? "bg-[#fff3e5] ring-[var(--brand)]"
                          : "bg-[var(--surface-2)] ring-[var(--border)] hover:ring-[var(--brand)]"
                      } disabled:opacity-60`}
                    >
                      <span className="text-sm font-semibold">{u.name}</span>
                      <span className="text-sm text-[var(--dim)]">{u.email}</span>
                      <span className="flex items-center gap-1.5 text-xs text-[var(--dim)]">
                        <FlagImg flagEmoji={u.flagEmoji} />
                        {u.countryName ?? ""}
                      </span>
                      {u.hasPanel && (
                        <span className="rounded-full bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold text-[var(--dim)] ring-1 ring-[var(--border)]">
                          Already has a panel
                        </span>
                      )}
                      {picked?.id === u.id && (
                        <span className="rounded-full bg-[var(--brand)] px-2.5 py-1 text-xs font-semibold text-white">
                          Selected
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div id="promoter-create" className="mt-4 grid gap-3 sm:grid-cols-2">
          <Gate id="admin.promoter.panel-id" group="Admin Panel — Promoter Panels" label="Panel ID field">
          <label>
            <span className={labelCls}>Panel ID (you set this)</span>
            <input
              value={loginId}
              onChange={(e) => setLoginId(e.target.value)}
              placeholder="e.g. ali-promoter"
              autoComplete="off"
              className={fieldCls}
            />
            <span className="mt-1 block text-xs text-[var(--dim)]">
              3-40 characters: letters, numbers, dot, underscore or hyphen.
            </span>
          </label>
          </Gate>
          <Gate id="admin.promoter.panel-password" group="Admin Panel — Promoter Panels" label="Panel password field">
          <label>
            <span className={labelCls}>Panel password (you set this)</span>
            <input
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="text"
              placeholder="At least 8 characters"
              autoComplete="off"
              className={fieldCls}
            />
            <span className="mt-1 block text-xs text-[var(--dim)]">
              Give this password to the promoter yourself. It is stored safely
              hashed and never shown again.
            </span>
          </label>
          </Gate>
        </div>

        {error && (
          <p className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-100">
            {error}
          </p>
        )}
        {okMsg && (
          <p className="mt-4 rounded-2xl bg-[#fff3e5] dark:bg-[#332619] px-4 py-3 text-sm font-medium text-[#9a6200] dark:text-[#ffb37a] ring-1 ring-[#ffd9b3] dark:ring-[#4a3524]">
            {okMsg}
          </p>
        )}

        <Gate id="admin.promoter.create-button" group="Admin Panel — Promoter Panels" label="Create panel button">
        <button
          type="button"
          disabled={!picked || !loginId.trim() || password.length < 8 || create.isPending}
          onClick={() => create.mutate()}
          className="mt-4 flex items-center gap-2 rounded-full bg-[var(--brand)] px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {Icons.plus("h-4 w-4")}
          {create.isPending
            ? "Creating…"
            : picked
              ? `Create panel for ${picked.name}`
              : "Create panel"}
        </button>
        </Gate>
      </section>
      </Gate>

      <Gate id="admin.promoter.panels-list" group="Admin Panel — Promoter Panels" label="All panels list box">
      <section className="mt-4 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 className="font-display text-lg font-semibold">
          All panels{panels.data ? ` (${panels.data.total})` : ""}
        </h2>
        <input
          type="search"
          aria-label="Search promoter panels"
          value={panelSearch}
          onChange={(e) => {
            setPanelSearch(e.target.value);
            setPanelPage(0);
          }}
          placeholder="Search panel ID, name, email or user code…"
          className="mt-3 w-full max-w-xs rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-sm outline-none focus:border-[var(--brand)]"
        />
        {panels.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : panels.error ? (
          <p className="mt-3 text-sm font-medium text-red-700">
            {panels.error.message}
          </p>
        ) : panels.data && panels.data.panels.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            {panelSearch
              ? "No promoter panels match this search."
              : "No promoter panels yet. Create the first one above."}
          </p>
        ) : (
          <ul className="mt-4 space-y-3">
            {panels.data?.panels.map((p) => (
              <PanelAdminRow key={p.id} token={token} panel={p} />
            ))}
          </ul>
        )}
        {(panels.data?.total ?? 0) > 0 && (
          <PanelPager
            page={panelPage}
            total={panels.data?.total ?? 0}
            shown={panels.data?.panels.length ?? 0}
            onPage={setPanelPage}
          />
        )}
      </section>
      </Gate>
    </div>
  );
}

function PanelAdminRow({ token, panel }: { token: string; panel: PanelRow }) {
  const queryClient = useQueryClient();
  const [newPassword, setNewPassword] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: ["admin-promoter-panels", token],
    });

  const changePassword = useMutation({
    mutationFn: () =>
      api.adminChangePromoterPanelPassword({
        adminToken: token,
        panelId: panel.id,
        password: newPassword,
      }),
    onSuccess: () => {
      setError(null);
      setOkMsg("Password changed. The old password no longer works.");
      setNewPassword("");
    },
    onError: (e) => {
      setOkMsg(null);
      setError(e.message);
    },
  });

  // Emergency ON/OFF (owner fix #42): suspending signs the promoter
  // out everywhere at once; turning it back ON lets them sign in
  // again with the same panel ID + password.
  const setSuspended = useMutation({
    mutationFn: (next: boolean) =>
      api.adminSetPromoterPanelSuspended({
        adminToken: token,
        panelId: panel.id,
        suspended: next,
      }),
    onSuccess: (data) => {
      setError(null);
      setOkMsg(
        data.suspended
          ? "Panel suspended. The promoter is signed out and cannot sign in until you turn it back ON."
          : "Panel is ON again. The promoter can sign in with the same panel ID and password.",
      );
      void invalidate();
    },
    onError: (e) => {
      setOkMsg(null);
      setError(e.message);
    },
  });

  const deletePanel = useMutation({
    mutationFn: () =>
      api.adminDeletePromoterPanel({ adminToken: token, panelId: panel.id }),
    onSuccess: () => void invalidate(),
    onError: (e) => setError(e.message),
  });

  return (
    <li className="rounded-2xl bg-[var(--surface-2)] p-4 ring-1 ring-[var(--border)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            {panel.userName}{" "}
            <span className="font-normal text-[var(--dim)]">{panel.userEmail}</span>
          </p>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            Panel ID:{" "}
            <span className="font-semibold text-[var(--text)]">{panel.loginId}</span>
            {" · "}Created {fmtDate(panel.createdAt)}
          </p>
          <span
            className={`mt-2 inline-block rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${
              panel.suspended
                ? "bg-red-50 text-red-700 ring-red-200"
                : "bg-[#fff3e5] text-[#f77419] ring-[#ffd9b8]"
            }`}
          >
            {panel.suspended ? "Panel OFF — suspended" : "Panel ON"}
          </span>
        </div>
        <div className="flex gap-4 text-right">
          <div>
            <p className="font-display text-lg font-bold text-[var(--brand)]">
              {panel.totalInvites}
            </p>
            <p className="text-xs text-[var(--dim)]">Invites</p>
          </div>
          <div>
            <p className="font-display text-lg font-bold text-[var(--brand)]">
              {panel.validInvites}
            </p>
            <p className="text-xs text-[var(--dim)]">Valid</p>
          </div>
          <div>
            <p className="font-display text-lg font-bold text-[var(--brand)]">
              {fmt(panel.totalCommissionCents)}
            </p>
            <p className="text-xs text-[var(--dim)]">Commission</p>
          </div>
          {panel.heldCommissionCents > 0 && (
            <div>
              <p className="font-display text-lg font-bold text-[var(--brand)]">
                {fmt(panel.heldCommissionCents)}
              </p>
              <p className="text-xs text-[var(--dim)]">Held</p>
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex-1">
          <span className={labelCls}>New password</span>
          <input
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            type="text"
            placeholder="At least 8 characters"
            autoComplete="off"
            className={fieldCls}
          />
        </label>
        <button
          type="button"
          disabled={newPassword.length < 8 || changePassword.isPending}
          onClick={() => changePassword.mutate()}
          className="flex items-center justify-center gap-2 rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {Icons.edit("h-4 w-4")}
          {changePassword.isPending ? "Changing…" : "Change password"}
        </button>
        <button
          type="button"
          disabled={setSuspended.isPending}
          onClick={() => setSuspended.mutate(!panel.suspended)}
          className={`flex items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold ring-1 transition disabled:opacity-60 ${
            panel.suspended
              ? "bg-[var(--brand)] text-white ring-[var(--brand)] hover:bg-[var(--brand-deep)]"
              : "bg-[var(--surface)] text-red-700 ring-red-200 hover:bg-red-50"
          }`}
        >
          {setSuspended.isPending
            ? "Saving…"
            : panel.suspended
              ? "Turn panel ON"
              : "Suspend panel"}
        </button>
        {confirmDelete ? (
          <span className="flex gap-2">
            <button
              type="button"
              disabled={deletePanel.isPending}
              onClick={() => deletePanel.mutate()}
              className="flex items-center gap-2 rounded-full bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-red-700 disabled:opacity-60"
            >
              {Icons.trash("h-4 w-4")}
              {deletePanel.isPending ? "Deleting…" : "Yes, delete panel"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="rounded-full bg-[var(--surface)] px-5 py-2.5 text-sm font-semibold ring-1 ring-[var(--border)]"
            >
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="flex items-center justify-center gap-2 rounded-full bg-[var(--surface)] px-5 py-2.5 text-sm font-semibold text-red-700 ring-1 ring-red-200 transition hover:bg-red-50"
          >
            {Icons.trash("h-4 w-4")} Delete panel
          </button>
        )}
      </div>
      {confirmDelete && (
        <p className="mt-2 text-xs font-medium text-red-700">
          This deletes only the panel login. {panel.userName}&rsquo;s TapOne
          account, invites and commission stay as they are.
        </p>
      )}
      {error && <p className="mt-2 text-sm font-medium text-red-700">{error}</p>}
      {okMsg && (
        <p className="mt-2 text-sm font-medium text-[#b45f06] dark:text-[#ffb37a]">{okMsg}</p>
      )}
    </li>
  );
}

// Admin → Settings → Route words (owner order 2026-12-12): the owner
// can change the Admin link word and the promoter panel link word
// himself. The old word stops
// working as soon as the new one is saved — hence the clear warning
// to note the new word before saving.
export function RouteWordsCard({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const routeWords = useQuery({
    queryKey: ["admin-route-words", token],
    queryFn: () => api.adminGetRouteWords({ adminToken: token }),
  });
  const [adminWord, setAdminWord] = useState("");
  const [panelWord, setPanelWord] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A save jumps the hash to the new Admin word and remounts Admin;
  // the confirmation message survives that jump via sessionStorage.
  const [okMsg, setOkMsg] = useState<string | null>(() => {
    try {
      const saved = window.sessionStorage.getItem("tapone3.routeWordsMsg");
      if (saved) window.sessionStorage.removeItem("tapone3.routeWordsMsg");
      return saved;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (routeWords.data && !hydrated) {
      setAdminWord(routeWords.data.adminRouteWord);
      setPanelWord(routeWords.data.panelRouteWord);
      setHydrated(true);
    }
  }, [routeWords.data, hydrated]);

  const origin = getSiteOrigin();
  const save = useMutation({
    mutationFn: () =>
      api.adminUpdateRouteWords({
        adminToken: token,
        adminRouteWord: adminWord.trim().toLowerCase(),
        panelRouteWord: panelWord.trim().toLowerCase(),
      }),
    onSuccess: (data) => {
      setError(null);
      setAdminWord(data.adminRouteWord);
      setPanelWord(data.panelRouteWord);
      const msg = `Saved. Admin link is now ${origin}/#/${data.adminRouteWord} and the promoter panel link is ${origin}/#/${data.panelRouteWord}. The old words no longer work.`;
      setOkMsg(msg);
      try {
        window.sessionStorage.setItem("tapone3.routeWordsMsg", msg);
      } catch {
        /* storage unavailable */
      }
      queryClient.setQueryData(["admin-route-words", token], data);
      // Stay inside Admin: the old word stopped working the moment
      // the save landed, so jump straight to the new Admin link
      // instead of dropping the owner on the homepage.
      window.location.hash = `#/${data.adminRouteWord}`;
    },
    onError: (e) => {
      setOkMsg(null);
      setError(e.message);
    },
  });

  return (
    <section
      id="set-route-words"
      className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
    >
      <h2 className="font-display text-lg font-semibold">Route words</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        The secret words in your links. Admin opens at{" "}
        <code className="font-semibold text-[var(--text)]">
          {origin}/#/{routeWords.data?.adminRouteWord ?? ""}
        </code>{" "}
        and the promoter panel at{" "}
        <code className="font-semibold text-[var(--text)]">
          {origin}/#/{routeWords.data?.panelRouteWord ?? ""}
        </code>
        . You can change both words here whenever you want.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <label>
          <span className={labelCls}>Admin link word</span>
          <input
            id="set-admin-route-word"
            value={adminWord}
            onChange={(e) => setAdminWord(e.target.value)}
            placeholder="admin link word"
            autoComplete="off"
            className={fieldCls}
          />
          <span className="mt-1 block break-all text-xs text-[var(--dim)]">
            New Admin link: {origin}/#/{adminWord.trim().toLowerCase() || "…"}
          </span>
        </label>
        <label>
          <span className={labelCls}>Promoter panel link word</span>
          <input
            id="set-panel-route-word"
            value={panelWord}
            onChange={(e) => setPanelWord(e.target.value)}
            placeholder="panel link word"
            autoComplete="off"
            className={fieldCls}
          />
          <span className="mt-1 block break-all text-xs text-[var(--dim)]">
            New panel link: {origin}/#/{panelWord.trim().toLowerCase() || "…"}
          </span>
        </label>
      </div>
      {(routeWords.data?.adminRouteWord === "ahmee" ||
        routeWords.data?.panelRouteWord === "panel") && (
        <p className="mt-3 rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-100">
          Your link word is still the starting word, which anyone can
          guess. Change it to your own secret word below and save.
        </p>
      )}
      <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
        Warning: note the new words before saving. As soon as you save, the old
        links stop working. If you forget the new Admin word, you will not be
        able to open this panel. Words must be 3-30 characters: lowercase
        letters, numbers and hyphens only, and the two words must be different.
      </p>
      {error && (
        <p className="mt-3 rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-100">
          {error}
        </p>
      )}
      {okMsg && (
        <p className="mt-3 rounded-2xl bg-[#fff3e5] dark:bg-[#332619] px-4 py-3 text-sm font-medium text-[#9a6200] dark:text-[#ffb37a] ring-1 ring-[#ffd9b3] dark:ring-[#4a3524]">
          {okMsg}
        </p>
      )}
      <button
        type="button"
        disabled={!adminWord.trim() || !panelWord.trim() || save.isPending}
        onClick={() => save.mutate()}
        className="mt-4 rounded-full bg-[var(--brand)] px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
      >
        {save.isPending ? "Saving…" : "Save route words"}
      </button>
    </section>
  );
}

// Admin → Settings → Health link (fix #58, owner order 2026-12-16):
// the real health page answers at /<word> (generated secret word,
// fresh audit #25 — never a guessable default) — 200
// only when the database and website files are truly working. The
// owner can change the end word here whenever he wants; the old
// link stops answering the moment the new word is saved.
export function HealthLinkCard({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const health = useQuery({
    queryKey: ["admin-health-word", token],
    queryFn: () => api.adminGetHealthWord({ adminToken: token }),
  });
  const [word, setWord] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const { copyState, copy } = useCopyFeedback();

  useEffect(() => {
    if (health.data && !hydrated) {
      setWord(health.data.healthWord);
      setHydrated(true);
    }
  }, [health.data, hydrated]);

  const origin = getSiteOrigin();
  const currentLink = health.data ? `${origin}/${health.data.healthWord}` : null;
  const save = useMutation({
    mutationFn: () =>
      api.adminUpdateHealthWord({
        adminToken: token,
        healthWord: word.trim().toLowerCase(),
      }),
    onSuccess: (data) => {
      setError(null);
      setWord(data.healthWord);
      setOkMsg(
        `Saved. Your health link is now ${origin}/${data.healthWord}. The old link no longer answers.`,
      );
      queryClient.setQueryData(["admin-health-word", token], (prev: typeof health.data) =>
        prev ? { ...prev, healthWord: data.healthWord } : prev,
      );
    },
    onError: (e) => {
      setOkMsg(null);
      setError(e.message);
    },
  });

  return (
    <section
      id="set-health-link"
      className="rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
    >
      <h2 className="font-display text-lg font-semibold">Health link</h2>
      <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
        Open this link any time to check the website is really running:{" "}
        {currentLink ? (
          <code className="font-semibold text-[var(--text)]">{currentLink}</code>
        ) : (
          <span className="font-semibold text-[var(--text)]">
            {health.isError ? "could not load — try again below" : "loading…"}
          </span>
        )}.
        It says <code className="font-semibold text-[var(--text)]">"status":"ok"</code>{" "}
        only when the database and website are working. You can change the
        end word here whenever you want.
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <a
          href={currentLink ?? "#"} aria-disabled={!currentLink} onClick={(e) => { if (!currentLink) e.preventDefault(); }}
          target="_blank"
          rel="noreferrer"
          className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
        >
          Open health link
        </a>
        <button
          type="button"
          disabled={!currentLink} onClick={() => currentLink && copy(currentLink)}
          className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-semibold ring-1 ring-[var(--border)]"
        >
          {copyState === "copied"
            ? "Copied"
            : copyState === "failed"
              ? "Copy failed"
              : "Copy health link"}
        </button>
      </div>
      <div className="mt-4 max-w-md">
        <label>
          <span className={labelCls}>Health link end word</span>
          <input
            id="set-health-word"
            value={word}
            onChange={(e) => setWord(e.target.value)}
            placeholder="your secret word"
            autoComplete="off"
            className={fieldCls}
          />
          <span className="mt-1 block break-all text-xs text-[var(--dim)]">
            New health link: {origin}/{word.trim().toLowerCase() || "…"}
          </span>
        </label>
      </div>
      {health.data?.healthWord === "health" && (
        <p className="mt-3 rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-100">
          Your health link word is still the starting word, which anyone
          can guess. Change it to your own secret word below and save.
        </p>
      )}
      {health.data?.healthGraceUntil ? (
        <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
          Your old plain /health link still answers until{" "}
          {new Date(health.data.healthGraceUntil).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}{" "}
          so your keep-alive / monitor does not break. Point it to the
          secret health link above before that date — after it, /health
          stops answering.
        </p>
      ) : null}
      <p className="mt-3 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
        Warning: note the new word before saving. As soon as you save, the
        old health link stops answering. Words must be 3-30 characters:
        lowercase letters, numbers and hyphens only, and different from your
        Admin and panel link words.
      </p>
      {error && (
        <p className="mt-3 rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-100">
          {error}
        </p>
      )}
      {okMsg && (
        <p className="mt-3 rounded-2xl bg-[#fff3e5] dark:bg-[#332619] px-4 py-3 text-sm font-medium text-[#9a6200] dark:text-[#ffb37a] ring-1 ring-[#ffd9b3] dark:ring-[#4a3524]">
          {okMsg}
        </p>
      )}
      <button
        type="button"
        disabled={!word.trim() || save.isPending}
        onClick={() => save.mutate()}
        className="mt-4 rounded-full bg-[var(--brand)] px-6 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
      >
        {save.isPending ? "Saving…" : "Save health link word"}
      </button>
      <div className="mt-6 border-t border-[var(--border)] pt-5">
        <h3 className="font-display text-base font-semibold">
          Country protection (Cloudflare origin secret)
        </h3>
        {health.data?.originSecretConfigured ? (
          <p className="mt-2 rounded-2xl bg-[#fff3e5] dark:bg-[#332619] px-4 py-3 text-sm font-medium text-[#9a6200] dark:text-[#ffb37a] ring-1 ring-[#ffd9b3] dark:ring-[#4a3524]">
            Done — the origin secret is set on the server. A visitor who
            reaches the origin directly can no longer fake their country
            or hide the VPN flag.
          </p>
        ) : (
          <>
            <p className="mt-2 rounded-2xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900 ring-1 ring-amber-200">
              Not set yet. Until this is done, someone who reaches the
              origin address directly could fake their country and hide
              the VPN flag. Do these steps once:
            </p>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-[var(--dim)]">
              <li>
                Make one long random secret (at least 32 characters) and
                keep it private — never share it or put it on the site.
              </li>
              <li>
                Cloudflare → tapone.store → Rules → Transform Rules →
                Modify Request Header → Create rule. When incoming
                requests match: Hostname equals{" "}
                <code className="font-semibold text-[var(--text)]">
                  www.tapone.store
                </code>{" "}
                (add the same rule for tapone.store too). Then: Set static
                header{" "}
                <code className="font-semibold text-[var(--text)]">
                  x-tapone-origin-secret
                </code>{" "}
                to your secret. Deploy the rule.
              </li>
              <li>
                FadeHost → your TapOne app → Environment variables: add{" "}
                <code className="font-semibold text-[var(--text)]">
                  CLOUDFLARE_ORIGIN_SECRET
                </code>{" "}
                with exactly the same secret value, then redeploy once.
              </li>
              <li>
                Come back here — this box turns orange when the server sees
                the secret. Order matters: Cloudflare rule first, FadeHost
                second, so real visitors are never treated as direct.
              </li>
            </ol>
          </>
        )}
      </div>
    </section>
  );
}
