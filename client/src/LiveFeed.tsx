// Public live feed + Top 100 earners (TapOne data only).
// Used on the pre-login homepage (App.tsx) and inside the signed-in
// dashboard (Dashboard.tsx). No login needed, no token is sent, and the
// server returns full names (owner order 2026-12-19) + pictures + country flags only — never
// email, IP, country names or account IDs. No contests, no prizes: Top
// 100 is a plain ranking
// by lifetime earnings.
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { FlagBadge, SafeImage, fmt, fmtSigned, letterAvatarBg, localeForLang, type LetterAvatar } from "./lib";
import { tf, useLang, useT, useTf, type Lang } from "./i18n";

// Relative time ("28m ago") — Latest completed rows ONLY, matching the
// owner's reference screenshots (2026-12-06). Local to this file on purpose:
// fmtTime in lib.tsx still shows clock time ("7:15 AM") and must keep
// working wherever it is used. Exported so the dashboard History section
// can reuse it (Demo 7 patch). Fix #7: the words follow the signed-in
// language (the pre-login homepage has no LangContext, so it stays
// English), and a broken date shows nothing instead of "NaNd ago".
export function fmtTimeAgo(iso: string, lang: Lang = "en"): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diffMs)) return "";
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return tf(lang, "just now");
  // Fix 28: the number in the language's own digits/andaaz.
  const num = (n: number) =>
    new Intl.NumberFormat(localeForLang(lang)).format(n);
  if (mins < 60) return tf(lang, "{0}m ago", num(mins));
  const hours = Math.floor(mins / 60);
  if (hours < 24) return tf(lang, "{0}h ago", num(hours));
  const days = Math.floor(hours / 24);
  return tf(lang, "{0}d ago", num(days));
}

// Error + retry (fresh audit #15): a failed load must never look
// like "nothing here yet". Same words/style as the dashboard's
// ErrorRetry; local because LiveFeed also renders pre-login.
function FeedErrorRetry({ onRetry, fetching }: { onRetry: () => void; fetching?: boolean }) {
  const t = useT();
  return (
    <div className="mt-4 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center">
      <p className="text-sm text-[var(--dim)]">{t("This could not be loaded just now.")}</p>
      <button
        type="button"
        onClick={onRetry}
        disabled={fetching}
        className="mt-3 rounded-full bg-[#f77419] px-6 py-2.5 font-display text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"
      >
        {fetching ? t("Trying again…") : t("Try again")}
      </button>
    </div>
  );
}

type LiveItem = ApiResponse<typeof api, "getLiveCompletions">["items"][number];
type TopItem = ApiResponse<typeof api, "getTopEarners">["items"][number];

function Avatar({
  pictureUrl,
  name,
  size,
  flagEmoji,
  letterAvatar,
}: {
  pictureUrl: string | null | undefined;
  name: string;
  size: "md" | "lg";
  flagEmoji?: string | null;
  letterAvatar?: LetterAvatar;
}) {
  const cls =
    size === "lg"
      ? "h-11 w-11 text-base"
      : "h-10 w-10 text-sm";
  const inner = pictureUrl ? (
    <SafeImage
      src={pictureUrl}
      alt={name}
      className={`${cls} shrink-0 rounded-full object-cover ring-1 ring-[var(--border)]`}
      loading="lazy"
    />
  ) : letterAvatar ? (
    <span
      className={`${cls} flex shrink-0 items-center justify-center rounded-full ${letterAvatarBg(letterAvatar.colorIndex)} avatar-letter font-extrabold text-white ring-1 ring-[var(--border)]`}
      aria-hidden="true"
    >
      {letterAvatar.letter}
    </span>
  ) : (
    <span
      className={`${cls} flex shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] avatar-letter font-extrabold text-[var(--brand)] ring-1 ring-[var(--border)]`}
      aria-hidden="true"
    >
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
  return (
    <span className="relative shrink-0">
      {inner}
      {/* Badge follows the avatar size so the total badge stays ~1/3
          of the avatar (reference ratio): 40px avatar -> sm, 44px -> md. */}
      <FlagBadge flagEmoji={flagEmoji} size={size === "lg" ? "md" : "sm"} />
    </span>
  );
}

// Big square item image (owner order 2026-12-06). White-box fix
// 2026-12-19: no cream box/ring behind the image — a partner logo
// with baked white background blends into the card (multiply),
// logo only; dark mode keeps a light pill so dark logos stay
// readable. Same treatment as MethodLogo.
// Measured from the owner's reference screenshots (828px wide phone):
// the item box is ~137px = ~16.7% of screen width. TapOne's card inner
// width on a 390px phone is ~326px, so h-14 w-14 (56px, ~17%) matches
// the reference proportion. Rounded corners + ring kept, same as before.
function OfferThumb({
  imageUrl,
  name,
}: {
  imageUrl: string | null | undefined;
  name: string;
}) {
  if (imageUrl) {
    return (
      <SafeImage
        src={imageUrl}
        alt={name}
        className="h-14 w-14 shrink-0 rounded-xl object-contain mix-blend-multiply dark:bg-white/90 dark:p-1 dark:mix-blend-normal"
        loading="lazy"
      />
    );
  }
  return (
    <span
      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-2)] font-display text-xl font-extrabold text-[var(--brand)] ring-1 ring-[var(--border)]"
      aria-hidden="true"
    >
      {(name || "?").slice(0, 1).toUpperCase()}
    </span>
  );
}

export function LiveCompletionsFeed() {
  const lang = useLang();
  const t = useT();
  const tf = useTf();
  const q = useQuery({
    queryKey: ["live-completions"],
    queryFn: () => api.getLiveCompletions({}),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
  const items: LiveItem[] = q.data?.items ?? [];
  return (
    <section className="mt-8" aria-label={t("Latest completed")}>
      <h2 className="font-display text-xl font-extrabold">
        {t("Latest completed")}
      </h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {t("The newest offers, surveys and games completed by TapOne users — live for everyone to see.")}
      </p>
      {q.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">{t("Loading…")}</p>
      ) : q.isError && !q.data ? (
        <FeedErrorRetry onRetry={() => void q.refetch()} fetching={q.isFetching} />
      ) : items.length > 0 ? (
        <ul className="mt-4 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
          {items.map((i) => (
            // Display-only row (owner order 2026-12-06): NO Start button,
            // NO onClick, NO link — clicking opens nothing. Layout matches
            // the reference screenshots: big item image left, title middle,
            // orange amount + relative time ("28m ago") on the right.
            // The user's avatar + flag + first name stay in the row —
            // TapOne's live social proof, never ordered removed.
            <li key={i.id} className="flex items-center justify-between gap-3 py-3">
              <span className="flex min-w-0 flex-1 items-center gap-3">
                <Avatar pictureUrl={i.userPictureUrl} name={i.userName} size="md" flagEmoji={i.flagEmoji} letterAvatar={i.letterAvatar} />
                <OfferThumb imageUrl={i.imageUrl} name={i.title} />
                <span className="min-w-0">
                  <span className="block break-words text-[15px] font-semibold leading-snug">
                    {tf("{0} completed {1}", i.userName, i.title)}
                  </span>
                  <span className="block break-words text-xs text-[var(--dim)]">
                    {i.network} · {t(i.kind === "survey" ? "Survey" : "Offer")}
                  </span>
                </span>
              </span>
              <span className="max-w-[40%] shrink text-end">
                <span className="block whitespace-nowrap font-display text-base font-bold text-[var(--brand)]">
                  {fmtSigned(i.creditedCents)}
                </span>
                <span className="block text-xs text-[var(--dim)]">
                  {fmtTimeAgo(i.createdAt, lang)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">
          {t("Nothing completed yet — the latest completions will show up here.")}
        </p>
      )}
    </section>
  );
}

export function TopEarnersList() {
  const t = useT();
  const tf = useTf();
  const q = useQuery({
    queryKey: ["top-earners"],
    queryFn: () => api.getTopEarners({}),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const items: TopItem[] = q.data?.items ?? [];
  return (
    <section className="mt-8" aria-label={t("Top 100 earners")}>
      <h2 className="font-display text-xl font-extrabold">{t("Top 100 earners")}</h2>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {t("The users who earned the most on TapOne — total earning and total cashout for each.")}
      </p>
      {q.isPending ? (
        <p className="mt-4 text-sm text-[var(--dim)]">{t("Loading…")}</p>
      ) : q.isError && !q.data ? (
        <FeedErrorRetry onRetry={() => void q.refetch()} fetching={q.isFetching} />
      ) : items.length > 0 ? (
        <ul className="mt-4 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 ring-1 ring-[var(--border)]">
          {items.map((u) => (
            <li key={u.rank} className="flex items-center gap-3 py-3">
              <span className="w-8 shrink-0 text-center font-display text-base font-extrabold text-[var(--brand)]">
                {u.rank}
              </span>
              <Avatar pictureUrl={u.pictureUrl} name={u.name} size="md" flagEmoji={u.flagEmoji} letterAvatar={u.letterAvatar} />
              <span className="min-w-0 flex-1 break-words text-[15px] font-semibold leading-snug sm:text-base">
                {u.name}
              </span>
              <span className="min-w-0 max-w-[45%] shrink text-end">
                <span className="block whitespace-nowrap font-display text-sm font-bold text-[var(--brand)]">
                  {fmt(u.totalEarnedCents)}
                </span>
                <span className="block break-words text-xs text-[var(--dim)]">
                  {tf("earned · {0} cashed out", fmt(u.totalCashoutCents))}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 rounded-2xl border-2 border-dashed border-[var(--border)] bg-[var(--surface)] px-5 py-8 text-center text-sm text-[var(--dim)]">
          {t("No earners yet — complete offers, surveys and games to get on this list.")}
        </p>
      )}
    </section>
  );
}

export function LiveCashoutTab() {
  const t = useT();
  // Demo 5 Big Cards (owner pick 2026-12-08, Live Cashout only): soft
  // white page background, 30px plain heading (no underline
  // bar). Rows stay EXACTLY live size (owner correction 2026-12-08 —
  // cards/rows are perfect as they are). LiveCompletionsFeed and
  // TopEarnersList are shared with the pre-login homepage, so they
  // are NOT touched — only this tab's wrapper and heading change.
  return (
    <div
      className="mx-[-12px] -mt-4 px-4 pb-[22px] pt-[18px] sm:mx-[-16px] sm:-mt-5 lg:-mt-8"
    >
      <h1 className="font-display text-[30px] font-bold">
        {t("Live Cashout")}
      </h1>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {t("See what other TapOne users are completing and cashing out, live.")}
      </p>
      <LiveCompletionsFeed />
      <TopEarnersList />
      {/* No Withdraw button under Top 100 (owner order 2026-12-19 —
          it was added without being asked; Withdraw lives in its
          own tab). */}
    </div>
  );
}
