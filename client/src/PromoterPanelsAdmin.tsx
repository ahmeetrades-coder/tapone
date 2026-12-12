import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { FlagImg, Icons, fmt, fmtDate, getSiteOrigin } from "./lib";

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

export function PromoterPanelsTab({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const panels = useQuery({
    queryKey: ["admin-promoter-panels", token],
    queryFn: () => api.adminListPromoterPanels({ adminToken: token }),
  });
  const routeWords = useQuery({
    queryKey: ["route-words"],
    queryFn: () => api.getRouteWords({}),
  });
  const panelLink = `${getSiteOrigin()}/#/${routeWords.data?.panelRouteWord ?? "panel"}`;

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchUser[] | null>(null);
  const [picked, setPicked] = useState<SearchUser | null>(null);
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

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
      <h1 className="font-display text-2xl font-bold">Promoter Panels</h1>
      <p className="mt-1 max-w-3xl text-sm leading-relaxed text-[var(--dim)]">
        Make a statistics panel for a user who brings many invites. Search the
        user, pick them, and set the panel ID and password yourself. They open
        the panel link, sign in with that ID and password, and see their
        invites, valid invites and commission. One panel per user. The panel
        link word can be changed in Settings → Route words.
      </p>

      <section className="mt-5 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 className="font-display text-lg font-semibold">Panel link for promoters</h2>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <code className="flex-1 truncate rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm">
            {panelLink}
          </code>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(panelLink).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              });
            }}
            className="rounded-full bg-[var(--brand)] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)]"
          >
            {copied ? "Copied!" : "Copy link"}
          </button>
        </div>
        <p className="mt-2 text-xs text-[var(--dim)]">
          The same link works for every promoter — their own panel ID and
          password open only their own panel.
        </p>
      </section>

      <section
        id="promoter-create"
        className="mt-4 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6"
      >
        <h2 className="font-display text-lg font-semibold">Create a panel</h2>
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

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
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
          <label>
            <span className={labelCls}>Panel password (you set this)</span>
            <input
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="text"
              placeholder="At least 6 characters"
              autoComplete="off"
              className={fieldCls}
            />
            <span className="mt-1 block text-xs text-[var(--dim)]">
              Give this password to the promoter yourself. It is stored safely
              hashed and never shown again.
            </span>
          </label>
        </div>

        {error && (
          <p className="mt-4 rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700 ring-1 ring-red-100">
            {error}
          </p>
        )}
        {okMsg && (
          <p className="mt-4 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800 ring-1 ring-emerald-100">
            {okMsg}
          </p>
        )}

        <button
          type="button"
          disabled={!picked || !loginId.trim() || password.length < 6 || create.isPending}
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
      </section>

      <section className="mt-4 rounded-3xl bg-[var(--surface)] p-5 ring-1 ring-[var(--border)] sm:p-6">
        <h2 className="font-display text-lg font-semibold">
          All panels{panels.data ? ` (${panels.data.panels.length})` : ""}
        </h2>
        {panels.isPending ? (
          <p className="mt-3 text-sm text-[var(--dim)]">Loading…</p>
        ) : panels.error ? (
          <p className="mt-3 text-sm font-medium text-red-700">
            {panels.error.message}
          </p>
        ) : panels.data && panels.data.panels.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            No promoter panels yet. Create the first one above.
          </p>
        ) : (
          <ul className="mt-4 space-y-3">
            {panels.data?.panels.map((p) => (
              <PanelAdminRow key={p.id} token={token} panel={p} />
            ))}
          </ul>
        )}
      </section>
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
        </div>
        <div className="flex gap-4 text-right">
          <div>
            <p className="font-display text-lg font-bold text-[var(--brand)]">
              {panel.totalInvites}
            </p>
            <p className="text-[11px] text-[var(--dim)]">Invites</p>
          </div>
          <div>
            <p className="font-display text-lg font-bold text-[var(--brand)]">
              {panel.validInvites}
            </p>
            <p className="text-[11px] text-[var(--dim)]">Valid</p>
          </div>
          <div>
            <p className="font-display text-lg font-bold text-[var(--brand)]">
              {fmt(panel.totalCommissionCents)}
            </p>
            <p className="text-[11px] text-[var(--dim)]">Commission</p>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex-1">
          <span className={labelCls}>New password</span>
          <input
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            type="text"
            placeholder="At least 6 characters"
            autoComplete="off"
            className={fieldCls}
          />
        </label>
        <button
          type="button"
          disabled={newPassword.length < 6 || changePassword.isPending}
          onClick={() => changePassword.mutate()}
          className="flex items-center justify-center gap-2 rounded-full bg-[var(--brand)] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
        >
          {Icons.edit("h-4 w-4")}
          {changePassword.isPending ? "Changing…" : "Change password"}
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
        <p className="mt-2 text-sm font-medium text-emerald-700">{okMsg}</p>
      )}
    </li>
  );
}

// Admin → Settings → Route words (owner order 2026-12-12): the owner
// can change the Admin link word (default "ahmee") and the promoter
// panel link word (default "panel") himself. The old word stops
// working as soon as the new one is saved — hence the clear warning
// to note the new word before saving.
export function RouteWordsCard({ token }: { token: string }) {
  const queryClient = useQueryClient();
  const routeWords = useQuery({
    queryKey: ["route-words"],
    queryFn: () => api.getRouteWords({}),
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
      queryClient.setQueryData(["route-words"], data);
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
          {origin}/#/{routeWords.data?.adminRouteWord ?? "ahmee"}
        </code>{" "}
        and the promoter panel at{" "}
        <code className="font-semibold text-[var(--text)]">
          {origin}/#/{routeWords.data?.panelRouteWord ?? "panel"}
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
            placeholder="ahmee"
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
            placeholder="panel"
            autoComplete="off"
            className={fieldCls}
          />
          <span className="mt-1 block break-all text-xs text-[var(--dim)]">
            New panel link: {origin}/#/{panelWord.trim().toLowerCase() || "…"}
          </span>
        </label>
      </div>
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
        <p className="mt-3 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800 ring-1 ring-emerald-100">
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
