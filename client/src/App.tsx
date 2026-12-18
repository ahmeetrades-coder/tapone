import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import {
Icons,
COUNTRIES,
captureReferralCode,
clearReferralCode,
applyThemeMode,
consumeGoogleRedirectResult,
getThemeMode,
isAuthError,
FlagBadge,
getSessionToken,
letterAvatarBg,
loadGoogleIdentity,
renderGoogleButton,
setSessionToken,
useEscapeClose,
useMenuKeyboard,
  SafeImage,
  SkipLink,
  PasswordInput,
  scrollBehavior,
  responsiveSrcSet,
} from "./lib";
import type { DashboardTab } from "./Dashboard";
import { ensureClickAdsArmed } from "./clickAds";
import { PRE_LOGIN_LANG_KEY, PRE_LOGIN_LANG_NAMES, normalizePreLoginLang, setPreLoginFullDict, tp, type PreLoginLang } from "./preLoginI18n";
// Retest #20: Dashboard (with i18n dictionaries + LiveFeed) loads
// only after sign-in, so homepage visitors no longer download it.
// Click Ads preload stays via the small clickAds module above.
// Admin and Promoter Panel load only when their route opens, so the
// sign-in page and dashboard bundle stay light (speed, no look change).
const Dashboard = lazy(() =>
  import("./Dashboard").then((m) => ({ default: m.Dashboard })),
);
const Admin = lazy(() => import("./Admin").then((m) => ({ default: m.Admin })));
const PromoterPanel = lazy(() =>
  import("./PromoterPanel").then((m) => ({ default: m.PromoterPanel })),
);
import squirrelLogoSmall from "./assets/squirrel-logo-small.webp";


type HomeData = ApiResponse<typeof api, "getPublicHome">;
type ContentItem = HomeData["featuredGames"][number];

export type StaticPage = "about" | "privacy" | "terms" | "contact" | "faq" | "cookies" | "forum" | "testimonials" | "careers";

// Footer pages (owner order 2026-12-13): every About/Info footer link
// opens as its OWN page at its own hash (#/faq, #/privacy, …) — the
// sign-in hero is replaced, not left above the content — and Back
// (button or browser) returns to the sign-in page where the user was.
const STATIC_HASH_PAGES: Record<string, StaticPage> = {
  "#/faq": "faq",
  "#/privacy": "privacy",
  "#/cookies": "cookies",
  "#/terms": "terms",
  "#/forum": "forum",
  "#/testimonials": "testimonials",
  "#/careers": "careers",
};

// Pre-login amounts are always USD (owner order 2026-12-02) — the
// carousel shows dollars, with trailing zeros
// trimmed the way Playtime card prices are shown ($10, $2.45).
function fmtGamePrice(cents: number): string {
  const v = (cents / 100).toFixed(2);
  return "$" + v.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}
// Pre-login display money (owner order 2026-12-18): English = USD;
// choosing the IP country's language shows that country's currency
// converted at the real FX rate (server, fallback snapshot). Stored
// amounts stay USD cents — display only.
export type PreMoney = { currency: string; rate: number };
export function fmtPreMoney(cents: number, money: PreMoney | null): string {
  if (!money || money.currency === "USD" || !(money.rate > 0)) return fmtGamePrice(cents);
  try {
    const converted = (cents / 100) * money.rate;
    return new Intl.NumberFormat("en", {
      style: "currency", currency: money.currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: converted >= 100 ? 0 : 2,
    }).format(converted);
  } catch {
    return fmtGamePrice(cents);
  }
}

type ManyWaysGame = ApiResponse<typeof api, "getManyWaysGames">["games"][number];

// Sign-in page games carousel (owner order 2026-12-02): the landing page's game
// carousel — a card with the game picture, the
// name below it, and the payout below the name, same look and box size.
// It AUTO-ADVANCES on its own (one card every 2.5s, wrapping to the
// start) AND the user can swipe/scroll it manually — touching it pauses
// the auto-advance, and it resumes a few seconds after the user lets go.
// Tapping a game takes the user to sign-in: earning needs an account.
// FIX 2026-12-03 (owner-reported): the old auto-advance used relative
// scrollBy + snap-mandatory, which mobile Safari fights — the carousel
// barely moved on phones and never resumed after a swipe. Now it scrolls
// to an exact card position (index-based scrollTo) with snap-proximity,
// and the index re-syncs from where the user stopped swiping, so the
// next auto step continues from there instead of jumping back.
// SPEED 2026-12-04 (owner order): 2.5s per card felt too slow on mobile
// and laptop — first step after 1s, then one card every 1.5s.
// FIX 2026-12-04 (owner-reported, mobile only): two defects. (1) The
// 6th/7th games never came forward — the last auto step aimed past the
// end of the track and snap dragged it back to the 5th card; now the
// last step lands exactly at the end with snap off. (2) Mobile felt
// slow — every touch paused auto-play for 6s, and a page scroll on a
// phone fires touchcancel, not touchend, so it never resumed early;
// a cancelled touch now resumes in 500ms too. Laptop was fine because
// it has no touch, so nothing paused it.
function ManyWaysToEarn({ games, money }: { games: ManyWaysGame[]; money: PreMoney | null }) {
  // Smooth endless auto-scroll (owner order 2026-12-13): on laptop
  // all 7 cards fit in one row, so the old step carousel never moved
  // and looked static. Now the row glides continuously on every
  // screen — the list is duplicated once and the scroll wraps
  // seamlessly at the halfway point. Hover or touch pauses it;
  // lifting the finger / moving the mouse away resumes. Card size
  // unchanged; tapping a card still goes to sign-up.
  const trackRef = useRef<HTMLDivElement>(null);
  const pausedRef = useRef(false);
  // Retest #10: keyboard focus inside the row and the row being
  // off-screen both pause the glide (rAF also stops entirely
  // off-screen instead of measuring layout every frame).
  const focusWithinRef = useRef(false);
  const onScreenRef = useRef(true);
  const resumeRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Glide position kept as a float here: some mobile browsers round
  // scrollLeft to whole pixels, so adding <1px per frame directly to
  // scrollLeft never accumulated and the row stood still.
  const posRef = useRef(0);

  // Full-bleed width WITHOUT the laptop scrollbar (fresh audit #9):
  // 100vw includes the classic scrollbar's width, so a w-screen row
  // ran ~15px wider than the visible page and its right edge sat
  // under the scrollbar (masked only by body overflow-x: clip).
  // Publish the real content width (clientWidth excludes the
  // scrollbar) as a CSS var the row below sizes from; the 100vw
  // fallback covers first paint / no-JS-var yet, and on phones
  // (overlay scrollbar) clientWidth == 100vw so nothing changes.
  useEffect(() => {
    const set = () =>
      document.documentElement.style.setProperty(
        "--tapone-client-w",
        `${document.documentElement.clientWidth}px`,
      );
    set();
    window.addEventListener("resize", set);
    window.visualViewport?.addEventListener("resize", set);
    return () => {
      window.removeEventListener("resize", set);
      window.visualViewport?.removeEventListener("resize", set);
    };
  }, []);

  useEffect(() => {
    const track = trackRef.current;
    if (!track || games.length === 0) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    let last = performance.now();
    // Cached set width (retest #10): reading offsetLeft every frame
    // forced layout each tick. Measure once, re-measure on resize.
    let setWidth = 0;
    const measure = () => {
      setWidth =
        (track.children[games.length] as HTMLElement | undefined)
          ?.offsetLeft ?? 0;
    };
    measure();
    window.addEventListener("resize", measure);
    const io =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              onScreenRef.current = entries[0]?.isIntersecting ?? true;
              last = performance.now();
            },
            { threshold: 0 },
          )
        : null;
    io?.observe(track);
    const tick = (now: number) => {
      const dt = Math.min(now - last, 64);
      last = now;
      if (
        !pausedRef.current &&
        !focusWithinRef.current &&
        onScreenRef.current &&
        !document.hidden
      ) {
        // One set's width = where the second copy's first card sits.
        // The list is tripled, so there is always a full set ahead
        // even on wide laptop screens (with only two copies the set
        // was narrower than the full-width row and the glide stopped).
        if (setWidth > 0) {
          // If the user swiped, continue from where they stopped.
          if (Math.abs(track.scrollLeft - posRef.current) > 2)
            posRef.current = track.scrollLeft;
          posRef.current += dt * 0.045; // ~45px per second, gentle glide
          if (posRef.current >= setWidth) posRef.current -= setWidth;
          track.scrollLeft = posRef.current;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", measure);
      io?.disconnect();
    };
  }, [games.length]);

  const pause = useCallback(() => {
    pausedRef.current = true;
    if (resumeRef.current) clearTimeout(resumeRef.current);
  }, []);
  const resumeSoon = useCallback(() => {
    if (resumeRef.current) clearTimeout(resumeRef.current);
    resumeRef.current = setTimeout(() => {
      pausedRef.current = false;
    }, 1200);
  }, []);
  const goSignup = useCallback(() => {
    document.getElementById("signup")?.scrollIntoView({ behavior: scrollBehavior() });
  }, []);
  // NO heading on this section (owner correction 2026-12-02): the
  // carousel shows with no title text at all above it.
  const tripled = [...games, ...games, ...games];
  return (
    // Option A full-bleed (owner 2026-12-15): the row breaks out of
    // the page padding and runs edge to edge on mobile and laptop,
    // so no white space shows at the left/right. Card size and the
    // glide loop are unchanged; nothing else on the page moves.
    <div
      className="overflow-hidden"
      style={{
        width: "var(--tapone-client-w, 100vw)",
        marginLeft: "calc(50% - var(--tapone-client-w, 100vw) / 2)",
      }}
    >
      <div
        ref={trackRef}
        onMouseEnter={pause}
        onMouseLeave={resumeSoon}
        onPointerDown={pause}
        onTouchStart={pause}
        onPointerUp={resumeSoon}
        onTouchEnd={resumeSoon}
        onPointerCancel={resumeSoon}
        onTouchCancel={resumeSoon}
        onFocus={() => {
          focusWithinRef.current = true;
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            focusWithinRef.current = false;
        }}
        className="mt-4 flex gap-3 overflow-x-auto pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tripled.map((g, i) => (
          <button
            key={`${g.key}-${i}`}
            type="button"
            aria-hidden={i >= games.length || undefined}
            tabIndex={i >= games.length ? -1 : undefined}
            onClick={goSignup}
            className="w-[120px] shrink-0 rounded-2xl bg-[var(--surface)] p-2 text-left ring-1 ring-[var(--border)] shadow-sm transition hover:ring-[var(--brand)] lg:w-[152px] lg:p-2.5"
          >
            {g.imageUrl ? (
              <SafeImage
                src={g.imageUrl}
                alt={g.title}
                loading="lazy"
                className="aspect-square w-full rounded-xl object-cover"
              />
            ) : (
              <div className="aspect-square w-full rounded-xl bg-[var(--surface-2)]" />
            )}
            <p className="mt-2 truncate text-[13px] font-normal leading-snug text-[var(--text)]">
              {g.title}
            </p>
            <p className="mt-0.5 truncate text-sm font-semibold text-[var(--brand)]">
              {fmtPreMoney(g.payoutCents, money)}
            </p>
          </button>
        ))}
      </div>
    </div>
  );
}

// Sign-in hero 3-games showcase (owner order 2026-12-13): replaces
// the hero "Start earning now" button + "Min. withdrawal" pill. The
// games are the Admin "Top sign-in games (3)" picks, chosen
// separately from the 7 carousel games (owner order 2026-12-13;
// the server falls back to the first 3 carousel games when no top
// picks are set). The first chosen game sits in
// the centre, bigger and
// raised; the 2nd and 3rd picks flank it with a gap between the
// cards (owner chose this first version 2026-12-13). Tapping a card scrolls
// to the sign-up card — earning needs an account. No ratings, no
// user counts, prices are the games' real feed prices.
function HeroGamesShowcase({ games, money }: { games: ManyWaysGame[]; money: PreMoney | null }) {
  const top = games.slice(0, 3);
  if (top.length === 0) return null;
  const ordered: ManyWaysGame[] =
    top.length === 3
      ? [top[1], top[0], top[2]].filter((g): g is ManyWaysGame => g != null)
      : top;
  const goSignup = () => {
    document.getElementById("signup")?.scrollIntoView({ behavior: scrollBehavior() });
  };
  return (
    <div className="mx-auto mt-7 flex w-full max-w-md items-end justify-center gap-3 sm:max-w-lg sm:gap-4 lg:mx-0 lg:mt-10 lg:max-w-none lg:gap-5">
      {ordered.map((g, i) => {
        const centre = ordered.length === 3 && i === 1;
        return (
          <button
            key={g.key}
            type="button"
            onClick={goSignup}
            className={`min-w-0 rounded-3xl bg-[var(--surface)] p-2 pb-3 text-left ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] sm:p-2.5 sm:pb-4 ${
              centre
                ? "flex-[1.2] shadow-[0_14px_34px_rgba(232,93,4,0.22)]"
                : "flex-1 shadow-md"
            }`}
          >
            {g.imageUrl ? (
              <SafeImage
                src={g.imageUrl}
                alt={g.title}
                loading="lazy"
                className="aspect-square w-full rounded-2xl object-cover"
              />
            ) : (
              <div className="aspect-square w-full rounded-2xl bg-[var(--surface-2)]" />
            )}
            <p
              className={`mt-2 truncate font-normal leading-snug text-[var(--text)] ${
                centre ? "text-[15px] sm:text-base lg:text-lg" : "text-sm sm:text-[15px] lg:text-base"
              }`}
            >
              {g.title}
            </p>
            <p
              className={`mt-0.5 truncate font-display font-bold text-[var(--brand)] ${
                centre ? "text-[clamp(13px,4.2vw,20px)] sm:text-2xl lg:text-3xl" : "text-[clamp(12px,3.8vw,18px)] sm:text-xl lg:text-2xl"
              }`}
            >
              {fmtPreMoney(g.payoutCents, money)}
            </p>
          </button>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------- sign-in card

export function SignInCard({
  googleClientId,
  googleLoadError,
  onRetryGoogleLoad,
  onSignedIn,
  compact,
  signupCount24h,
  signupsEnabled,
  lang = "en",
}: {
  lang?: PreLoginLang;
  // null = home data still loading (reserve the button space);
  // "" = loaded, Google not configured.
  googleClientId: string | null;
  // Home data failed before the client ID arrived: the placeholder
  // becomes a real retry button instead of sitting busy forever.
  googleLoadError?: boolean;
  onRetryGoogleLoad?: () => void;
  onSignedIn: (token: string) => void;
  compact?: boolean; onOpenLegal?: (page: "terms" | "privacy") => void;
  // "Sign ups in the last 24 hours" (owner order 2026-12-02): the
  // REAL count of verified signups in the last 24 hours, from
  // getPublicHome — null when the Admin toggle is OFF, so the line
  // shows nowhere at all. Exact number, never "+" and never rounded.
  signupCount24h?: number | null;
  // New signups emergency switch (owner fix #41): false only while
  // the owner has signups OFF — the card then says new signups are
  // paused. Existing users sign in exactly as before either way.
  signupsEnabled?: boolean;
}) {
  const [formError, setFormError] = useState<string | null>(null);
  const [blockedMsg, setBlockedMsg] = useState<string | null>(null);
  const gisRef = useRef<HTMLDivElement>(null);
  const gisSlotRef = useRef<HTMLDivElement>(null);
  const gisRenderedWidthRef = useRef(0);
  // The Google button loads silently with auto-retries (slow networks
  // must never see a setup/dev error box). Until Google's own button
  // renders, a clean "Continue with Google" placeholder sits in its
  // place; if every retry fails, tapping it retries again. Email
  // sign-in above always remains available either way.
  const [gisState, setGisState] = useState<"loading" | "ready" | "failed">("loading");
  const [gisAttempt, setGisAttempt] = useState(0);

  const signIn = useMutation({
    mutationFn: async (input: { idToken: string }) => {
      const referralCode = captureReferralCode() ?? undefined;
      return api.signInWithGoogle({
        ...input,
        referralCode,
        language: lang,
      });
    },
    onSuccess: (result) => {
      if (result.status === "ok" && result.token) {
        setSessionToken(result.token);
        clearReferralCode();
        onSignedIn(result.token);
      } else if (result.status === "blocked") {
        setBlockedMsg("blocked");
      } else if (result.status === "country_banned") {
        setBlockedMsg("country_banned");
      } else if (result.status === "signups_closed") {
        setBlockedMsg("signups_closed");
      }
    },
    onError: (error) => setFormError(error.message),
  });

  // ------------------------------------------------ email + password
  //
  // Email sign-up / login (owner order 2026-11-27; card redesign
  // 2026-12-13): the first card is an email field + "Start earning
  // now" + Google. The email is checked first — existing account
  // goes to log-in, new email goes to sign-up. Sign-up sends a
  // 6-digit code; the account activates only after the code is
  // typed in. No Terms/Privacy tick (owner order 2026-12-13; the
  // footer links remain).
  const [emailView, setEmailView] = useState<"main" | "code" | "forgot">("main");
  // The email form is a SECOND step: the main card takes the email
  // address, checks it, then opens this screen in log-in or sign-up
  // mode with the email prefilled. Google stays on the main card.
  const [showEmail, setShowEmail] = useState(false);
  const [codePurpose, setCodePurpose] = useState<"signup" | "reset">("signup");
  const [emailMode, setEmailMode] = useState<"login" | "signup">("login");
  const [emailUsername, setEmailUsername] = useState("");
  const [emailAddr, setEmailAddr] = useState("");
  const [emailPass, setEmailPass] = useState("");
  const [codeEmail, setCodeEmail] = useState("");
  const [code, setCode] = useState("");
  const [forgotEmail, setForgotEmail] = useState("");
  const [newPass, setNewPass] = useState("");
  const [emailInfo, setEmailInfo] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  // Retest #6: which field the error belongs to, so the input can
  // point at the message (aria-describedby / aria-invalid).
  const [emailErrorField, setEmailErrorField] = useState<string | null>(null);
  const fieldError = (field: string, msg: string) => {
    setEmailErrorField(field);
    setEmailError(msg);
  };
  const clearEmailError = () => {
    setEmailErrorField(null);
    setEmailError(null);
  };
  const errProps = (field: string) =>
    emailError && emailErrorField === field
      ? { "aria-invalid": true as const, "aria-describedby": "email-form-error" }
      : {};

  const signedInFromEmail = (result: { status: string; token: string | null }) => {
    if (result.status === "ok" && result.token) {
      setSessionToken(result.token);
      clearReferralCode();
      onSignedIn(result.token);
    } else if (result.status === "blocked") {
      setBlockedMsg("blocked");
    } else if (result.status === "country_banned") {
      setBlockedMsg("country_banned");
    } else if (result.status === "signups_closed") {
      setBlockedMsg("signups_closed");
    }
    // No "email_not_verified" branch on purpose: login is email +
    // password only (owner order 2026-11-27) — an unverified account
    // simply gets "Wrong email or password." Signing up again with
    // the same email sends a fresh code.
  };

  const emailSignUp = useMutation({
    mutationFn: async () => {
      const referralCode = captureReferralCode() ?? undefined;
      return api.signUpWithEmail({
        email: emailAddr.trim(),
        password: emailPass,
        name: emailUsername.trim() || undefined,
        referralCode,
        language: lang,
      });
    },
    onSuccess: (result) => {
      if (result.status === "code_sent") {
        setCodePurpose("signup");
        setCodeEmail(emailAddr.trim().toLowerCase());
        setCode("");
        setEmailInfo(`We sent a 6-digit code to ${emailAddr.trim()} — enter it below to activate your account.`);
        setEmailView("code");
      } else if (result.status === "email_unavailable") {
        setEmailError(tp(lang, "We could not send the verification email right now — please try again later."));
      } else if (result.status === "country_banned") {
        setBlockedMsg("country_banned");
      } else if (result.status === "signups_closed") {
        setBlockedMsg("signups_closed");
      }
    },
    onError: (error) => setEmailError(error.message),
  });

  const emailSignIn = useMutation({
    mutationFn: async () =>
      api.signInWithEmail({
        email: emailAddr.trim(),
        password: emailPass,
      }),
    onSuccess: (result) => signedInFromEmail(result),
    onError: (error) => setEmailError(error.message),
  });

  const checkEmail = useMutation({
    mutationFn: async () => api.checkEmailAccount({ email: emailAddr.trim() }),
    onSuccess: (result) => {
      if (result.next === "google") {
        setEmailError(
          tp(lang, "This email uses Google sign-in — use the Google button below."),
        );
        return;
      }
      // Existing verified email account -> log in. No account (or an
      // unverified one, where signing up again sends a fresh code)
      // -> sign up.
      setEmailMode(result.next === "login" ? "login" : "signup");
      setEmailPass("");
      setEmailView("main");
      setShowEmail(true);
    },
    onError: (error) => setEmailError(error.message),
  });

  const submitEntryEmail = () => {
    clearEmailError();
    setEmailInfo(null);
    setFormError(null);
    if (!emailAddr.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddr.trim())) {
      fieldError("entry-email", tp(lang, "Enter a valid email address."));
      return;
    }
    checkEmail.mutate();
  };

  const verifyCode = useMutation({
    mutationFn: async () =>
      api.verifyEmailCode({
        email: codeEmail,
        code: code.trim(),
      }),
    onSuccess: (result) => signedInFromEmail(result),
    onError: (error) => setEmailError(error.message),
  });

  const resendCode = useMutation({
    mutationFn: async () => api.resendEmailCode({ email: codeEmail }),
    onSuccess: (result) => {
      if (result.status === "code_sent") setEmailInfo(tp(lang, "A new code was sent — check your email."));
      else if (result.status === "signups_closed") setBlockedMsg("signups_closed");
      else if (result.status === "email_unavailable") setEmailError(tp(lang, "We could not send the email right now — please try again later."));
    },
    onError: (error) => setEmailError(error.message),
  });

  const forgotRequest = useMutation({
    mutationFn: async () => api.requestPasswordReset({ email: forgotEmail.trim() }),
    onSuccess: () => {
      // Retest #31: the answer is always the same code screen —
      // it never reveals whether the email has an account.
      setCodePurpose("reset");
      setCodeEmail(forgotEmail.trim().toLowerCase());
      setCode("");
      setNewPass("");
      setEmailInfo(tp(lang, "If an account uses this email, a reset code is on its way — enter it below with a new password."));
      setEmailView("code");
    },
    onError: (error) => setEmailError(error.message),
  });

  const resetPass = useMutation({
    mutationFn: async () =>
      api.resetPasswordWithCode({
        email: codeEmail,
        code: code.trim(),
        newPassword: newPass,
      }),
    onSuccess: () => {
      setEmailView("main");
      setEmailMode("login");
      setEmailPass("");
      setCode("");
      setNewPass("");
      setEmailInfo(tp(lang, "Password changed — sign in with your new password."));
    },
    onError: (error) => setEmailError(error.message),
  });

  const submitEmailMain = () => {
    clearEmailError();
    setEmailInfo(null);
    if (!emailAddr.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddr.trim())) {
      fieldError("email-addr", tp(lang, "Enter a valid email address."));
      return;
    }
    if (emailMode === "signup") {
      if (!emailUsername.trim()) {
        fieldError("email-username", tp(lang, "Please enter a username."));
        return;
      }
      if (emailPass.length < 8) {
        fieldError("email-pass", tp(lang, "Password must be at least 8 characters."));
        return;
      }
      emailSignUp.mutate();
    } else {
      if (!emailPass) {
        fieldError("email-pass", tp(lang, "Enter your password."));
        return;
      }
      emailSignIn.mutate();
    }
  };

  const submitCode = () => {
    clearEmailError();
    setEmailInfo(null);
    if (code.trim().length !== 6) {
      fieldError("email-code", tp(lang, "Enter the 6-digit code from your email."));
      return;
    }
    if (codePurpose === "reset") {
      if (newPass.length < 8) {
        fieldError("email-newpass", tp(lang, "New password must be at least 8 characters."));
        return;
      }
      resetPass.mutate();
    } else {
      verifyCode.mutate();
    }
  };

  // Retest #17: start Google's script the moment the sign-in card
  // mounts — in parallel with the home-data request that brings the
  // client ID — instead of preloading it in index.html on every
  // route (Admin/dashboard included). Skipped only when home data
  // already says Google is not configured ("").
  useEffect(() => {
    if (googleClientId !== "") void loadGoogleIdentity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Returning from the full-page Google sign-in: the credential (or an
  // error) arrives in the URL fragment. Consume it once on mount.
  useEffect(() => {
    const result = consumeGoogleRedirectResult();
    if (result.idToken) {
      signIn.mutate({ idToken: result.idToken });
    } else if (result.error) {
      setGisState("failed");
      setFormError(
        tp(lang, "Google sign-in could not be completed. Please try again, or continue with email above."),
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // The Google button renders once into the gisRef div; the div
    // unmounts while the email screen is open, which destroys the
    // rendered button — so it is re-rendered whenever the main card
    // is shown again (owner order 2026-11-27: Back must never lose
    // the Google button).
    if (!googleClientId || showEmail) return;
    let cancelled = false;
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => window.setTimeout(resolve, ms));
    setGisState("loading");
    void (async () => {
      // Silent auto-retries: on a slow connection Google's script can
      // take well over a few seconds, and one failed load must never
      // surface an error box to the user. Three attempts, each with a
      // generous window for Google to insert its button iframe.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (cancelled) return;
        const ok = await loadGoogleIdentity(attempt > 0 || gisAttempt > 0);
        if (cancelled) return;
        if (ok && gisRef.current) {
          gisRenderedWidthRef.current = Math.round(gisRef.current.clientWidth);
        }
        if (
          ok &&
          gisRef.current &&
          renderGoogleButton(gisRef.current, googleClientId, (idToken) =>
            signIn.mutate({ idToken }),
          )
        ) {
          // Google inserts the button iframe asynchronously; poll for
          // it before deciding this attempt failed.
          for (let check = 0; check < 24; check += 1) {
            if (cancelled) return;
            if (gisRef.current && gisRef.current.childElementCount > 0) {
              setGisState("ready");
              return;
            }
            await sleep(250);
          }
        }
        if (attempt < 2) await sleep(800 * (attempt + 1));
      }
      if (!cancelled) setGisState("failed");
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [googleClientId, gisAttempt, showEmail]);

  // Google's iframe is rendered at one fixed pixel width. On rotate /
  // window resize the slot changes width but the iframe does not, so
  // it clipped or sat off-centre. Watch the slot and re-render the
  // button at the new width (debounced; tiny changes ignored).
  useEffect(() => {
    if (!googleClientId || showEmail || gisState !== "ready") return;
    const slot = gisSlotRef.current;
    if (!slot) return;
    let timer: number | undefined;
    const checkWidth = () => {
      const width = Math.round(slot.clientWidth);
      if (!width || Math.abs(width - gisRenderedWidthRef.current) <= 2) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const settled = Math.round(slot.clientWidth);
        if (Math.abs(settled - gisRenderedWidthRef.current) > 2) {
          setGisAttempt((a) => a + 1);
        }
      }, 200);
    };
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(checkWidth);
      observer.observe(slot);
      return () => {
        window.clearTimeout(timer);
        observer.disconnect();
      };
    }
    window.addEventListener("resize", checkWidth);
    window.addEventListener("orientationchange", checkWidth);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", checkWidth);
      window.removeEventListener("orientationchange", checkWidth);
    };
  }, [googleClientId, showEmail, gisState]);

  // VPN is NOT blocked any more (owner order 2026-11-27): a VPN
  // sign-up creates the account and a VPN login signs in normally,
  // so there is no VPN screen here at all. The connection is still
  // detected by the server from the connection itself (fix #3 —
  // the client no longer sends an IP) so the account's country
  // locks from the real login IP, VPN exit included.
  if (blockedMsg === "blocked") {
    return (
      <div className="rounded-2xl border border-red-300 bg-red-50 p-5 text-left dark:border-red-900 dark:bg-red-950/40">
        <p className="font-display text-base font-semibold text-red-700 dark:text-red-300">
          {tp(lang, "Account blocked")}
        </p>
        <p className="mt-1 text-sm text-red-700/90 dark:text-red-200/90">
          {tp(lang, "This account has been blocked. If you think this is a mistake, sign in and contact us from the Help section.")}
        </p>
      </div>
    );
  }
  if (blockedMsg === "country_banned") {
    // Generic on purpose: no country is ever named or shown to users,
    // even here — the server enforces the ban without sending which
    // country it is.
    return (
      <div className="rounded-2xl border border-red-300 bg-red-50 p-5 text-left dark:border-red-900 dark:bg-red-950/40">
        <div className="flex items-start gap-3">
          <span className="text-red-600 dark:text-red-400">{Icons.ban("h-7 w-7")}</span>
          <div>
            <p className="font-display text-base font-semibold text-red-700 dark:text-red-300">
              {tp(lang, "Signups are not available right now")}
            </p>
            <p className="mt-1 text-sm text-red-700/90 dark:text-red-200/90">
              {tp(lang, "New accounts cannot be created from your current connection right now. If you already have an account, please try signing in — this block only stops new signups.")}
            </p>
            <button
              type="button"
              onClick={() => setBlockedMsg(null)}
              className="mt-3 rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white"
            >
              {tp(lang, "Try again")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (blockedMsg === "signups_closed") {
    // Emergency signup switch OFF (owner fix #41): new accounts are
    // paused, existing accounts are not affected at all.
    return (
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-left dark:border-amber-900 dark:bg-amber-950/40">
        <p className="font-display text-base font-semibold text-amber-800 dark:text-amber-200">
          {tp(lang, "New signups are paused right now")}
        </p>
        <p className="mt-1 text-sm text-amber-800/90 dark:text-amber-100/90">
          {tp(lang, "New accounts cannot be created at the moment. If you already have an account, you can still sign in as usual.")}
        </p>
        <button
          type="button"
          onClick={() => setBlockedMsg(null)}
          className="mt-3 rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white"
        >
          {tp(lang, "Sign in instead")}
        </button>
      </div>
    );
  }

  return (
    <div className={compact ? "" : "rounded-2xl bg-[var(--surface)] p-5 shadow-[0_30px_60px_rgba(51,51,51,0.10)] ring-1 ring-[var(--border)] sm:p-8"}>
      {/* Card redesign (owner order 2026-12-13): title only, no line
          under it, no agree tick, no explanatory small text. First
          step is the email field; the check routes to log-in or
          sign-up. Space is left below Google for future buttons. */}
      <p className="text-center font-display text-[28px] font-bold leading-tight text-[var(--text)]">
        {tp(lang, "Start earning now")}
      </p>
      {!showEmail ? (
        <div className="mt-5">
          <label htmlFor="entry-email" className="sr-only">{tp(lang, "Email address")}</label>
          <input
            id="entry-email" {...errProps("entry-email")}
            type="email"
            value={emailAddr}
            onChange={(e) => setEmailAddr(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitEntryEmail();
            }}
            placeholder={tp(lang, "Email address")}
            autoComplete="email"
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-base outline-none focus:border-[var(--brand)]"
          />
          {emailError && (
            <p id="email-form-error" role="alert" className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
              {tp(lang, emailError)}
            </p>
          )}
          <button
            type="button"
            onClick={submitEntryEmail}
            disabled={checkEmail.isPending}
            className="mt-3 w-full rounded-xl bg-[var(--brand)] px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
          >
            {checkEmail.isPending ? tp(lang, "Please wait…") : tp(lang, "Start earning now")}
          </button>
          <div className="mt-4 flex items-center gap-3" aria-hidden="true">
            <span className="h-px flex-1 bg-[var(--border)]" />
            <span className="text-sm text-[var(--dim)]">{tp(lang, "or")}</span>
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>
          {/* Fixed 44px-tall, max-400px-wide slot reserved from the
              first paint (skeleton = exact button size) so nothing
              below jumps when home data / Google's button arrives. */}
          <div ref={gisSlotRef} className="relative mx-auto mt-4 flex h-[44px] w-full max-w-[400px] items-center justify-center">
            <div ref={gisRef} aria-label={tp(lang, "Continue with Google")} className="flex h-[44px] w-full items-center justify-center [&>div]:!w-full [&_iframe]:max-w-full" />
            {googleClientId !== "" && gisState !== "ready" && (
              <button
                type="button"
                aria-busy={(googleClientId === null && !googleLoadError) || (googleClientId !== null && gisState === "loading")}
                aria-label={googleLoadError || gisState === "failed" ? tp(lang, "Retry Google sign-in") : tp(lang, "Continue with Google")}
                onClick={() => {
                  if (googleClientId === null && googleLoadError) {
                    setFormError(null);
                    onRetryGoogleLoad?.();
                    return;
                  }
                  if (gisState !== "failed") return;
                  setFormError(null);
                  setGisAttempt((a) => a + 1);
                }}
                className="absolute inset-x-0 top-0 mx-auto flex h-[44px] w-full max-w-[400px] items-center justify-center gap-3 rounded border border-[#dadce0] bg-white px-4 text-[15px] font-medium text-[#3c4043]"
              >
                <GoogleMark />
                {tp(lang, "Continue with Google")}
              </button>
            )}
          </div>
          {googleClientId === null && googleLoadError && !formError && (
            <p role="alert" className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
              {tp(lang, "Google sign-in could not load. Tap the button to try again, or continue with email above.")}
            </p>
          )}
          {formError && (
            <p role="alert" className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
              {tp(lang, formError)}
            </p>
          )}
        </div>
      ) : (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => {
              clearEmailError();
              setEmailInfo(null);
              setEmailView("main");
              setShowEmail(false);
            }}
            className="text-sm font-normal text-[var(--dim)]"
          >
            {tp(lang, "← Back")}
          </button>
          <p className="mt-2 font-display text-base font-semibold text-[var(--text)]">
            {emailView === "forgot"
              ? tp(lang, "Forgot password")
              : emailMode === "login"
                ? tp(lang, "Log in")
                : tp(lang, "Sign up")}
          </p>
        </div>
      )}
      {showEmail && emailInfo && (
        <p role="status" className="mt-3 text-center text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">
          {tp(lang, emailInfo)}
        </p>
      )}
      {showEmail && emailError && (
        <p id="email-form-error" role="alert" className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
          {tp(lang, emailError)}
        </p>
      )}
      {showEmail && emailView === "main" && (
        <div className="mt-4">
          <div className="space-y-3">
            {emailMode === "signup" && (
              <div>
                <label htmlFor="email-username" className="text-sm font-normal">{tp(lang, "Username")}</label>
                <input id="email-username" {...errProps("email-username")} type="text" value={emailUsername} onChange={(e) => setEmailUsername(e.target.value.toLowerCase())} placeholder={tp(lang, "Username")} autoComplete="username" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
              </div>
            )}
            <div>
              <label htmlFor="email-addr" className="text-sm font-normal">{tp(lang, "Email")}</label>
              <input id="email-addr" {...errProps("email-addr")} type="email" value={emailAddr} onChange={(e) => setEmailAddr(e.target.value)} placeholder="you@example.com" autoComplete="email" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
            </div>
            <div>
              <label htmlFor="email-pass" className="text-sm font-normal">{tp(lang, "Password")} {emailMode === "signup" && <span className="font-normal text-[var(--dim)]">{tp(lang, "(at least 8 characters)")}</span>}</label>
              <PasswordInput id="email-pass" {...errProps("email-pass")} value={emailPass} onChange={(e) => setEmailPass(e.target.value)} placeholder={tp(lang, "Your password")} autoComplete={emailMode === "signup" ? "new-password" : "current-password"} className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
              {emailMode === "signup" && (
                <p aria-live="polite" className={`mt-1 text-xs font-medium ${emailPass.length >= 8 ? "text-[#f77419] dark:text-[#f77419]" : "text-red-600 dark:text-red-400"}`}>
                  {emailPass.length >= 8 ? tp(lang, "✓ Password is long enough") : tp(lang, "✗ Password must be at least 8 characters")}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={submitEmailMain}
              disabled={emailSignUp.isPending || emailSignIn.isPending}
              className="w-full rounded-xl bg-[var(--brand)] px-5 py-3 text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
            >
              {emailSignUp.isPending || emailSignIn.isPending
                ? tp(lang, "Please wait…")
                : emailMode === "signup"
                  ? tp(lang, "Sign up with email")
                  : tp(lang, "Log in with email")}
            </button>
            {emailMode === "login" && (
              <p className="text-center text-sm">
                <button
                  type="button"
                  onClick={() => {
                    setForgotEmail(emailAddr);
                    clearEmailError();
                    setEmailInfo(null);
                    setEmailView("forgot");
                  }}
                  className="font-normal text-[#f77419] underline"
                >
                  Forgot password?
                </button>
              </p>
            )}
          </div>
        </div>
      )}
      {showEmail && emailView === "code" && (
        <div className="mt-4 space-y-3">
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            {codePurpose === "reset"
              ? `Enter the reset code sent to ${codeEmail} and choose a new password.`
              : `Enter the 6-digit code sent to ${codeEmail}.`}
          </p>
          <div>
            <label htmlFor="email-code" className="text-sm font-normal">{tp(lang, "6-digit code")}</label>
            <input
              id="email-code" {...errProps("email-code")}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
              placeholder="123456"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-center text-lg font-semibold tracking-[0.3em] outline-none focus:border-[var(--brand)]"
            />
            <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
              Check your inbox or spam folder.
            </p>
          </div>
          {codePurpose === "reset" && (
            <div>
              <label htmlFor="email-newpass" className="text-sm font-normal">{tp(lang, "New password")} <span className="font-normal text-[var(--dim)]">{tp(lang, "(at least 8 characters)")}</span></label>
              <PasswordInput id="email-newpass" {...errProps("email-newpass")} value={newPass} onChange={(e) => setNewPass(e.target.value)} placeholder={tp(lang, "New password")} autoComplete="new-password" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
              <p aria-live="polite" className={`mt-1 text-xs font-medium ${newPass.length >= 8 ? "text-[#f77419] dark:text-[#f77419]" : "text-red-600 dark:text-red-400"}`}>
                {newPass.length >= 8 ? "✓ Password is long enough" : "✗ Password must be at least 8 characters"}
              </p>
            </div>
          )}
          <button
            type="button"
            onClick={submitCode}
            disabled={verifyCode.isPending || resetPass.isPending}
            className="w-full rounded-xl bg-[var(--brand)] px-5 py-3 text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
          >
            {verifyCode.isPending || resetPass.isPending
              ? tp(lang, "Please wait…")
              : codePurpose === "reset"
                ? tp(lang, "Set new password")
                : tp(lang, "Verify and continue")}
          </button>
          <p className="text-center text-sm">
            {codePurpose === "signup" ? (
              <button
                type="button"
                onClick={() => {
                  clearEmailError();
                  setEmailInfo(null);
                  resendCode.mutate();
                }}
                disabled={resendCode.isPending}
                className="font-normal text-[#f77419] underline disabled:opacity-50"
              >
                {tp(lang, "Send a new code")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  clearEmailError();
                  setEmailInfo(null);
                  setForgotEmail(codeEmail);
                  setEmailView("forgot");
                }}
                className="font-normal text-[#f77419] underline"
              >
                {tp(lang, "Send a new code")}
              </button>
            )}
            {" · "}
            <button
              type="button"
              onClick={() => {
                clearEmailError();
                setEmailInfo(null);
                setEmailView("main");
              }}
              className="font-normal text-[#f77419] underline"
            >
              Back
            </button>
          </p>
        </div>
      )}
      {showEmail && emailView === "forgot" && (
        <div className="mt-4 space-y-3">
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            Enter the email of your account. If it uses email sign-in, a reset code will be sent.
          </p>
          <div>
            <label htmlFor="forgot-email" className="text-sm font-normal">{tp(lang, "Email")}</label>
            <input id="forgot-email" {...errProps("forgot-email")} type="email" value={forgotEmail} onChange={(e) => setForgotEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
          </div>
          <button
            type="button"
            onClick={() => {
              clearEmailError();
              setEmailInfo(null);
              if (!forgotEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(forgotEmail.trim())) {
                fieldError("forgot-email", tp(lang, "Enter a valid email address."));
                return;
              }
              forgotRequest.mutate();
            }}
            disabled={forgotRequest.isPending}
            className="w-full rounded-xl bg-[var(--brand)] px-5 py-3 text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
          >
            {forgotRequest.isPending ? tp(lang, "Please wait…") : tp(lang, "Send reset code")}
          </button>
          <p className="text-center text-sm">
            <button
              type="button"
              onClick={() => {
                clearEmailError();
                setEmailInfo(null);
                setEmailView("main");
              }}
              className="font-normal text-[#f77419] underline"
            >
              {tp(lang, "Back to log in")}
            </button>
          </p>
        </div>
      )}
      {!showEmail && googleClientId === "" && (
        <p className="mt-3 text-center text-sm leading-relaxed text-[var(--dim)]">
          Google sign-in is being set up — please check back shortly.
        </p>
      )}
      {!showEmail && signupsEnabled === false && (
        <p className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-center text-sm font-medium text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
          New signups are paused right now. Existing users can still sign in.
        </p>
      )}
      {!showEmail && signupCount24h != null && (
        <p className="mt-4 text-center text-sm text-[var(--dim)]">
          {tp(lang, "{0} sign ups in the last 24 hours").replace("{0}", String(signupCount24h))}
        </p>
      )}
      {!showEmail && <div aria-hidden="true" className="h-4" />}
    </div>
  );
}

export function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5 shrink-0" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.8l-6.5 5C9.5 39.6 16 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z" />
    </svg>
  );
}


// ---------------------------------------------------------- theme toggle

export function ThemeToggle() {
  const [mode, setMode] = useState<"light" | "dark">(() => getThemeMode());
  return (
    <button
      type="button"
      aria-label={mode === "dark" ? "Switch to light mode" : "Switch to dark mode"}
      title={mode === "dark" ? "Light mode" : "Dark mode"}
      onClick={() => {
        const next = mode === "dark" ? "light" : "dark";
        applyThemeMode(next);
        setMode(next);
      }}
      className="touch-hit relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--dim)] ring-1 ring-[var(--border)] transition hover:text-[var(--text)]"
    >
      {mode === "dark" ? Icons.sun("h-5 w-5") : Icons.moon("h-5 w-5")}
    </button>
  );
}


// ------------------------------------------- footer dark/light pill
// The single Dark/Light control sits at the footer bottom-left.

export function FooterThemePill({ token, lang = "en" }: { token?: string | null; lang?: PreLoginLang }) {
  const [mode, setMode] = useState<"light" | "dark">(() => getThemeMode());
  return (
    <button
      type="button"
      aria-label={mode === "dark" ? tp(lang, "Switch to light mode") : tp(lang, "Switch to dark mode")}
      onClick={() => {
        const next = mode === "dark" ? "light" : "dark";
        applyThemeMode(next);
        setMode(next);
        if (token) {
          void api.setThemePreference({ token, mode: next }).catch(() => undefined);
        }
      }}
      className="flex items-center gap-2 rounded-full bg-[#57493e] px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 transition hover:bg-[#6a594c]"
    >
      {Icons.moon("h-4 w-4")} {mode === "dark" ? tp(lang, "Light") : tp(lang, "Dark")}
    </button>
  );
}

// --------------------------------------------------------- owner entry

// The owner reaches the Owner sign-in panel by typing
// https://www.tapone.store/#/<admin route word> directly — the owner
// can change the word in Admin →
// Settings → Route words (see the hash check in App below). The old
// guessable admin route no longer opens anything. The footer's inert
// RSS/WiFi icon was removed by the 2026-12-07 audit fix (D3) — it
// showed but did nothing.

export const GO_HOME_EVENT = "tapone:go-home";

/** Returns to the public homepage (the pre-login page with "Start
    earning now" / "Sign in"). Used when the owner logs out of the
    admin panel: logout must land on the homepage, NOT drop straight
    back onto the admin login screen (owner order 2026-11-20). It
    notifies the shell directly instead of relying on a `hashchange`
    the webview might swallow. */
export function goHome(): void {
  if (window.location.hash !== "") {
    window.location.hash = "";
  }
  window.dispatchEvent(new Event(GO_HOME_EVENT));
}

// --------------------------------------------------------------- wordmark

export function Wordmark({
  light,
  compactOnSmall,
}: {
  light?: boolean;
  // Header only: shrink a touch under 400px so logo + Sign in +
  // Start earning now fit 320–390px phones without cutting.
  compactOnSmall?: boolean;
}) {
  return (
    <span
      className={`flex shrink-0 items-center ${compactOnSmall ? "gap-1 min-[400px]:gap-2" : "gap-2"}`}
    >
      <SafeImage
        src={squirrelLogoSmall}
        alt="TapOne logo"
        width={36}
        height={36}
        fetchPriority="high"
        loading="eager"
        decoding="async"
        className={`rounded-xl object-cover shadow-md ${
          compactOnSmall ? "h-7 w-7 shrink-0 min-[360px]:h-8 min-[360px]:w-8 min-[400px]:h-9 min-[400px]:w-9" : "h-9 w-9 shrink-0"
        }`}
      />
      <span
        className={`whitespace-nowrap font-display font-bold tracking-tight ${
          compactOnSmall ? "text-base min-[360px]:text-lg min-[400px]:text-xl" : "text-xl"
        } ${light ? "text-white" : "text-[var(--text)]"}`}
      >
        Tap<span className="text-[var(--brand)]">One</span>
      </span>
    </span>
  );
}

// ------------------------------------------------------------ game cards

export function ContentCard({ item, big }: { item: ContentItem; big?: boolean }) {
  const [imgOk, setImgOk] = useState(true);
  return (
    <article
      className={`flex flex-col overflow-hidden rounded-2xl bg-[var(--surface)] ring-1 ring-[var(--border)] ${
        big ? "sm:flex-row" : ""
      }`}
    >
      <div
        className={`relative flex items-center justify-center bg-[var(--surface-2)] text-[var(--brand)] ${
          big ? "h-36 sm:h-auto sm:w-56" : "h-32"
        }`}
      >
        {item.imageUrl && imgOk ? (
          <img
            src={item.imageUrl}
            srcSet={responsiveSrcSet(item.imageUrl, [224, 448, 672])}
            sizes={big ? "(max-width: 639px) 100vw, 224px" : "(max-width: 639px) 100vw, 33vw"}
            alt={item.title}
            className="absolute inset-0 h-full w-full object-cover"
            loading="lazy"
            decoding="async"
            onError={() => setImgOk(false)}
          />
        ) : item.kind === "game" ? (
          Icons.game("h-12 w-12")
        ) : item.kind === "survey" ? (
          Icons.survey("h-12 w-12")
        ) : (
          Icons.grid("h-12 w-12")
        )}
        {item.featured === true && (
          <span className="absolute left-3 top-3 rounded-full bg-[var(--gold)] px-2.5 py-1 text-xs font-bold text-[var(--ink)]">
            Featured
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col p-4">
        <h3 className="font-display text-base font-bold text-[var(--text)]">{item.title}</h3>
        {item.provider && (
          <p className="mt-0.5 text-xs font-semibold uppercase tracking-wide text-[var(--dim)]">
            {item.provider}
          </p>
        )}
        {item.description && (
          <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-[var(--dim)]">
            {item.description}
          </p>
        )}
        <div className="mt-auto flex items-center justify-between pt-4">
          <span className="text-xs font-semibold text-[var(--dim)]">
            {item.countries === "ALL" ? "🌍 Worldwide" : `Available in ${item.countries}`}
          </span>
          {item.url ? (
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-bold text-white transition hover:bg-[var(--brand-deep)]"
            >
              Open
            </a>
          ) : (
            <span className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-sm font-bold text-[var(--dim)]">
              Coming soon
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

// ------------------------------------------------------------ static text

type StaticPageContent = { title: string; body: string[]; sections?: { heading: string; body: string[] }[]; }; const STATIC_PAGES: Record<StaticPage, StaticPageContent> = {
  about: {
    title: "About Us",
    body: [
      "TapOne is a rewards website. Members play games, complete offers and answer surveys from our partner networks, and earn real money for every completed task.",
      "Earnings are shown in your own currency, and you can cash out to the payment methods shown in your account once you reach the minimum withdrawal.",
      "New offerwalls, surveys and games are added as our partners approve them, so the catalogue keeps growing over time.",
    ],
  },
  privacy: {
    title: "Privacy Policy",
    body: [
      "Last updated: 23 November 2026. TapOne launched on 19 November 2026. TapOne is available to users worldwide, including users in the European Union and in California, USA. This policy explains what personal data we collect, why we collect it, who we share it with, how long we keep it, and the rights you have over your data under the EU General Data Protection Regulation (GDPR) and the California Consumer Privacy Act (CCPA), as amended by the California Privacy Rights Act (CPRA). If you have any question about this policy, contact us at info@tapone.store or through Help inside your account.",
    ],
    sections: [
      {
        heading: "1. Who we are",
        body: [
          "TapOne is a rewards website. You can contact us about privacy at info@tapone.store or through Help inside your account.",
          "TapOne is the data controller for the personal data described in this policy. Our partner offerwalls and survey providers are separate controllers for the data they collect on their own pages, and their own privacy policies apply there.",
        ],
      },
      {
        heading: "2. What we collect",
        body: [
          "When you sign in we store your username, email address and profile picture so we can run your account. If you sign up with email and a password, we store a scrambled (hashed) copy of your password — never the password itself. We also give you a unique Offer Token (your TapOne user ID), which is shown in your Profile.",
          "We record the IP address of your sign-in connection, and the country derived from it. Your country decides which offers, surveys, games and payment methods you see, and it cannot be changed manually.",
          "We keep a record of your earnings, withdrawals, level and check-in progress, referrals, and the messages you send us through Help, so payments can be reviewed and paid correctly.",
          "We store only the settings needed to run the site: your dark/light choice and your referral code when you arrive from an invite link.",
          "We do not collect sensitive personal information such as your precise location, health information, or government ID numbers. We do not knowingly collect personal data from children under 16; if we learn that we have, we will delete it.",
        ],
      },
      {
        heading: "3. How we use your information",
        body: [
          "To run your account, match offers and payment methods to your country, credit your earnings, and review and pay your withdrawals.",
          "To prevent fraud: VPN and proxy connections are not allowed, and accounts using fake details, emulators or location-spoofing can be blocked.",
          "To reply to the messages you send us through Help, and to tell the TapOne team when a new user registers.",
          "To improve TapOne and to meet our payment and record-keeping duties.",
        ],
      },
      {
        heading: "4. Lawful basis for processing (GDPR)",
        body: [
          "Consent: when you create your account you agree to this Privacy Policy and our Terms of Service, and you consent to us processing your data as described here. You can withdraw your consent at any time (see section 11).",
          "Contract: we process your account, earnings and withdrawal data because it is needed to provide the TapOne service you signed up for.",
          "Legitimate interests: we process IP address, country and completion records to prevent fraud, to pay the right person, and to keep TapOne secure.",
          "Legal obligation: we keep withdrawal and payment records for as long as needed for accounting and payment review.",
        ],
      },
      {
        heading: "5. What we share",
        body: [
          "We do not sell your personal information, and we do not share your personal information for cross-context behavioural advertising.",
          "Partner offerwalls and survey providers receive only your TapOne user ID (your Offer Token) so that a completed offer or survey can be credited to your account. They do not receive your email address, IP address or payment details from us.",
          "When you open a partner offerwall or survey, that partner may collect data directly from you on its own pages under its own privacy policy. TapOne does not control that collection.",
          "Your payment details are shared only with the payment method you choose when you request a withdrawal, so that the payment can be sent to you.",
          "We share data with Google only to sign you in with your Google account. Your password is never shared with anyone — it is stored scrambled on our server. We do not share your data with anyone else except when the law requires it.",
        ],
      },
      {
        heading: "6. Cookies",
        body: [
          "TapOne uses only the cookies and local storage needed to keep you signed in, remember your dark/light choice and keep your referral code when you arrive from an invite link.",
          "Partner offerwalls may set their own cookies when you open them, so completed offers can be credited to your account through the postback system.",
          "You can clear cookies in your browser at any time; you will simply need to sign in again.",
        ],
      },
      {
        heading: "7. Data retention",
        body: [
          "We keep your account data for as long as your account is active and you keep using TapOne.",
          "Earnings and withdrawal records are kept for as long as needed to review and pay withdrawals and to keep payment records, even after an account is closed.",
          "When you ask us to delete your data, we will delete what we can and tell you about anything we must keep for payment, fraud or legal reasons.",
        ],
      },
      {
        heading: "8. Data safety",
        body: [
          "Your data is stored on TapOne's server and is used only to run the site. Only the TapOne team can see users' full details, including IP address and country, so that payments and fraud can be checked.",
          "We take reasonable steps to protect your data, but no website can guarantee complete security. If you think your account has been misused, contact us through Help inside your account.",
        ],
      },
      {
        heading: "9. Your rights under the GDPR (EU users)",
        body: [
          "If you are in the European Union or the United Kingdom, you have the right to ask us for a copy of your personal data, to correct data that is wrong, and to ask us to delete your data or to limit how we use it.",
          "You also have the right to receive your data in a portable form, to object to processing based on legitimate interests, and to withdraw your consent at any time. Withdrawing consent does not make past processing unlawful.",
          "You have the right to complain to your local data protection authority if you think we have handled your data unfairly.",
          "To exercise any of these rights, email info@tapone.store or send a message through Help inside your account. We will answer within one month, and we may ask you to confirm your identity from your signed-in account so we do not give your data to someone else.",
        ],
      },
      {
        heading: "10. Your rights under the CCPA and CPRA (California users)",
        body: [
          "If you are a California resident, you have the right to know what personal information we collect about you, the categories and sources of that information, why we collect it, and who we share it with. This policy gives you that information in sections 2, 3 and 5.",
          "You have the right to ask us to delete your personal information and to correct information that is wrong, subject to the payment and fraud records described in section 7.",
          "You have the right to opt out of the sale or sharing of your personal information. TapOne does not sell your personal information and does not share it for cross-context behavioural advertising, so there is nothing to opt out of, but you can still send us an opt-out request and we will confirm it.",
          "We do not collect sensitive personal information, and we do not use or disclose sensitive personal information, so the CCPA right to limit the use of sensitive personal information does not apply.",
          "We will not discriminate against you for exercising any CCPA right. We will not charge you a different price, give you a different quality of service, or deny you TapOne because you exercised a right.",
          "To exercise any of these rights, email info@tapone.store or send a message through Help inside your account. We will verify your request from your signed-in account and answer within 45 days, as the CCPA requires. You may also use an authorised agent, who must show written permission from you.",
        ],
      },
      {
        heading: "11. Your choices and withdrawing consent",
        body: [
          "You can change your profile picture from your Profile, and you can change your username up to 3 times in a year. Your country, flag and IP address are detected automatically from your sign-in connection and cannot be changed by you — they are visible only to the TapOne team.",
          "You can sign out at any time. If you want your account and data reviewed or deleted, contact us through Help inside your account or at info@tapone.store.",
          "You can withdraw your consent at any time by asking us to close your account. TapOne needs the data in section 2 to run your account, credit earnings and pay withdrawals, so closing your account ends the service.",
        ],
      },
      {
        heading: "12. Changes to this policy",
        body: [
          "We may update this policy when TapOne changes or when privacy law changes. The date at the top of this page shows the latest version.",
          "If you keep using TapOne after a change, you accept the updated policy. If a change affects your rights, we will point it out on the site.",
        ],
      },
      {
        heading: "13. Contact",
        body: [
          "For any privacy question, or to exercise any right in sections 9, 10 or 11, email info@tapone.store or send a message through Help inside your account.",
        ],
      },
    ],
  },
  terms: {
    title: "Terms of Service",
    body: [
      "Last updated: 23 November 2026. TapOne launched on 19 November 2026. By signing in to TapOne you agree to these terms. If you have any question, contact us at info@tapone.store or through Help inside your account.", ], sections: [ { heading: "1. What TapOne is", body: [ "TapOne is a rewards website. Members complete surveys, offers and games from our partner networks (offerwalls), and earn real money for every completed task. All amounts are shown in your own currency — there are no coins, points or other currencies.", "TapOne has no deposits and no gambling. You can only withdraw money you earned. There are no gift cards.", ], }, { heading: "2. Your account", body: [ "One person, one account. You sign up and log in with Google, or with your email and a password. Email accounts are verified with a code sent to your email.", "You must give accurate details. Using an emulator or fake details to fake your location or complete offers is not allowed and leads to a blocked account.", "You can change your username up to 3 times in a year. Your country is detected automatically from your sign-in connection and cannot be changed.", ], }, { heading: "3. How earnings work", body: [ "Offer, survey and game payouts are paid to you in your own currency.", "Offer payouts are credited only when our partner confirms the completion through the postback system. Reversed or fraudulent completions are removed from your balance.", "Level rewards and the weekly check-in bonus are credited automatically as shown in your account. When someone signs up with your invite code, you earn 8% of their first withdrawal, then 5% of every later withdrawal for life.", ], },
      { heading: "4. Withdrawals", body: [ "The minimum withdrawal is $5.00. Withdrawals are reviewed and paid manually by the TapOne team.", "Payment methods are matched to your account from your sign-in connection, so the methods you see depend on your country — for example Airtm, UPI in India, and PayPal, bank transfer, Wise, Payoneer or Binance USDT in other countries. Every method is shown with its logo.", "Make sure your payment details are correct — payments sent to wrong details entered by you cannot be recovered.", ], }, { heading: "5. Fair use", body: [ "Do not create multiple accounts, do not complete offers for other people, and do not use bots, scripts or any other trick to fake completions. Accounts that break these rules can be blocked by the TapOne team, and unpaid earnings on a blocked account are not paid out.", "The TapOne team can also ban a country, in which case no account can be created from that country at all.", ], }, { heading: "6. Content and availability", body: [ "Offers, surveys and games come from our partners, so availability, payouts and payment methods can change at any time. A partner may stop an offer or reverse a completion, and TapOne cannot pay for completions a partner does not confirm.", "TapOne is provided as-is. We do our best to keep the site running, but we are not responsible for partner offers that change or disappear.", ], },
      { heading: "7. Changes to these terms", body: [ "We may update these terms when TapOne changes. The date at the top of this page shows the latest version. If you keep using TapOne after a change, you accept the updated terms.", ], },
       
    ],
  },
  faq: {
    title: "FAQ",
    body: [
      "How do I earn?|Sign in, complete offers, surveys and games from our partners, and your earnings land in your TapOne balance in your own currency.",
      "How do I withdraw?|Reach the minimum withdrawal and request a payout to one of the payment methods shown in your account. Requests are reviewed and paid manually.",
      "Why do I see these payment methods?|Offers and payment methods are matched to your account from your sign-in connection, so what you see is picked for you automatically.",
    ],
  },
  cookies: {
    title: "Cookie Policy",
    body: [
      "TapOne uses only the cookies and local storage needed to keep you signed in, remember your dark/light choice and keep your referral code when you arrive from an invite link.",
      "Partner offerwalls may set their own cookies when you open them, so completed offers can be credited to your account through the postback system.",
      "We do not sell cookie data. You can clear cookies in your browser at any time; you will simply need to sign in again.",
    ],
  },
  forum: {
    title: "Forum",
    body: [
      "TapOne members help each other every day — which surveys credit fast, which games are worth your time, and how withdrawals work in your country. This page explains where that conversation happens and how to join it.",
    ],
    sections: [
      { heading: "Live Chat — talk with members", body: [
        "Sign in, open Help, and tap Live Chat at the top. It is a shared room where members ask questions, share tips and celebrate withdrawals together. Be kind, keep it clean, and never share your password, payment details or Offer Token with anyone in chat — the TapOne team will never ask for them there.",
      ] },
      { heading: "Help — talk with the TapOne team", body: [
        "For anything about your own account — a missing credit, a withdrawal question, a blocked offer — use Help inside your account. Send your message with a screenshot and your Offer Token (it is in your Profile), and the team replies to your email.",
        "No account yet? Use the Support link in the footer of this page — anyone can write to us there, no sign-in needed.",
      ] },
      { heading: "Community rules", body: [
        "One person, one account. No spam, no referral links in chat, no fake screenshots, and no asking other members for money. Members who break these rules can be removed from chat or blocked, so the room stays useful for everyone.",
      ] },
    ],
  },
  testimonials: {
    title: "Testimonials",
    body: [
      "We do not publish made-up reviews. TapOne launched on 19 November 2026, and real member stories will appear here only when members share them with us and agree to be named. Until then, this page explains how proof works on TapOne — and how you can share yours.",
    ],
    sections: [
      { heading: "Proof Rewards — get rewarded for real proof", body: [
        "Inside your account, the Redeem Code section has Proof Rewards: follow TapOne on Facebook, or leave an honest review of TapOne on Trustpilot, then send a screenshot as proof. The team checks every screenshot by hand, and approved proof is rewarded straight into your balance.",
        "Only honest reviews count. Write what your real experience was — good or bad. Fake, copied or paid-for praise is rejected, because trust is worth more than a star rating.",
      ] },
      { heading: "How to share your story", body: [
        "Received your first withdrawal? Send us a message through Help inside your account with a screenshot of the payment and one or two lines about your experience. If we publish it here, we will use only your username and country — never your email or payment details — and only with your permission.",
      ] },
      { heading: "Check us yourself", body: [
        "You do not have to take our word for anything: the Live Cashout section shows recent real withdrawals, the minimum withdrawal is {0}, and every earning lands in your balance where you can see it in History before you ever cash out.",
      ] },
    ],
  },
  careers: {
    title: "Careers",
    body: [
      "TapOne is a small, founder-run team, and there are no open jobs right now. This page is honest about that — and about the kind of people we will look for when roles open.",
    ],
    sections: [
      { heading: "No open roles today", body: [
        "We are not hiring at the moment, and we never charge anyone a fee to apply for a job. If someone offers you a TapOne job for money, it is not us — report it through Support.",
      ] },
      { heading: "Roles we expect to open first", body: [
        "As TapOne grows, the first roles will be a logo and brand designer, a video editor for short social videos, and support help for member messages. Good work, honesty with members, and fast replies matter more to us than a long CV.",
      ] },
      { heading: "Introduce yourself anyway", body: [
        "If you design logos or edit videos and want to be considered when a role opens, write to info@tapone.store with two or three samples of your real work. We read every message, and we will reply when there is a real opening that fits.",
      ] },
    ],
  },
  contact: {
    title: "Contact Us",
    body: [
      "The fastest way to reach us is the Help option inside your account — messages go straight to the TapOne team and your reply will be sent to your email by TapOne.",
      "Sign in, open Help from the menu, and send your message. We usually reply within a couple of days.",
    ],
  },
};

// ------------------------------------------------------------------- app

// Public Support form (owner order 2026-12-13): footer Support opens
// this for EVERYONE — no sign-up/log-in, no Offer Token, no live
// chat, no image. Fields only: country, email, message. It lands in
// Admin → Inbox (Public Support) and is emailed to info@tapone.store.
function SupportForm({ token, onBack, lang }: { token: string | null; onBack: () => void; lang: PreLoginLang }) {
  const [countryCode, setCountryCode] = useState("");
  const [countryOpen, setCountryOpen] = useState(false);
  useEscapeClose(countryOpen, () => setCountryOpen(false));
  const countryWrapRef = useRef<HTMLDivElement | null>(null);
  useMenuKeyboard(countryOpen, countryWrapRef, setCountryOpen);
  const [email, setEmail] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const send = useMutation({
    mutationFn: async () => {
      const country = COUNTRIES.find((c) => c.code === countryCode);
      return api.sendSupportMessage({
        ...(token ? { token } : {}),
        countryCode,
        countryName: country?.name ?? countryCode,
        email: email.trim(),
        body: body.trim(),
      });
    },
    onSuccess: () => setSent(true),
    onError: (e) => setError(e.message),
  });

  const inputCls =
    "mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 text-base outline-none focus:border-[var(--brand)]";

  return (
    <section className="mx-auto w-full max-w-md py-10" aria-label={tp(lang, "Support")}>
      <button type="button" onClick={onBack} className="mb-5 text-sm font-semibold text-[var(--dim)]">
        {tp(lang, "← Back")}
      </button>
      <div className="rounded-3xl bg-[var(--surface)] p-6 ring-1 ring-[var(--border)] sm:p-8">
        <h1 className="text-center font-display text-3xl font-extrabold">{tp(lang, "Support")}</h1>
        <p className="mt-2 text-center text-sm leading-relaxed text-[var(--dim)]">
          {tp(lang, "Send us a message — no account needed. We reply to your email.")}
        </p>
        {sent ? (
          <p className="mt-6 rounded-2xl bg-[var(--surface-2)] px-4 py-5 text-center text-sm font-medium" role="status">
            {tp(lang, "Message sent. Thank you — we will reply to your email.")}
          </p>
        ) : (
          <form
            className="mt-6 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              if (!countryCode) { setError(tp(lang, "Please choose your country.")); return; }
              if (!email.trim()) { setError(tp(lang, "Enter your email address.")); return; }
              if (!body.trim()) { setError(tp(lang, "Write your message first.")); return; }
              send.mutate();
            }}
          >
            <div ref={countryWrapRef} className="relative">
              <span className="text-sm font-semibold">{tp(lang, "Country")}</span>
              <button
                type="button"
                id="support-country"
                aria-haspopup="listbox"
                aria-expanded={countryOpen}
                onClick={() => setCountryOpen((o) => !o)}
                className={`${inputCls} flex items-center gap-2.5 text-left`}
              >
                {countryCode ? (
                  <>
                    <SafeImage
                      src={`https://flagcdn.com/w40/${countryCode.toLowerCase()}.png`}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      fallbackText={countryCode}
                      className="h-[15px] w-[20px] shrink-0 rounded-[2px] object-cover ring-1 ring-[var(--border)]"
                    />
                    <span className="min-w-0 flex-1 truncate">{COUNTRIES.find((c) => c.code === countryCode)?.name}</span>
                  </>
                ) : (
                  <span className="flex-1 text-[var(--dim)]">{tp(lang, "Choose your country")}</span>
                )}
                <span aria-hidden="true" className="text-[var(--dim)]">▾</span>
              </button>
              {countryOpen && (
                <ul className="absolute z-20 mt-1.5 max-h-64 w-full overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] py-1 shadow-lg" role="listbox" aria-label={tp(lang, "Countries")}>
                  {COUNTRIES.map((c) => (
                    <li key={c.code}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={countryCode === c.code}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-base hover:bg-[var(--surface-2)]"
                        onClick={() => {
                          setCountryCode(c.code);
                          setCountryOpen(false);
                        }}
                      >
                        <SafeImage
                          src={`https://flagcdn.com/w40/${c.code.toLowerCase()}.png`}
                          alt=""
                          fallbackText={c.code}
                          loading="lazy"
                          decoding="async"
                          className="h-[15px] w-[20px] shrink-0 rounded-[2px] object-cover ring-1 ring-[var(--border)]"
                        />
                        <span className="min-w-0 truncate">{c.name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <label htmlFor="support-email" className="text-sm font-semibold">{tp(lang, "Your email")}</label>
              <input id="support-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} placeholder={tp(lang, "Email address")} className={inputCls} />
            </div>
            <div>
              <label htmlFor="support-message" className="text-sm font-semibold">{tp(lang, "Message")}</label>
              <textarea id="support-message" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} rows={5} placeholder={tp(lang, "Write your message…")} className={inputCls} />
            </div>
            {error && <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">{tp(lang, error)}</p>}
            <button type="submit" disabled={send.isPending} className="w-full rounded-full bg-[var(--brand)] py-3.5 font-display text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60">
              {send.isPending ? tp(lang, "Sending…") : tp(lang, "Send message")}
            </button>
          </form>
        )}
      </div>
    </section>
  );
}

export function App() {
  const [hash, setHash] = useState(() => window.location.hash);
  const [token, setToken] = useState<string | null>(() => getSessionToken());
  // Owner order 2026-12-09: a signed-in user reopening the site goes
  // straight to the Dashboard — no homepage, no "Open dashboard" tap.
  // While a stored token is being verified on boot, hold the homepage
  // so it never flashes; once the server confirms the session, a root
  // load redirects to #/app. No stored token → no hold at all.
  const [sessionChecked, setSessionChecked] = useState(
    () => getSessionToken() === null,
  );
  const tokenRef = useRef(token);
  tokenRef.current = token;
  // Pre-login language (owner order 2026-12-18): opens in English;
  // the globe button (demo side: left of Sign in) offers English +
  // the IP country's language. Choice persists on this device and
  // carries into a new account's language on signup.
  const [lang, setLang] = useState<PreLoginLang>(() => {
    try { return normalizePreLoginLang(window.localStorage.getItem(PRE_LOGIN_LANG_KEY)); } catch { return "en"; }
  });
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const visitorLang = useQuery({
    queryKey: ["visitor-language"],
    queryFn: () => api.getVisitorLanguage({}),
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  const langOptions = visitorLang.data?.options ?? [{ code: "en" as const, flag: "🇺🇸" }];
  useEffect(() => {
    // A saved choice from another country is not offered here.
    if (visitorLang.data && !langOptions.some((o) => o.code === lang)) setLang("en");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitorLang.data]);
  const [, setFullDictTick] = useState(0);
  useEffect(() => {
    if (lang === "en") return;
    let alive = true;
    import("./preLoginFull/index")
      .then((m) => m.loadPreLoginFull(lang))
      .then((dict) => {
        if (!alive || !dict) return;
        setPreLoginFullDict(lang, dict);
        setFullDictTick((t) => t + 1);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [lang]);
  const preMoney: PreMoney | null =
    lang !== "en" && visitorLang.data
      ? { currency: visitorLang.data.currency, rate: visitorLang.data.currencyRate }
      : null;
  const pickLang = (code: PreLoginLang) => {
    setLang(code);
    setLangMenuOpen(false);
    try { window.localStorage.setItem(PRE_LOGIN_LANG_KEY, code); } catch { /* ignore */ }
  };

  // Navigation NEVER relies on the `hashchange` event alone: the hash
  // state is set directly in the same tap handler that changes the
  // address. An earlier version only assigned `window.location.hash`
  // and waited for the event — on the owner's phone the event could be
  // swallowed by the webview, so a successful sign-in left the page
  // sitting on the homepage and the tap read as "does nothing". The
  // listener below still handles back/forward and pasted links.
  const navigate = (next: string) => {
    if (window.location.hash !== next) {
      window.location.hash = next;
    }
    setHash(next);
  };

const shownStaticPage: StaticPage | null = STATIC_HASH_PAGES[hash] ?? null;
  const supportOpen = hash === "#/support";
  const footerPageOpen = shownStaticPage !== null || supportOpen;
  // Scroll position of the sign-in page when a footer page was opened,
  // restored on Back so the user lands exactly where he was.
  const savedHomeScroll = useRef<{ win: number; scroller: number } | null>(null);
  const openedFooterPageInSession = useRef(false);
  const openFooterPage = (nextHash: string) => {
    if (!footerPageOpen) {
      const scroller = document.querySelector<HTMLElement>("[data-generated-space-root]");
      savedHomeScroll.current = { win: window.scrollY, scroller: scroller?.scrollTop ?? 0 };
    }
    openedFooterPageInSession.current = true;
    navigate(nextHash);
  };
  const openLegal = (page: "terms" | "privacy") => openFooterPage(`#/${page}`);
  const goBackFromFooterPage = () => {
    if (openedFooterPageInSession.current) {
      window.history.back();
    } else {
      navigate("");
    }
  };
  // Footer page open → start at its top. Closed again (Back button or
  // browser back) → restore the sign-in page scroll position.
  const wasFooterPageOpen = useRef(footerPageOpen);
  useEffect(() => {
    const was = wasFooterPageOpen.current;
    wasFooterPageOpen.current = footerPageOpen;
    if (footerPageOpen) {
      window.scrollTo(0, 0);
      const scroller = document.querySelector<HTMLElement>("[data-generated-space-root]");
      if (scroller) scroller.scrollTop = 0;
    } else if (was && savedHomeScroll.current) {
      const saved = savedHomeScroll.current;
      savedHomeScroll.current = null;
      requestAnimationFrame(() => {
        window.scrollTo(0, saved.win);
        const scroller = document.querySelector<HTMLElement>("[data-generated-space-root]");
        if (scroller) scroller.scrollTop = saved.scroller;
      });
    }
  }, [footerPageOpen]); useEffect(() => {
    // Click Ads reliability (2026-12-12): preload/arm the pop-under
    // script at app mount — even on the sign-in page — so it has
    // the whole login + navigation time to load before the first
    // Click Ad tap. The guard blocks every event from reaching the
    // script until the Click Ads section registers its allow
    // handler, so nothing can fire it outside that button.
    ensureClickAdsArmed();
    captureReferralCode();
    // Owner order 2026-12-08: login / refresh always land on the
    // Dashboard at the top. The browser's built-in scroll
    // restoration used to bring the page back scrolled down after a
    // refresh — turn it off and start at the top on every page load.
    try {
      if ("scrollRestoration" in window.history) {
        window.history.scrollRestoration = "manual";
      }
    } catch {
      /* ignore */
    }
    window.scrollTo(0, 0);
    // Same reset for the app's real scroll container (see Dashboard):
    // the page scrolls inside [data-generated-space-root], not on the
    // window, so ITS scrollTop is what a refresh restores.
    try {
      const scroller = document.querySelector<HTMLElement>(
        "[data-generated-space-root]",
      );
      if (scroller) scroller.scrollTop = 0;
    } catch {
      /* ignore */
    }
    if (window.location.pathname === "/terms" || window.location.pathname === "/privacy") { navigate(`#${window.location.pathname}`); }
    const onHash = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHash);
    // Admin logout lands here: back on the public homepage.
    const onGoHome = () => setHash("");
    window.addEventListener(GO_HOME_EVENT, onGoHome);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener(GO_HOME_EVENT, onGoHome);
    };
  }, []);

  // Verify the active session token against the server. A stored token
  // may be a dead session left over from an older build: if the server
  // no longer knows it, drop it so the page returns to the true
  // signed-out state — header shows "Sign in" next to "Start earning
  // now" and the signed-in bottom bar (Home / Account) disappears.
  //
  // RACE GUARD: this check is keyed on the token it verified, and
  // before clearing anything it confirms that token is STILL the
  // active one. An earlier version cleared unconditionally when the
  // check settled — so a slow check of a dead token could land AFTER
  // a fresh sign-in, wiping the brand-new session (and resetting the
  // hash) a split second after it was created. The dashboard flashed
  // and vanished, or never appeared at all.
  useEffect(() => {
    if (!token) {
      // No session (e.g. signed out while a check was pending) — never
      // leave the boot hold on.
      setSessionChecked(true);
      return;
    }
    const verifiedToken = token;
    let alive = true;
    // Boot hold (see sessionChecked above): if the server is slow or
    // down, never leave a signed-in user staring at a blank screen —
    // after 5s fall back to the homepage (with its "Open dashboard"
    // button). A verification that lands after the fallback no longer
    // redirects: the user may already be reading the page.
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      setSessionChecked(true);
    };
    const fallback = window.setTimeout(finish, 5000);
    api
      .getMe({ token: verifiedToken })
      .then(() => {
        /* session confirmed — nothing to update */
        if (!alive) return;
        const wasPending = !settled;
        finish();
        // Auto-redirect (owner order 2026-12-09): a root load with a
        // verified session goes straight to the Dashboard. Only the
        // plain root (no hash / empty hash) — the admin route,
        // #/terms, #/privacy and any other hash are left exactly as
        // opened.
        if (wasPending) {
          const h = window.location.hash;
          if (h === "" || h === "#/") navigate("#/app");
        }
      })
      .catch((e: unknown) => {
        if (!alive) return;
        finish();
        if (!isAuthError(e)) return; // transient failure — keep the session
        if (tokenRef.current !== verifiedToken) return; // a newer sign-in won
        if (getSessionToken() !== verifiedToken) return; // storage moved on
        setSessionToken(null);
        setToken(null);
        if (window.location.hash.startsWith("#/app")) {
          navigate("");
        }
      });
    return () => {
      alive = false;
      window.clearTimeout(fallback);
    };
  }, [token]);

  const home = useQuery({
    queryKey: ["public-home"],
    queryFn: () => api.getPublicHome({}),
  });

  // Sign-in page games carousel (owner order 2026-12-02): the owner's
  // Admin picks when he has picked 7, else any 7 live Playtime games
  // for the visitor's own country — the server reads that country
  // from the connection itself (fix #3), the client sends nothing.
  const manyWays = useQuery({
    queryKey: ["many-ways"],
    queryFn: () => api.getManyWaysGames({}),
    // SPEED (owner order 2026-12-09): the carousel is the same 7 games
    // for every visitor — it must not refetch on every tab switch,
    // window focus, or blanket invalidation. 10 minutes fresh, then
    // it refetches once.
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
  });

  // Owner-changeable route words (owner order 2026-12-12): Admin
  // opens at /#/<admin word> and the promoter panel at
  // /#/<panel word>. The words themselves are never sent to the
  // public client (fix 2026-12-16) — the typed hash word is sent to
  // the server, which only answers which panel it opens. Until the
  // answer arrives, an unknown hash shows a plain loading screen
  // instead of flashing the homepage (the homepage must never flash
  // for the owner/promoter links, and an old/unknown word must fall
  // back to the normal site with no hint).
  const hashWord = hash.replace(/^#\//, "").split("/")[0] ?? "";
  const knownHash =
    hash === "" ||
    hash === "#/" ||
    // In-page anchor (fresh audit #20): the header/FAQ "Sign in" /
    // "Start earning now" links point at #signup, the sign-in card
    // on this same homepage. It is NOT a route word — treating it
    // as one replaced the homepage with the route-check loading
    // screen (blank page) and lost the scroll.
    hash === "#signup" ||
    hash.startsWith("#/app") ||
    hash in STATIC_HASH_PAGES ||
    hash === "#/support";
  const routeCheck = useQuery({
    queryKey: ["route-word-check", hashWord],
    queryFn: () => api.checkRouteWord({ word: hashWord }),
    enabled: !knownHash && hashWord !== "",
    staleTime: 60 * 1000,
    retry: false,
  });
  // Per-page browser title (fresh audit #1): tab/history/share show
  // which page is open instead of the homepage title everywhere.
  const routeKind = routeCheck.data?.kind;
  useEffect(() => {
    const pageTitles: Record<string, string> = {
      "#/faq": "FAQ",
      "#/privacy": "Privacy Policy",
      "#/cookies": "Cookie Policy",
      "#/terms": "Terms",
      "#/forum": "Forum",
      "#/testimonials": "Testimonials",
      "#/careers": "Careers",
      "#/support": "Support",
    };
    document.title =
      routeKind === "admin"
        ? "Admin | TapOne"
        : routeKind === "panel"
          ? "Promoter Panel | TapOne"
          : hash.startsWith("#/app")
            ? "Dashboard | TapOne"
            : pageTitles[hash]
              ? `${pageTitles[hash]} | TapOne`
              : "TapOne - Tap One Earn Money by Surveys, Offers & Games | tapone.store";
  }, [hash, routeKind]);
  // #signup anchor (fresh audit #20): once the homepage (and its
  // sign-in card) is actually rendered, scroll the card into view.
  // Covers a direct /#signup load (card does not exist yet when the
  // browser tries its native anchor jump, and the boot effect
  // resets scroll to the top) and a tap from an open footer page
  // (hero was hidden, so there was nothing to jump to). A tap while
  // already on the homepage keeps the browser's native anchor
  // scroll; this effect then just re-affirms the same position.
  useEffect(() => {
    if (hash !== "#signup" || footerPageOpen) return;
    if (token && !sessionChecked) return; // boot hold still up
    const scrollToSignup = () =>
      document
        .getElementById("signup")
        ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    const raf = requestAnimationFrame(scrollToSignup);
    // Games/carousel loading can shift the card after first paint;
    // one short retry lands on the card's settled position.
    const retry = window.setTimeout(scrollToSignup, 350);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(retry);
    };
  }, [hash, footerPageOpen, token, sessionChecked]);
  if (!knownHash && hashWord !== "" && routeCheck.isPending) {
    return <div className="min-h-screen bg-[var(--bg)]" aria-label="Loading" />;
  }
  if (routeCheck.data?.kind === "admin") {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[var(--bg)]" aria-label="Loading" />}>
        <Admin />
      </Suspense>
    );
  }
  if (routeCheck.data?.kind === "panel") {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[var(--bg)]" aria-label="Loading" />}>
        <PromoterPanel />
      </Suspense>
    );
  }

  if (hash.startsWith("#/app")) {
    if (!token) {
      return (
        <div className="min-h-screen bg-[var(--bg)]">
          <SafeAreaTopScrim backgroundColor="var(--bg)" />
          <main className="mx-auto max-w-md px-4 py-10">
            <button
              type="button"
              onClick={() => navigate("")}
              className="mb-6 text-sm font-normal text-[var(--dim)]"
            >
              ← Back to home
            </button>
            <SignInCard lang={lang}
              googleClientId={home.data ? home.data.googleClientId : null}
            googleLoadError={home.isError && !home.isFetching}
            onRetryGoogleLoad={() => void home.refetch()}
              signupCount24h={home.data?.signupCount24h ?? null}
              signupsEnabled={home.data?.signupsEnabled ?? true}
              onSignedIn={(t) => setToken(t)} onOpenLegal={openLegal}
            />
          </main>
        </div>
      );
    }
    return (
      <Suspense fallback={<div className="flex min-h-screen items-center justify-center bg-[var(--bg)]"><div className="h-10 w-10 animate-spin rounded-full border-4 border-[var(--border)] border-t-[var(--brand)]" role="status" aria-label="Loading" /></div>}>
      <Dashboard
        token={token}
        onSignOut={() => {
          void api.signOut({ token }).catch(() => undefined);
          setSessionToken(null);
          setToken(null);
          navigate("");
        }}
      />
      </Suspense>
    );
  }

  // Boot hold (owner order 2026-12-09, see sessionChecked above):
  // while a stored session is still being verified, show a plain
  // loading screen instead of the homepage — a signed-in user never
  // sees the sign-in page flash before the redirect to #/app.
  if (token && !sessionChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)]">
        <div
          className="h-10 w-10 animate-spin rounded-full border-4 border-[var(--border)] border-t-[var(--brand)]"
          role="status"
          aria-label="Loading"
        />
      </div>
    );
  }

  // Signed-in chrome (header "Open dashboard", the Home/Account bottom
  // bar) shows only with a session token. Before login there is no
  // bottom bar: Sign in lives in the header, next to "Start earning
  // now" (owner order). The token is verified against the server
  // above, so a dead leftover token is cleared and the chrome goes.
  const memberChrome = Boolean(token);

  const goApp = (tab?: DashboardTab) => {
    if (tab) {
      // One-time deep-link intent for the Dashboard's first mount
      // (homepage footer: Support). It
      // lives only in this page session — a refresh wipes it, so a
      // refresh always lands on the Dashboard (owner order
      // 2026-12-08). The Dashboard consumes and clears it on mount.
      (
        window as unknown as { __taponeTabIntent?: string }
      ).__taponeTabIntent = tab;
      try {
        window.localStorage.setItem("tapone3.tab", tab);
      } catch {
        /* ignore */
      }
    }
    navigate(tab ? `#/app/${tab}` : "#/app");
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SkipLink label="Skip to main content" />
      {/* Notch scrim matches the sticky header surface (white in
          light, dark surface in dark) — was hardcoded white, a
          bright strip in dark mode (fresh audit #16). */}
      <SafeAreaTopScrim backgroundColor="var(--surface)" />

      {/* header — white; STICKY (owner order 2026-12-02): the logo
          + Sign in / Start earning now stay pinned at the top no
          matter how far the user scrolls down the login page. */}
      <header className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex w-full max-w-6xl flex-nowrap items-center justify-between gap-1 px-2 py-3 min-[400px]:gap-3 min-[400px]:px-4">
          <Wordmark compactOnSmall />
          {memberChrome ? (
            <button
              type="button"
              onClick={() => goApp()}
              className="flex shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--brand)] px-3 py-2 font-display text-xs font-semibold text-white transition hover:bg-[var(--brand-deep)] min-[400px]:px-4 min-[400px]:text-sm"
            >
              {tp(lang, "Open dashboard")}
            </button>
          ) : (
            <div className="relative ml-auto flex min-w-0 flex-nowrap items-center justify-end gap-1 min-[400px]:gap-2">
              <button
                type="button"
                aria-label={tp(lang, "Language")}
                aria-haspopup="menu"
                aria-expanded={langMenuOpen}
                onClick={() => setLangMenuOpen((v) => !v)}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--brand)] min-[400px]:h-11 min-[400px]:w-11 ring-1 ring-[var(--brand)] transition hover:bg-orange-50"
              >
                {Icons.globe("h-5 w-5")}
              </button>
              {langMenuOpen && (
                <div role="menu" className="absolute right-0 top-full z-50 mt-2 w-48 overflow-hidden rounded-2xl bg-[var(--surface)] shadow-xl ring-1 ring-[var(--border)]">
                  {langOptions.map((o) => (
                    <button
                      key={o.code}
                      type="button"
                      role="menuitemradio"
                      aria-checked={lang === o.code}
                      onClick={() => pickLang(o.code)}
                      className={`flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-semibold ${lang === o.code ? "bg-orange-50 text-[var(--brand-deep)]" : "text-[var(--text)]"}`}
                    >
                      <span aria-hidden="true">{o.flag}</span>
                      {PRE_LOGIN_LANG_NAMES[o.code]}
                      {lang === o.code && <span className="ml-auto" aria-hidden="true">✓</span>}
                    </button>
                  ))}
                </div>
              )}
              <a
                href="#signup"
                className="flex h-11 min-w-0 items-center justify-center overflow-hidden text-ellipsis whitespace-nowrap rounded-full bg-[var(--surface)] px-1.5 font-display text-[10px] min-[360px]:px-2 min-[360px]:text-[11px] min-[400px]:px-2.5 min-[400px]:text-sm font-semibold text-[var(--text)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] min-[430px]:px-4"
              >
                {tp(lang, "Sign in")}
              </a>
              <a
                href="#signup"
                className="flex h-11 min-w-0 items-center justify-center overflow-hidden text-ellipsis whitespace-nowrap rounded-full bg-[var(--brand)] px-1.5 font-display text-[10px] min-[360px]:px-2 min-[360px]:text-[11px] min-[400px]:px-2.5 min-[400px]:text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] min-[430px]:px-4"
              >
                {tp(lang, "Start earning")}{lang === "en" ? "\u00a0now" : ""}
              </a>
            </div>
          )}
        </div>
      </header>

      {/* hero — centred Earn Smarter, mascot, sign-up / login right here.
          Hidden while a footer page is open: that page stands alone. */}
      {!footerPageOpen && (
      <section className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-6 px-4 pb-10 pt-6 sm:pb-12 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-center lg:gap-x-14 lg:gap-y-12 lg:pb-16 lg:pt-14" aria-label="Earn Smarter">
        <div className="text-center lg:text-left">
          <p aria-hidden="true" className="text-lg tracking-[0.5em] text-[var(--gold)]">✦ ✦ ✦</p>
          <h1 className="mt-2 font-display text-[40px] font-bold leading-[1.05] text-[var(--ink)] sm:text-6xl lg:text-7xl">
            {tp(lang, "Earn Smarter")}
          </h1>
          <p className="mx-auto mt-4 max-w-md text-base leading-relaxed text-[var(--dim)] lg:mx-0 lg:max-w-lg lg:text-lg">
            {tp(lang, "Earn more with high-paying games, apps, and surveys — built for real users")}
          </p>
          {/* 3-games showcase (owner order 2026-12-13): the hero
              "Start earning now" button + "Min. withdrawal" pill
              stood here — replaced by the first 3 Admin-chosen
              sign-in games, centre card bigger. */}
          {manyWays.data && manyWays.data.topGames.length > 0 && (
            <HeroGamesShowcase games={manyWays.data.topGames} money={preMoney} />
          )}
        </div>
        <div id="signup" className="mx-auto w-full max-w-md scroll-mt-24 lg:mx-0 lg:justify-self-end">
          <p className="mb-2 text-center font-display text-sm font-semibold uppercase tracking-wide text-[var(--dim)]">
            {tp(lang, "Sign up / Log in")}
          </p>
          <SignInCard lang={lang}
            googleClientId={home.data ? home.data.googleClientId : null}
            googleLoadError={home.isError && !home.isFetching}
            onRetryGoogleLoad={() => void home.refetch()}
            signupCount24h={home.data?.signupCount24h ?? null}
            signupsEnabled={home.data?.signupsEnabled ?? true}
            onOpenLegal={openLegal} onSignedIn={(t) => {
              setToken(t);
              goApp();
            }}
          />
        </div>
        {/* Sign-in page games carousel (owner order 2026-12-02): the big squirrel
            hero picture stood here — it is gone, replaced by the game
            carousel. The header squirrel logo and the favicon are NOT
            touched. When the feed has no games yet, this cell stays
            empty rather than showing a broken section. */}
        <div className="mx-auto w-full max-w-sm lg:col-span-2 lg:max-w-none">
          {manyWays.data && manyWays.data.games.length > 0 && (
            <ManyWaysToEarn games={manyWays.data.games} money={preMoney} />
          )}
        </div>
      </section>
      )}

      <main id="main-content" tabIndex={-1} className={`mx-auto w-full max-w-6xl px-3 outline-none sm:px-4 ${footerPageOpen ? "min-h-[60vh]" : ""}`}>
        {supportOpen ? (
          <SupportForm token={token} onBack={goBackFromFooterPage} lang={lang} />
        ) : shownStaticPage ? (
          <section className="py-10">
            <button
              type="button"
              onClick={goBackFromFooterPage}
              className="mb-5 text-sm font-semibold text-[var(--dim)]"
            >
              {tp(lang, "← Back")}
            </button>
            <h1 className="font-display text-3xl font-extrabold">{tp(lang, STATIC_PAGES[shownStaticPage].title)}</h1>
            <div className="mt-5 max-w-2xl space-y-4">
              {STATIC_PAGES[shownStaticPage].body.map((para) => (
                <p key={para.slice(0, 24)} className="leading-relaxed text-[var(--dim)]">
                  {tp(lang, para).replace("|", " ").replace("{0}", fmtPreMoney(500, preMoney))}
                </p>
              ))}{STATIC_PAGES[shownStaticPage].sections?.map((section) => (<div key={section.heading} className="mt-8 max-w-2xl"><h2 className="font-display text-xl font-bold">{tp(lang, section.heading)}</h2><div className="mt-3 space-y-4">{section.body.map((para) => (<p key={para.slice(0, 24)} className="leading-relaxed text-[var(--dim)]">{tp(lang, para).replace("|", " ").replace("{0}", fmtPreMoney(500, preMoney))}</p>))}</div></div>))}
            </div>
          </section>
        ) : (
          <>
            {/* Offers, Surveys and Playtime/Games live ONLY
                inside the signed-in dashboard — never on this pre-login
                page (owner order). The public page is: hero + sign-in,
                how it works, FAQ, recent payouts. */}

            {/* how it works */}
            <section className="pb-10" aria-label={tp(lang, "How it works")}>
              <h2 className="font-display text-2xl font-bold sm:text-3xl">{tp(lang, "How TapOne works")}</h2>
              <div className="mt-6 grid gap-4 sm:grid-cols-3">
                {[
                  {
                    n: "1",
                    title: "Sign in — Google or email",
                    text: "Sign in with Google, or with your email and a password. Offers and payment methods are matched to your account automatically.",
                  },
                  {
                    n: "2",
                    title: "Complete offers & play",
                    text: "Pick an offerwall, survey or game and finish the task. When the partner confirms, your payout lands in your balance.",
                  },
                  {
                    n: "3",
                    title: "Withdraw your earnings",
                    text: "Reach the minimum and cash out to Airtm, PayPal, bank, Wise, Payoneer, UPI or Binance USDT — whichever one you use.",
                  },
                ].map((step) => (
                  <div key={step.n} className="rounded-3xl bg-[var(--surface)] p-6 ring-1 ring-[var(--border)]">
                    <span className="font-display text-4xl font-bold text-[var(--brand)]">{step.n}</span>
                    <h3 className="mt-3 font-display text-lg font-semibold">{tp(lang, step.title)}</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{tp(lang, step.text)}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* FAQ — Start earning now (3rd place) */}
            <section className="pb-12" aria-label={tp(lang, "FAQ")}>
              <h2 className="font-display text-2xl font-bold sm:text-3xl">{tp(lang, "Frequently asked questions")}</h2>
              <div className="mt-5 space-y-3">
                {/* One FAQ only (audit fix 2026-12-07, U2): this
                    section renders the SAME questions and answers as
                    the static FAQ page, straight from
                    STATIC_PAGES.faq, so the two can never drift apart
                    again. Each canonical paragraph is "Question?
                    Answer…" — split at the first "? ". */}
                {STATIC_PAGES.faq.body.map((para) => {
                  const translated = tp(lang, para);
                  const cut = translated.indexOf("|");
                  const q = cut >= 0 ? translated.slice(0, cut) : translated;
                  const a = cut >= 0 ? translated.slice(cut + 1) : "";
                  return (
                    <details key={q} className="rounded-2xl bg-[var(--surface)] px-5 py-4 ring-1 ring-[var(--border)]">
                      <summary className="cursor-pointer font-display text-base font-semibold">{q}</summary>
                      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">{a}</p>
                    </details>
                  );
                })}
              </div>
              <a
                href="#signup"
                className="mt-6 inline-flex items-center rounded-full bg-[var(--brand)] px-8 py-3.5 font-display text-base font-semibold text-white transition hover:bg-[var(--brand-deep)]"
              >
                {tp(lang, "Start earning now")}
              </a>
            </section>

            {/* live cashout — pre-login, screenshot design: avatar with
                country-flag badge + masked name + amount only. No time,
                no method. No "All" label: it looked like a link but
                there is nowhere to go from the sign-in page. */}
            {home.data && home.data.recentPayouts.length > 0 && (
              <section className="pb-12" aria-label={tp(lang, "Live cashout")}>
                <h2 className="flex items-center gap-2.5 font-display text-2xl font-bold">
                  <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full bg-[var(--brand)]" />
                  {tp(lang, "Live cashout")}
                </h2>
                <ul className="mt-4 space-y-3">
                  {home.data.recentPayouts.map((p, i) => (
                    <li key={i} className="flex items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]">
                      <span className="relative h-12 w-12 shrink-0">
                        {p.pictureUrl ? (
                          <SafeImage
                            src={p.pictureUrl}
                            alt={p.name}
                            className="h-full w-full rounded-full object-cover ring-1 ring-[var(--border)]"
                          />
                        ) : p.letterAvatar ? (
                          <span className={`flex h-full w-full items-center justify-center rounded-full ${letterAvatarBg(p.letterAvatar.colorIndex)} avatar-letter text-xl font-bold text-white ring-1 ring-[var(--border)]`}>
                            {p.letterAvatar.letter}
                          </span>
                        ) : (
                          <span className="flex h-full w-full items-center justify-center rounded-full bg-[var(--surface)] avatar-letter text-xl font-bold text-[var(--brand)] ring-1 ring-[var(--border)]">
                            {(p.name || "?").slice(0, 1).toUpperCase()}
                          </span>
                        )}
                        <FlagBadge flagEmoji={p.flagEmoji} size="lg" />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-base font-normal">{p.name}</span>
                      <span className="min-w-0 shrink truncate border-l border-[var(--border)] pl-4 font-display text-base font-semibold sm:text-lg">
                        {fmtPreMoney(p.amountCents, preMoney)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </main>

      {/* footer — dark #3E342D. Mobile (owner order 2026-12-13):
          compact TWO columns — About left, Info right — instead of
          one long column filling the whole page. Laptop: brand,
          About, Info columns. */}
      <footer className="bg-[var(--ink-soft)] text-white">
        <div className="mx-auto grid max-w-6xl grid-cols-2 gap-x-6 gap-y-5 px-4 py-6 sm:gap-8 sm:py-10 lg:grid-cols-[1.3fr_1fr_1fr]">
          <div className="col-span-2 lg:col-span-1">
            <Wordmark light />
            <p className="mt-3 max-w-sm text-sm leading-relaxed text-white/65">
              {tp(lang, "Play games, complete offers and surveys, and withdraw real money. No deposits, no gambling — you only ever cash out what you earned.")}
            </p>
          </div>
          <nav aria-label={tp(lang, "About")}>
            <p className="font-display text-sm font-semibold uppercase tracking-wide text-white/50">{tp(lang, "About")}</p>
            <ul className="mt-2.5 space-y-2 text-sm font-normal text-white/85">
              <li><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-left hover:text-white" onClick={() => openFooterPage("#/faq")}>{tp(lang, "FAQ")}</button></li>
              <li><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-left hover:text-white" onClick={() => openLegal("privacy")}>{tp(lang, "Privacy Policy")}</button></li>
              <li><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-left hover:text-white" onClick={() => openFooterPage("#/cookies")}>{tp(lang, "Cookie Policy")}</button></li>
              <li><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-left hover:text-white" onClick={() => openLegal("terms")}>{tp(lang, "Terms of Service")}</button></li>
            </ul>
          </nav>
          <nav aria-label={tp(lang, "Info")}>
            <p className="font-display text-sm font-semibold uppercase tracking-wide text-white/50">{tp(lang, "Info")}</p>
            <ul className="mt-2.5 space-y-2 text-sm font-normal text-white/85">
              <li><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-left hover:text-white" onClick={() => openFooterPage("#/forum")}>{tp(lang, "Forum")}</button></li>
              <li><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-left hover:text-white" onClick={() => openFooterPage("#/testimonials")}>{tp(lang, "Testimonials")}</button></li>
              <li><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-left hover:text-white" onClick={() => openFooterPage("#/support")}>{tp(lang, "Support")}</button></li>
              <li><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-left hover:text-white" onClick={() => openFooterPage("#/careers")}>{tp(lang, "Careers")}</button></li>
            </ul>
          </nav>
        </div>
        {/* Follow Us row — always rendered (like the TapOne blog),
            with or without social links set. */}
        <div className="border-t border-white/10 px-4 py-3.5 sm:py-5">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2" aria-label={tp(lang, "Follow us")}>
            <span className="font-display text-sm font-semibold text-white">{tp(lang, "Follow us")}</span>
            {(home.data?.socialLinks ?? []).map((s) => (
              <a
                key={s.platform}
                href={s.url}
                target="_blank"
                rel="noreferrer"
                className="touch-hit relative inline-flex h-9 min-h-9 items-center justify-center rounded-full bg-white/10 px-4 text-sm font-semibold leading-none text-white ring-1 ring-white/15 transition hover:bg-[var(--brand)]"
              >
                {s.label}
              </a>
            ))}
          </div>
        </div>
        <div className={`border-t border-white/10 px-4 py-4 lg:pb-4 ${memberChrome ? "pb-24" : ""}`}>
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3">
            <FooterThemePill token={token} lang={lang} />
            <p className="text-xs text-white/45">
              {tp(lang, "© 2026 TapOne. All rights reserved. · Launched 19 November 2026.")}
            </p>
          </div>
        </div>
      </footer>

      {/* mobile bottom navigation — signed-in members only. Before
          login there is NO bottom bar: Sign in lives in the header,
          next to "Start earning now" (owner order). */}
      {memberChrome && (
        <nav
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe text-[var(--text)] lg:hidden"
          aria-label={tp(lang, "Mobile")}
        >
          <div className="grid grid-cols-2">
            <button type="button" onClick={() => window.scrollTo({ top: 0, behavior: scrollBehavior() })} className="flex flex-col items-center gap-1 py-2.5 text-xs font-normal text-[#f77419]">
              {Icons.home("h-6 w-6")} {tp(lang, "Home")}
            </button>
            <button type="button" onClick={() => goApp()} className="flex flex-col items-center gap-1 py-2.5 text-xs font-normal text-[var(--dim)]">
              {Icons.user("h-6 w-6")} {tp(lang, "Account")}
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}
