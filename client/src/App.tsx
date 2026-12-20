import { Fragment, Suspense, lazy, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
FlagImg,
getSessionToken,
letterAvatarBg,
loadGoogleIdentity,
renderGoogleButton,
setSessionToken,
useEscapeClose,
useMenuKeyboard,
  SafeImage,
  SkipLink,
  countryNameFor,
  languageNameFor,
  localeForLang,
  setDisplayLocale,
  PasswordInput,
  scrollBehavior,
} from "./lib";
import type { DashboardTab } from "./Dashboard";
import { PRE_LOGIN_LANG_KEY, PRE_LOGIN_LANG_NAMES, normalizePreLoginLang, setPreLoginFullDict, tp, type PreLoginLang } from "./preLoginI18n";
// Retest #20: Dashboard (with i18n dictionaries + LiveFeed) loads
// only after sign-in, so homepage visitors no longer download it.
// Click Ads preload stays via the small clickAds module above.
// Admin and Promoter Panel load only when their route opens, so the
// sign-in page and dashboard bundle stay light (speed, no look change).
const loadDashboard = () =>
  import("./Dashboard").then((m) => ({ default: m.Dashboard }));
const Dashboard = lazy(loadDashboard);
// Speed (owner 2026-12-19): signed-in user ke liye Dashboard chunk
// homepage ke saath hi peechay load ho jata hai — dashboard khulnay
// par alag intezaar nahi. Look bilkul same.
if (typeof window !== "undefined") {
  try {
    if (window.localStorage.getItem("tapone3.session") || document.cookie.includes("tapone3_session_present=1")) void loadDashboard();
  } catch { /* ignore */ }
}
const loadAdmin = () =>
  import("./Admin").then((m) => ({ default: m.Admin }));
const Admin = lazy(loadAdmin);
const PromoterPanel = lazy(() =>
  import("./PromoterPanel").then((m) => ({ default: m.PromoterPanel })),
);
import squirrelLogoSmall from "./assets/squirrel-logo-small.webp";
import { Gate, setVisibilityControls } from "./visibility";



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

// Show/Hide switches (owner order 2026-12-19): jo cheezein map/index
// se banti hain (How-it-works steps, FAQ, static page sections) unke
// Gate yahan literal id/group/label ke saath hain — registry scanner
// sirf literal props parhta hai, is liye dynamic id nahi chal sakta.
type GateWrap = (children: ReactNode) => ReactNode;
const identityWrap: GateWrap = (c) => c;
const HOW_STEP_GATES: { card: GateWrap; number: GateWrap; title: GateWrap; text: GateWrap }[] = [
  {
    card: (c) => (<Gate id="how.step-1-card" group="Sign up / Log in — How it works" label="Step 1 card — Sign in — Google or email">{c}</Gate>),
    number: (c) => (<Gate id="how.step-1-number" group="Sign up / Log in — How it works" label="Step 1 number">{c}</Gate>),
    title: (c) => (<Gate id="how.step-1-title" group="Sign up / Log in — How it works" label="Step 1 title">{c}</Gate>),
    text: (c) => (<Gate id="how.step-1-text" group="Sign up / Log in — How it works" label="Step 1 text">{c}</Gate>),
  },
  {
    card: (c) => (<Gate id="how.step-2-card" group="Sign up / Log in — How it works" label="Step 2 card — Complete offers and play">{c}</Gate>),
    number: (c) => (<Gate id="how.step-2-number" group="Sign up / Log in — How it works" label="Step 2 number">{c}</Gate>),
    title: (c) => (<Gate id="how.step-2-title" group="Sign up / Log in — How it works" label="Step 2 title">{c}</Gate>),
    text: (c) => (<Gate id="how.step-2-text" group="Sign up / Log in — How it works" label="Step 2 text">{c}</Gate>),
  },
  {
    card: (c) => (<Gate id="how.step-3-card" group="Sign up / Log in — How it works" label="Step 3 card — Withdraw your earnings">{c}</Gate>),
    number: (c) => (<Gate id="how.step-3-number" group="Sign up / Log in — How it works" label="Step 3 number">{c}</Gate>),
    title: (c) => (<Gate id="how.step-3-title" group="Sign up / Log in — How it works" label="Step 3 title">{c}</Gate>),
    text: (c) => (<Gate id="how.step-3-text" group="Sign up / Log in — How it works" label="Step 3 text">{c}</Gate>),
  },
];
const FAQ_QA_GATES: GateWrap[] = [
  (c) => (<Gate id="faq.qa-1" group="Sign up / Log in — FAQ" label="Question and answer 1">{c}</Gate>),
  (c) => (<Gate id="faq.qa-2" group="Sign up / Log in — FAQ" label="Question and answer 2">{c}</Gate>),
  (c) => (<Gate id="faq.qa-3" group="Sign up / Log in — FAQ" label="Question and answer 3">{c}</Gate>),
];
// About/Contact server-rendered pages hain (App mein nahi khultay),
// is liye unke switch yahan nahi — baaki har static page ka master,
// intro aur har section alag gate hai.
const PAGE_GATES: Partial<Record<StaticPage, { master: GateWrap; body: GateWrap[]; sections: GateWrap[] }>> = {
  privacy: {
    master: (c) => (<Gate id="page.privacy.master" group="Pages — Privacy Policy" label="Privacy Policy page (whole page)">{c}</Gate>),
    body: [
      (c) => (<Gate id="page.privacy.intro" group="Pages — Privacy Policy" label="Privacy Policy intro text">{c}</Gate>),
    ],
    sections: [
      (c) => (<Gate id="page.privacy.section-1" group="Pages — Privacy Policy" label="Privacy Policy section 1 — Who we are">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-2" group="Pages — Privacy Policy" label="Privacy Policy section 2 — What we collect">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-3" group="Pages — Privacy Policy" label="Privacy Policy section 3 — How we use your information">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-4" group="Pages — Privacy Policy" label="Privacy Policy section 4 — Lawful basis for processing (GDPR)">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-5" group="Pages — Privacy Policy" label="Privacy Policy section 5 — What we share">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-6" group="Pages — Privacy Policy" label="Privacy Policy section 6 — Cookies">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-7" group="Pages — Privacy Policy" label="Privacy Policy section 7 — Data retention">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-8" group="Pages — Privacy Policy" label="Privacy Policy section 8 — Data safety">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-9" group="Pages — Privacy Policy" label="Privacy Policy section 9 — Your rights under the GDPR (EU users)">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-10" group="Pages — Privacy Policy" label="Privacy Policy section 10 — Your rights under the CCPA and CPRA (California users)">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-11" group="Pages — Privacy Policy" label="Privacy Policy section 11 — Your choices and withdrawing consent">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-12" group="Pages — Privacy Policy" label="Privacy Policy section 12 — Changes to this policy">{c}</Gate>),
      (c) => (<Gate id="page.privacy.section-13" group="Pages — Privacy Policy" label="Privacy Policy section 13 — Contact">{c}</Gate>),
    ],
  },
  terms: {
    master: (c) => (<Gate id="page.terms.master" group="Pages — Terms of Service" label="Terms of Service page (whole page)">{c}</Gate>),
    body: [
      (c) => (<Gate id="page.terms.intro" group="Pages — Terms of Service" label="Terms of Service intro text">{c}</Gate>),
    ],
    sections: [
      (c) => (<Gate id="page.terms.section-1" group="Pages — Terms of Service" label="Terms of Service section 1 — What TapOne is">{c}</Gate>),
      (c) => (<Gate id="page.terms.section-2" group="Pages — Terms of Service" label="Terms of Service section 2 — Your account">{c}</Gate>),
      (c) => (<Gate id="page.terms.section-3" group="Pages — Terms of Service" label="Terms of Service section 3 — How earnings work">{c}</Gate>),
      (c) => (<Gate id="page.terms.section-4" group="Pages — Terms of Service" label="Terms of Service section 4 — Withdrawals">{c}</Gate>),
      (c) => (<Gate id="page.terms.section-5" group="Pages — Terms of Service" label="Terms of Service section 5 — Fair use">{c}</Gate>),
      (c) => (<Gate id="page.terms.section-6" group="Pages — Terms of Service" label="Terms of Service section 6 — Content and availability">{c}</Gate>),
      (c) => (<Gate id="page.terms.section-7" group="Pages — Terms of Service" label="Terms of Service section 7 — Changes to these terms">{c}</Gate>),
    ],
  },
  cookies: {
    master: (c) => (<Gate id="page.cookies.master" group="Pages — Cookie Policy" label="Cookie Policy page (whole page)">{c}</Gate>),
    body: [
      (c) => (<Gate id="page.cookies.paragraph-1" group="Pages — Cookie Policy" label="Cookie Policy paragraph 1">{c}</Gate>),
      (c) => (<Gate id="page.cookies.paragraph-2" group="Pages — Cookie Policy" label="Cookie Policy paragraph 2">{c}</Gate>),
      (c) => (<Gate id="page.cookies.paragraph-3" group="Pages — Cookie Policy" label="Cookie Policy paragraph 3">{c}</Gate>),
    ],
    sections: [
    ],
  },
  faq: {
    master: (c) => (<Gate id="page.faq.master" group="Pages — FAQ" label="FAQ page (whole page)">{c}</Gate>),
    body: [
      (c) => (<Gate id="page.faq.qa-1" group="Pages — FAQ" label="FAQ question and answer 1">{c}</Gate>),
      (c) => (<Gate id="page.faq.qa-2" group="Pages — FAQ" label="FAQ question and answer 2">{c}</Gate>),
      (c) => (<Gate id="page.faq.qa-3" group="Pages — FAQ" label="FAQ question and answer 3">{c}</Gate>),
    ],
    sections: [
    ],
  },
  forum: {
    master: (c) => (<Gate id="page.forum.master" group="Pages — Forum" label="Forum page (whole page)">{c}</Gate>),
    body: [
      (c) => (<Gate id="page.forum.intro" group="Pages — Forum" label="Forum intro text">{c}</Gate>),
    ],
    sections: [
      (c) => (<Gate id="page.forum.section-1" group="Pages — Forum" label="Forum section 1 — Live Chat — talk with members">{c}</Gate>),
      (c) => (<Gate id="page.forum.section-2" group="Pages — Forum" label="Forum section 2 — Help — talk with the TapOne team">{c}</Gate>),
      (c) => (<Gate id="page.forum.section-3" group="Pages — Forum" label="Forum section 3 — Community rules">{c}</Gate>),
      (c) => (<Gate id="page.forum.section-4" group="Pages — Forum" label="Forum section 4 — Contact us through Support">{c}</Gate>),
    ],
  },
  testimonials: {
    master: (c) => (<Gate id="page.testimonials.master" group="Pages — Testimonials" label="Testimonials page (whole page)">{c}</Gate>),
    body: [
      (c) => (<Gate id="page.testimonials.intro" group="Pages — Testimonials" label="Testimonials intro text">{c}</Gate>),
    ],
    sections: [
      (c) => (<Gate id="page.testimonials.section-1" group="Pages — Testimonials" label="Testimonials section 1 — Proof Rewards — get rewarded for real proof">{c}</Gate>),
      (c) => (<Gate id="page.testimonials.section-2" group="Pages — Testimonials" label="Testimonials section 2 — How to share your story">{c}</Gate>),
      (c) => (<Gate id="page.testimonials.section-3" group="Pages — Testimonials" label="Testimonials section 3 — Check us yourself">{c}</Gate>),
      (c) => (<Gate id="page.testimonials.section-4" group="Pages — Testimonials" label="Testimonials section 4 — Contact us through Support">{c}</Gate>),
    ],
  },
  careers: {
    master: (c) => (<Gate id="page.careers.master" group="Pages — Careers" label="Careers page (whole page)">{c}</Gate>),
    body: [
      (c) => (<Gate id="page.careers.intro" group="Pages — Careers" label="Careers intro text">{c}</Gate>),
    ],
    sections: [
      (c) => (<Gate id="page.careers.section-1" group="Pages — Careers" label="Careers section 1 — No open roles today">{c}</Gate>),
      (c) => (<Gate id="page.careers.section-2" group="Pages — Careers" label="Careers section 2 — Roles we expect to open first">{c}</Gate>),
      (c) => (<Gate id="page.careers.section-3" group="Pages — Careers" label="Careers section 3 — Introduce yourself anyway">{c}</Gate>),
      (c) => (<Gate id="page.careers.section-4" group="Pages — Careers" label="Careers section 4 — Contact us through Support">{c}</Gate>),
    ],
  },
};

// Pre-login amounts are always USD (owner order 2026-12-02) — the
// carousel shows dollars, with trailing zeros
// trimmed the way Playtime card prices are shown ($10, $2.45).
function fmtGamePrice(cents: number, lang = "en"): string {
  // Audit #22: price hamesha 2 decimal — $19.70, kabhi $19.7 nahi.
  if (lang === "en") return "$" + (cents / 100).toFixed(2);
  try {
    // Owner 2026-12-19: US$ kabhi nahi, hamesha $.
    return "$" + new Intl.NumberFormat(localeForLang(lang), {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format(cents / 100);
  } catch {
    return "$" + (cents / 100).toFixed(2);
  }
}
// Pre-login display money (owner order 2026-12-18): English = USD;
// choosing the IP country's language shows that country's currency
// converted at the real FX rate (server, fallback snapshot). Stored
// amounts stay USD cents — display only.
export type PreMoney = { currency: string; rate: number };
export function fmtPreMoney(cents: number, money: PreMoney | null, lang = "en"): string {
  if (!money || money.currency === "USD" || !(money.rate > 0)) return fmtGamePrice(cents, lang);
  try {
    const converted = (cents / 100) * money.rate;
    return new Intl.NumberFormat(localeForLang(lang), {
      style: "currency", currency: money.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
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
function ManyWaysToEarn({ games, money, lang }: { games: ManyWaysGame[]; money: PreMoney | null; lang: PreLoginLang }) {
  // Smooth endless auto-scroll (owner order 2026-12-13): on laptop
  // all 12 cards fit in one row, so the old step carousel never moved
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
  // Fix 26 (RTL patti): in ar/fa/he/dv the page is dir=rtl, where
  // browsers run scrollLeft backwards (0 to negative, or reversed
  // in Safari) and ignore the negative margin-left below — the
  // glide stood still and empty space showed on one side. The
  // strip itself is pinned dir=ltr so the glide + full-bleed math
  // is identical in every language; each card keeps the page
  // direction so its title/price alignment is unchanged. LTR
  // languages render exactly as before.
  const cardDir = lang === "ar" || lang === "fa" || lang === "he" || lang === "dv" ? "rtl" : "ltr";
  return (
    // Option A full-bleed (owner 2026-12-15): the row breaks out of
    // the page padding and runs edge to edge on mobile and laptop,
    // so no white space shows at the left/right. Card size and the
    // glide loop are unchanged; nothing else on the page moves.
    <Gate id="carousel.section" group="Sign up / Log in — Games carousel" label="Games carousel (whole section)">
    <div
      dir="ltr"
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
          <Fragment key={`${g.key}-${i}`}>
          <Gate id="carousel.card" group="Sign up / Log in — Games carousel" label="Game card">
          <button
            key={`${g.key}-${i}`}
            type="button"
            dir={cardDir}
            aria-hidden={i >= games.length || undefined}
            tabIndex={i >= games.length ? -1 : undefined}
            onClick={goSignup}
            className="w-[120px] shrink-0 rounded-2xl bg-[var(--surface)] p-2 text-start ring-1 ring-[var(--border)] shadow-sm transition hover:ring-[var(--brand)] lg:w-[152px] lg:p-2.5"
          >
            <Gate id="carousel.card-image" group="Sign up / Log in — Games carousel" label="Game card picture">
            {g.imageUrl ? (
              <SafeImage
                src={g.imageUrl}
                alt={g.title}
                fallbackIcon
                loading="lazy"
                className="aspect-square w-full rounded-xl object-cover"
              />
            ) : (
              <div className="flex aspect-square w-full items-center justify-center rounded-xl bg-[var(--surface-2)] text-[var(--brand)]">{Icons.game("h-12 w-12")}</div>
            )}
            </Gate>
            <Gate id="carousel.card-name" group="Sign up / Log in — Games carousel" label="Game card name">
            <p className="mt-2 min-h-[2.6em] break-words text-[13px] font-semibold leading-snug text-[var(--text)]">
              {g.title}
            </p>
            </Gate>
            <Gate id="carousel.card-price" group="Sign up / Log in — Games carousel" label="Game card price">
            <p className="mt-0.5 break-words text-sm font-semibold text-[var(--brand)]">
              {fmtPreMoney(g.payoutCents, money, lang)}
            </p>
            </Gate>
          </button>
          </Gate>
          </Fragment>
        ))}
      </div>
    </div>
    </Gate>
  );
}

// Sign-in hero 3-games showcase (owner order 2026-12-13): replaces
// the hero "Start earning now" button + "Min. withdrawal" pill. The
// games are the Admin "Top sign-in games (3)" picks, chosen
// separately from the 12 carousel games (owner order 2026-12-13;
// the server falls back to the first 3 carousel games when no top
// picks are set). The first chosen game sits in
// the centre, bigger and
// raised; the 2nd and 3rd picks flank it with a gap between the
// cards (owner chose this first version 2026-12-13). Tapping a card scrolls
// to the sign-up card — earning needs an account. No ratings, no
// user counts, prices are the games' real feed prices.
function HeroGamesShowcase({ games, money, lang }: { games: ManyWaysGame[]; money: PreMoney | null; lang: PreLoginLang }) {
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
          <Fragment key={g.key}>
          <Gate id="hero.card" group="Sign up / Log in — Hero" label="Hero game card">
          <button
            key={g.key}
            type="button"
            onClick={goSignup}
            className={`min-w-0 rounded-3xl bg-[var(--surface)] p-2 pb-3 text-start ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)] sm:p-2.5 sm:pb-4 ${
              centre
                ? "flex-[1.2] shadow-[0_14px_34px_rgba(232,93,4,0.22)]"
                : "flex-1 shadow-md"
            }`}
          >
            <Gate id="hero.card-image" group="Sign up / Log in — Hero" label="Hero game card picture">
            {g.imageUrl ? (
              <SafeImage
                src={g.imageUrl}
                alt={g.title}
                fallbackIcon
                loading="lazy"
                className="aspect-square w-full rounded-2xl object-cover"
              />
            ) : (
              <div className="flex aspect-square w-full items-center justify-center rounded-2xl bg-[var(--surface-2)] text-[var(--brand)]">{Icons.game("h-12 w-12")}</div>
            )}
            </Gate>
            <Gate id="hero.card-name" group="Sign up / Log in — Hero" label="Hero game card name">
            <p
              className={`mt-2 min-h-[2.6em] break-words font-semibold leading-snug text-[var(--text)] ${
                centre ? "text-[15px] sm:text-base lg:text-lg" : "text-sm sm:text-[15px] lg:text-base"
              }`}
            >
              {g.title}
            </p>
            </Gate>
            <Gate id="hero.card-price" group="Sign up / Log in — Hero" label="Hero game card price">
            <p
              className={`mt-0.5 break-words font-display font-bold text-[var(--brand)] ${
                centre ? "text-[clamp(13px,4.2vw,20px)] sm:text-2xl lg:text-3xl" : "text-[clamp(12px,3.8vw,18px)] sm:text-xl lg:text-2xl"
              }`}
            >
              {fmtPreMoney(g.payoutCents, money, lang)}
            </p>
            </Gate>
          </button>
          </Gate>
          </Fragment>
        );
      })}
    </div>
  );
}

// Games row space reserve (owner 2026-12-19): jagah pehle se rakhi
// hai taake sign-up card jump na kare, lekin koi skeleton box
// dikhta nahi — khaali jagah, phir asal cards usi jagah.
function HeroGamesSkeleton() {
  return (
    <div aria-hidden="true" className="invisible mx-auto mt-7 flex w-full max-w-md items-end justify-center gap-3 sm:max-w-lg sm:gap-4 lg:mx-0 lg:mt-10 lg:max-w-none lg:gap-5">
      {[0, 1, 2].map((i) => {
        const centre = i === 1;
        return (
          <div key={i} className={`min-w-0 p-2 pb-3 sm:p-2.5 sm:pb-4 ${centre ? "flex-[1.2]" : "flex-1"}`}>
            <div className="aspect-square w-full" />
            <p className={`mt-2 leading-snug ${centre ? "text-[15px] sm:text-base lg:text-lg" : "text-sm sm:text-[15px] lg:text-base"}`}>Game</p>
            <p className={`mt-0.5 font-display font-bold ${centre ? "text-[clamp(13px,4.2vw,20px)] sm:text-2xl lg:text-3xl" : "text-[clamp(12px,3.8vw,18px)] sm:text-xl lg:text-2xl"}`}>$0</p>
          </div>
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
  // Blocked appeal (owner order 2026-12-20): appeal isi blocked
  // screen par likhi jati hai — email + message seedha Admin Inbox.
  const [appealToken, setAppealToken] = useState<string | null>(null);
  const [appealEmail, setAppealEmail] = useState("");
  const [appealBody, setAppealBody] = useState("");
  const [appealSent, setAppealSent] = useState(false);
  const [appealError, setAppealError] = useState<string | null>(null);
  const showBlocked = (result: { appealToken?: string | null; appealEmail?: string | null }) => {
    setAppealToken(result.appealToken ?? null);
    setAppealEmail(result.appealEmail ?? "");
    setAppealBody("");
    setAppealSent(false);
    setAppealError(null);
    setBlockedMsg("blocked");
  };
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
        showBlocked(result);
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
  const [emailAddr, setEmailAddr] = useState(() => {
    try { return window.sessionStorage.getItem("tapone3.preEmail") ?? ""; } catch { return ""; }
  });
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
  // Fix 4+9 (2026-12-19): Enter submits from every field (password
  // and code included), and a wrong email puts the cursor back in
  // the email field so it can be fixed right away.
  const focusField = (id: string) =>
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  const enterSubmits = (submit: () => void) => (e: ReactKeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); submit(); }
  };

  const signedInFromEmail = (result: { status: string; token: string | null; appealToken?: string | null; appealEmail?: string | null }) => {
    if (result.status === "ok" && result.token) {
      setSessionToken(result.token);
      clearReferralCode();
      onSignedIn(result.token);
    } else if (result.status === "blocked") {
      showBlocked(result);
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

  const sendAppeal = useMutation({
    mutationFn: async () =>
      api.sendBlockedAppeal({
        appealToken: appealToken ?? "",
        email: appealEmail.trim(),
        body: appealBody.trim(),
      }),
    onSuccess: () => setAppealSent(true),
    onError: (error) => setAppealError(error.message),
  });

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
        setEmailInfo(tp(lang, "We sent a 6-digit code to {0} — enter it below to activate your account.").replace("{0}", emailAddr.trim()));
        setEmailView("code");
      } else if (result.status === "email_unavailable") {
        setEmailError(tp(lang, "Today's email limit is full — please try after 5am PKT, or continue with Google below."));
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
      focusField("entry-email");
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
      else if (result.status === "email_unavailable") setEmailError(tp(lang, "Today's email limit is full — please try after 5am PKT, or continue with Google below."));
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
      focusField("email-addr");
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

  const submitForgot = () => {
    clearEmailError();
    setEmailInfo(null);
    if (!forgotEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(forgotEmail.trim())) {
      fieldError("forgot-email", tp(lang, "Enter a valid email address."));
      focusField("forgot-email");
      return;
    }
    forgotRequest.mutate();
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
    // Blocked appeal (owner order 2026-12-20): blocked banda sign in
    // nahi kar sakta, is liye appeal yahin isi screen par — apni
    // email + appeal likhe, seedha Admin Inbox mein show hogi.
    const appealInputCls =
      "mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--brand)]";
    return (
      <Gate id="auth.blocked-box" group="Sign up / Log in — Sign-in card" label="Account blocked box">
      <div className="rounded-2xl border border-red-300 bg-red-50 p-5 text-start dark:border-red-900 dark:bg-red-950/40">
        <Gate id="auth.blocked-title" group="Sign up / Log in — Sign-in card" label="Account blocked heading">
        <p className="font-display text-base font-semibold text-red-700 dark:text-red-300">
          {tp(lang, "Account blocked")}
        </p>
        </Gate>
        <Gate id="auth.blocked-text" group="Sign up / Log in — Sign-in card" label="Account blocked text">
        <p className="mt-1 text-sm text-red-700/90 dark:text-red-200/90">
          {tp(lang, "This account has been blocked. If you think this is a mistake, write your appeal below with your email — it goes straight to our team.")}
        </p>
        </Gate>
        {appealSent ? (
          <Gate id="auth.blocked-appeal-sent" group="Sign up / Log in — Sign-in card" label="Blocked appeal sent confirmation">
          <p className="mt-4 rounded-2xl bg-[var(--surface)] px-4 py-4 text-center text-sm font-medium text-[var(--text)]" role="status">
            {tp(lang, "Message sent. Thank you — we will reply to your email.")}
          </p>
          </Gate>
        ) : (
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              setAppealError(null);
              if (!appealEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(appealEmail.trim())) {
                setAppealError(tp(lang, "Enter a valid email address."));
                document.getElementById("blocked-appeal-email")?.focus();
                return;
              }
              if (!appealBody.trim()) {
                setAppealError(tp(lang, "Write your message first."));
                document.getElementById("blocked-appeal-message")?.focus();
                return;
              }
              sendAppeal.mutate();
            }}
          >
            <div>
              <Gate id="auth.blocked-appeal-email-label" group="Sign up / Log in — Sign-in card" label="Blocked appeal email label">
              <label htmlFor="blocked-appeal-email" className="block text-sm font-semibold text-[var(--text)]">{tp(lang, "Email address")}</label>
              </Gate>
              <Gate id="auth.blocked-appeal-email-box" group="Sign up / Log in — Sign-in card" label="Blocked appeal email box">
              <input
                id="blocked-appeal-email"
                type="email"
                autoComplete="email"
                value={appealEmail}
                onChange={(e) => setAppealEmail(e.target.value)}
                className={appealInputCls}
              />
              </Gate>
            </div>
            <div>
              <Gate id="auth.blocked-appeal-message-label" group="Sign up / Log in — Sign-in card" label="Blocked appeal message label">
              <label htmlFor="blocked-appeal-message" className="block text-sm font-semibold text-[var(--text)]">{tp(lang, "Message")}</label>
              </Gate>
              <Gate id="auth.blocked-appeal-message-box" group="Sign up / Log in — Sign-in card" label="Blocked appeal message box">
              <textarea
                id="blocked-appeal-message"
                rows={4}
                maxLength={2000}
                value={appealBody}
                onChange={(e) => setAppealBody(e.target.value)}
                placeholder={tp(lang, "Write your message…")}
                className={appealInputCls}
              />
              </Gate>
            </div>
            {appealError && (
              <Gate id="auth.blocked-appeal-error" group="Sign up / Log in — Sign-in card" label="Blocked appeal error line">
              <p className="text-sm font-medium text-red-700 dark:text-red-300" role="alert">{appealError}</p>
              </Gate>
            )}
            <Gate id="auth.blocked-appeal-send" group="Sign up / Log in — Sign-in card" label="Blocked appeal send button">
            <button
              type="submit"
              disabled={sendAppeal.isPending || !appealToken}
              className="w-full rounded-full bg-[var(--brand)] px-4 py-3 text-sm font-semibold text-white disabled:opacity-60"
            >
              {sendAppeal.isPending ? tp(lang, "Sending…") : tp(lang, "Send message")}
            </button>
            </Gate>
          </form>
        )}
        <Gate id="auth.blocked-back" group="Sign up / Log in — Sign-in card" label="Blocked back to log in button">
        <button
          type="button"
          onClick={() => setBlockedMsg(null)}
          className="mt-3 text-sm font-semibold text-red-700 dark:text-red-300"
        >
          {tp(lang, "Back to log in")}
        </button>
        </Gate>
      </div>
      </Gate>
    );
  }
  if (blockedMsg === "country_banned") {
    // Generic on purpose: no country is ever named or shown to users,
    // even here — the server enforces the ban without sending which
    // country it is.
    return (
      <Gate id="auth.country-banned-box" group="Sign up / Log in — Sign-in card" label="Signups not available box">
      <div className="rounded-2xl border border-red-300 bg-red-50 p-5 text-start dark:border-red-900 dark:bg-red-950/40">
        <div className="flex items-start gap-3">
          <Gate id="auth.country-banned-icon" group="Sign up / Log in — Sign-in card" label="Signups not available icon">
          <span className="text-red-600 dark:text-red-400">{Icons.ban("h-7 w-7")}</span>
          </Gate>
          <div>
            <Gate id="auth.country-banned-title" group="Sign up / Log in — Sign-in card" label="Signups not available heading">
            <p className="font-display text-base font-semibold text-red-700 dark:text-red-300">
              {tp(lang, "Signups are not available right now")}
            </p>
            </Gate>
            <Gate id="auth.country-banned-text" group="Sign up / Log in — Sign-in card" label="Signups not available text">
            <p className="mt-1 text-sm text-red-700/90 dark:text-red-200/90">
              {tp(lang, "New accounts cannot be created from your current connection right now. If you already have an account, please try signing in — this block only stops new signups.")}
            </p>
            </Gate>
            <Gate id="auth.country-banned-retry" group="Sign up / Log in — Sign-in card" label="Try again button (signups not available)">
            <button
              type="button"
              onClick={() => setBlockedMsg(null)}
              className="mt-3 rounded-full bg-red-600 px-4 py-2 text-sm font-semibold text-white"
            >
              {tp(lang, "Try again")}
            </button>
            </Gate>
          </div>
        </div>
      </div>
      </Gate>
    );
  }

  if (blockedMsg === "signups_closed") {
    // Emergency signup switch OFF (owner fix #41): new accounts are
    // paused, existing accounts are not affected at all.
    return (
      <Gate id="auth.signups-closed-box" group="Sign up / Log in — Sign-in card" label="New signups paused box">
      <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-start dark:border-amber-900 dark:bg-amber-950/40">
        <Gate id="auth.signups-closed-title" group="Sign up / Log in — Sign-in card" label="New signups paused heading">
        <p className="font-display text-base font-semibold text-amber-800 dark:text-amber-200">
          {tp(lang, "New signups are paused right now")}
        </p>
        </Gate>
        <Gate id="auth.signups-closed-text" group="Sign up / Log in — Sign-in card" label="New signups paused text">
        <p className="mt-1 text-sm text-amber-800/90 dark:text-amber-100/90">
          {tp(lang, "New accounts cannot be created at the moment. If you already have an account, you can still sign in as usual.")}
        </p>
        </Gate>
        <Gate id="auth.signups-closed-button" group="Sign up / Log in — Sign-in card" label="Sign in instead button">
        <button
          type="button"
          onClick={() => setBlockedMsg(null)}
          className="mt-3 rounded-full bg-[var(--brand)] px-4 py-2 text-sm font-semibold text-white"
        >
          {tp(lang, "Sign in instead")}
        </button>
        </Gate>
      </div>
      </Gate>
    );
  }

  return (
    <div className={compact ? "" : "rounded-2xl bg-[var(--surface)] p-5 shadow-[0_30px_60px_rgba(51,51,51,0.10)] ring-1 ring-[var(--border)] sm:p-8"}>
      {/* Card redesign (owner order 2026-12-13): title only, no line
          under it, no agree tick, no explanatory small text. First
          step is the email field; the check routes to log-in or
          sign-up. Space is left below Google for future buttons. */}
      <Gate id="auth.title" group="Sign up / Log in — Sign-in card" label="Card title — Start earning now">
      <p className="text-center font-display text-[28px] font-bold leading-tight text-[var(--text)]">
        {tp(lang, "Start earning now")}
      </p>
      </Gate>
      {!showEmail ? (
        <div className="mt-5">
          <Gate id="auth.email-route" group="Sign up / Log in — Sign-in card" label="Email sign-in route (whole email part)">
          <Gate id="auth.entry-email-label" group="Sign up / Log in — Sign-in card" label="Email address label (first step)">
          <label htmlFor="entry-email" className="mb-1 block text-start text-sm font-semibold">{tp(lang, "Email address")}</label>
          </Gate>
          <Gate id="auth.entry-email-box" group="Sign up / Log in — Sign-in card" label="Email address box (first step)">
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
          </Gate>
          {emailError && (
            <Gate id="auth.entry-error" group="Sign up / Log in — Sign-in card" label="Email error line (first step)">
            <p id="email-form-error" role="alert" className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
              {tp(lang, emailError)}
            </p>
            </Gate>
          )}
          <Gate id="auth.continue-button" group="Sign up / Log in — Sign-in card" label="Continue button">
          <button
            type="button"
            onClick={submitEntryEmail}
            disabled={checkEmail.isPending}
            className="mt-3 w-full rounded-xl bg-[var(--brand)] px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
          >
            {checkEmail.isPending ? tp(lang, "Please wait…") : tp(lang, "Continue")}
          </button>
          </Gate>
          </Gate>
          <Gate id="auth.or-divider" group="Sign up / Log in — Sign-in card" label="Or divider line">
          <div className="mt-4 flex items-center gap-3" aria-hidden="true">
            <span className="h-px flex-1 bg-[var(--border)]" />
            <span className="text-sm text-[var(--dim)]">{tp(lang, "or")}</span>
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>
          </Gate>
          {/* Fixed 44px-tall, max-400px-wide slot reserved from the
              first paint (skeleton = exact button size) so nothing
              below jumps when home data / Google's button arrives. */}
          <Gate id="auth.google-button" group="Sign up / Log in — Sign-in card" label="Google sign-in button">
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
          </Gate>
          {googleClientId === null && googleLoadError && !formError && (
            <Gate id="auth.google-load-error" group="Sign up / Log in — Sign-in card" label="Google load error line">
            <p role="alert" className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
              {tp(lang, "Google sign-in could not load. Tap the button to try again, or continue with email above.")}
            </p>
            </Gate>
          )}
          {formError && (
            <Gate id="auth.form-error" group="Sign up / Log in — Sign-in card" label="Sign-in error line (first step)">
            <p role="alert" className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
              {tp(lang, formError)}
            </p>
            </Gate>
          )}
        </div>
      ) : (
        <div className="mt-4">
          <Gate id="auth.back-button" group="Sign up / Log in — Sign-in card" label="Back button (second step)">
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
          </Gate>
          {/* Owner order 2026-12-19: email check banda ko sahi page
              par le jata hai (account wala Log in, naya Sign up).
              Log in page par right side Sign up option, Sign up page
              par bhi right side Sign in option (match) — click karte hi doosra
              page khul jata hai, confuse na ho. */}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Gate id="auth.step-heading" group="Sign up / Log in — Sign-in card" label="Log in / Sign up heading (second step)">
            <p className="font-display text-base font-semibold text-[var(--text)]">
              {emailView === "forgot"
                ? tp(lang, "Forgot password")
                : emailMode === "login"
                  ? tp(lang, "Log in")
                  : tp(lang, "Sign up")}
            </p>
            </Gate>
            <Gate id="auth.switch-pill" group="Sign up / Log in — Sign-in card" label="Sign up / Sign in switch pill (right side)">
            <button
              type="button"
              onClick={() => {
                clearEmailError();
                setEmailInfo(null);
                setEmailPass("");
                setEmailMode(emailMode === "login" ? "signup" : "login");
                setEmailView("main");
              }}
              className={`shrink-0 rounded-full bg-[var(--surface-2)] px-3.5 py-1.5 text-sm font-semibold text-[var(--brand-deep)] ring-1 ring-[var(--border)] transition hover:bg-[var(--brand)] hover:text-white ms-auto`}
            >
              {emailMode === "login" ? tp(lang, "Sign up") : tp(lang, "Sign in")}
            </button>
            </Gate>
          </div>
        </div>
      )}
      {showEmail && emailInfo && (
        <Gate id="auth.info-line" group="Sign up / Log in — Sign-in card" label="Info line (second step)">
        <p role="status" className="mt-3 text-center text-sm font-medium text-[#f77419] dark:text-[var(--brand)]">
          {tp(lang, emailInfo)}
        </p>
        </Gate>
      )}
      {showEmail && emailError && (
        <Gate id="auth.step-error" group="Sign up / Log in — Sign-in card" label="Error line (second step)">
        <p id="email-form-error" role="alert" className="mt-3 text-center text-sm font-medium text-red-600 dark:text-red-400">
          {tp(lang, emailError)}
        </p>
        </Gate>
      )}
      {showEmail && emailView === "main" && (
        <div className="mt-4">
          <div className="space-y-3">
            {emailMode === "signup" && (
              <div>
                <Gate id="auth.username-label" group="Sign up / Log in — Sign-in card" label="Username label">
                <label htmlFor="email-username" className="text-sm font-normal">{tp(lang, "Username")}</label>
                </Gate>
                <Gate id="auth.username-box" group="Sign up / Log in — Sign-in card" label="Username box">
                <input id="email-username" {...errProps("email-username")} type="text" value={emailUsername} onChange={(e) => setEmailUsername(e.target.value.toLowerCase())} onKeyDown={enterSubmits(submitEmailMain)} placeholder={tp(lang, "Username")} autoComplete="username" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
                </Gate>
              </div>
            )}
            <div>
              <Gate id="auth.email-label" group="Sign up / Log in — Sign-in card" label="Email label (second step)">
              <label htmlFor="email-addr" className="text-sm font-normal">{tp(lang, "Email")}</label>
              </Gate>
              <Gate id="auth.email-box" group="Sign up / Log in — Sign-in card" label="Email box (second step)">
              <input id="email-addr" {...errProps("email-addr")} type="email" value={emailAddr} onChange={(e) => setEmailAddr(e.target.value)} onKeyDown={enterSubmits(submitEmailMain)} placeholder="you@example.com" autoComplete="email" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
              </Gate>
            </div>
            <div>
              <Gate id="auth.password-label" group="Sign up / Log in — Sign-in card" label="Password label">
              <label htmlFor="email-pass" className="text-sm font-normal">{tp(lang, "Password")} {emailMode === "signup" && <Gate id="auth.password-length-note" group="Sign up / Log in — Sign-in card" label="Password length note in label"><span className="font-normal text-[var(--dim)]">{tp(lang, "(at least 8 characters)")}</span></Gate>}</label>
              </Gate>
              <Gate id="auth.password-box" group="Sign up / Log in — Sign-in card" label="Password box (eye button included)">
              <PasswordInput id="email-pass" {...errProps("email-pass")} value={emailPass} onChange={(e) => setEmailPass(e.target.value)} onKeyDown={enterSubmits(submitEmailMain)} placeholder={tp(lang, "Your password")} autoComplete={emailMode === "signup" ? "new-password" : "current-password"} className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
              </Gate>
              {emailMode === "signup" && (
                <Gate id="auth.password-length-line" group="Sign up / Log in — Sign-in card" label="Password length line">
                <p aria-live="polite" className={`mt-1 text-xs font-medium ${emailPass.length >= 8 ? "text-[#f77419] dark:text-[#f77419]" : emailPass.length > 0 ? "text-red-600 dark:text-red-400" : "text-[var(--dim)]"}`}>
                  {emailPass.length >= 8 ? tp(lang, "✓ Password is long enough") : emailPass.length > 0 ? tp(lang, "✗ Password must be at least 8 characters") : tp(lang, "Password must be at least 8 characters.")}
                </p>
                </Gate>
              )}
            </div>
            <Gate id="auth.submit-button" group="Sign up / Log in — Sign-in card" label="Sign up / Log in submit button">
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
            </Gate>
            {emailMode === "login" && (
              <Gate id="auth.forgot-link" group="Sign up / Log in — Sign-in card" label="Forgot password link">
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
                  {tp(lang, "Forgot password?")}
                </button>
              </p>
              </Gate>
            )}
          </div>
        </div>
      )}
      {showEmail && emailView === "code" && (
        <div className="mt-4 space-y-3">
          <Gate id="auth.code-intro" group="Sign up / Log in — Sign-in card" label="Code step intro text">
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            {codePurpose === "reset"
              ? tp(lang, "Enter the reset code sent to {0} and choose a new password.").replace("{0}", codeEmail)
              : tp(lang, "Enter the 6-digit code sent to {0}.").replace("{0}", codeEmail)}
          </p>
          </Gate>
          <div>
            <Gate id="auth.code-label" group="Sign up / Log in — Sign-in card" label="6-digit code label">
            <label htmlFor="email-code" className="text-sm font-normal">{tp(lang, "6-digit code")}</label>
            </Gate>
            <Gate id="auth.code-box" group="Sign up / Log in — Sign-in card" label="6-digit code box">
            <input
              id="email-code" {...errProps("email-code")}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
              onKeyDown={enterSubmits(submitCode)}
              placeholder="123456"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-center text-lg font-semibold tracking-[0.3em] outline-none focus:border-[var(--brand)]"
            />
            </Gate>
            <Gate id="auth.code-spam-line" group="Sign up / Log in — Sign-in card" label="Check inbox or spam line">
            <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
              {tp(lang, "Check your inbox or spam folder.")}
            </p>
            </Gate>
          </div>
          {codePurpose === "reset" && (
            <div>
              <Gate id="auth.new-password-label" group="Sign up / Log in — Sign-in card" label="New password label">
              <label htmlFor="email-newpass" className="text-sm font-normal">{tp(lang, "New password")} <Gate id="auth.new-password-length-note" group="Sign up / Log in — Sign-in card" label="New password length note in label"><span className="font-normal text-[var(--dim)]">{tp(lang, "(at least 8 characters)")}</span></Gate></label>
              </Gate>
              <Gate id="auth.new-password-box" group="Sign up / Log in — Sign-in card" label="New password box (eye button included)">
              <PasswordInput id="email-newpass" {...errProps("email-newpass")} value={newPass} onChange={(e) => setNewPass(e.target.value)} onKeyDown={enterSubmits(submitCode)} placeholder={tp(lang, "New password")} autoComplete="new-password" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
              </Gate>
              <Gate id="auth.new-password-length-line" group="Sign up / Log in — Sign-in card" label="New password length line">
              <p aria-live="polite" className={`mt-1 text-xs font-medium ${newPass.length >= 8 ? "text-[#f77419] dark:text-[#f77419]" : newPass.length > 0 ? "text-red-600 dark:text-red-400" : "text-[var(--dim)]"}`}>
                {newPass.length >= 8 ? tp(lang, "✓ Password is long enough") : newPass.length > 0 ? tp(lang, "✗ Password must be at least 8 characters") : tp(lang, "Password must be at least 8 characters.")}
              </p>
              </Gate>
            </div>
          )}
          <Gate id="auth.code-submit" group="Sign up / Log in — Sign-in card" label="Verify / Set new password button">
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
          </Gate>
          <p className="text-center text-sm">
            {codePurpose === "signup" ? (
              <Gate id="auth.resend-code" group="Sign up / Log in — Sign-in card" label="Send a new code link">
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
              </Gate>
            ) : (
              <Gate id="auth.resend-code" group="Sign up / Log in — Sign-in card" label="Send a new code link">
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
              </Gate>
            )}
            {" · "}
            <Gate id="auth.code-back" group="Sign up / Log in — Sign-in card" label="Back link (code step)">
            <button
              type="button"
              onClick={() => {
                clearEmailError();
                setEmailInfo(null);
                setEmailView("main");
              }}
              className="font-normal text-[#f77419] underline"
            >
              {tp(lang, "Back")}
            </button>
            </Gate>
          </p>
        </div>
      )}
      {showEmail && emailView === "forgot" && (
        <div className="mt-4 space-y-3">
          <Gate id="auth.forgot-intro" group="Sign up / Log in — Sign-in card" label="Forgot password intro text">
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            {tp(lang, "Enter the email of your account. If it uses email sign-in, a reset code will be sent.")}
          </p>
          </Gate>
          <div>
            <Gate id="auth.forgot-email-label" group="Sign up / Log in — Sign-in card" label="Email label (forgot step)">
            <label htmlFor="forgot-email" className="text-sm font-normal">{tp(lang, "Email")}</label>
            </Gate>
            <Gate id="auth.forgot-email-box" group="Sign up / Log in — Sign-in card" label="Email box (forgot step)">
            <input id="forgot-email" {...errProps("forgot-email")} type="email" value={forgotEmail} onChange={(e) => setForgotEmail(e.target.value)} onKeyDown={enterSubmits(submitForgot)} placeholder="you@example.com" autoComplete="email" className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--brand)]" />
            </Gate>
          </div>
          <Gate id="auth.forgot-submit" group="Sign up / Log in — Sign-in card" label="Send reset code button">
          <button
            type="button"
            onClick={submitForgot}
            disabled={forgotRequest.isPending}
            className="w-full rounded-xl bg-[var(--brand)] px-5 py-3 text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-50"
          >
            {forgotRequest.isPending ? tp(lang, "Please wait…") : tp(lang, "Send reset code")}
          </button>
          </Gate>
          <Gate id="auth.forgot-back" group="Sign up / Log in — Sign-in card" label="Back to log in link">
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
          </Gate>
        </div>
      )}
      {!showEmail && googleClientId === "" && (
        <Gate id="auth.google-setup-line" group="Sign up / Log in — Sign-in card" label="Google sign-in being set up line">
        <p className="mt-3 text-center text-sm leading-relaxed text-[var(--dim)]">
          {tp(lang, "Google sign-in is being set up — please check back shortly.")}
        </p>
        </Gate>
      )}
      {!showEmail && signupsEnabled === false && (
        <Gate id="auth.signups-paused-line" group="Sign up / Log in — Sign-in card" label="New signups paused line">
        <p className="mt-4 rounded-xl bg-amber-50 px-3 py-2 text-center text-sm font-medium text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
          {tp(lang, "New signups are paused right now. Existing users can still sign in.")}
        </p>
        </Gate>
      )}
      {!showEmail && signupCount24h != null && (
        <Gate id="auth.signup-count-line" group="Sign up / Log in — Sign-in card" label="Sign ups in the last 24 hours line">
        <p className="mt-4 text-center text-sm text-[var(--dim)]">
          {tp(lang, "{0} sign ups in the last 24 hours").replace("{0}", String(signupCount24h))}
        </p>
        </Gate>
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




// ------------------------------------------- footer dark/light pill
// The single Dark/Light control sits at the footer bottom-left.

export function FooterThemePill({ token, lang = "en", gated }: { token?: string | null; lang?: PreLoginLang; gated?: boolean }) {
  const [mode, setMode] = useState<"light" | "dark">(() => getThemeMode());
  const pill = (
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
  return gated ? <Gate id="footer.theme-pill" group="Footer" label="Dark / Light pill">{pill}</Gate> : pill;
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
  gateArea,
}: {
  light?: boolean;
  // Show/Hide: header aur footer ke logo/naam ke switch alag hain;
  // Admin/Dashboard/Promoter Panel mein Wordmark bina gate ke hai.
  gateArea?: "header" | "footer";
  // Header only: shrink a touch under 400px so logo + Sign in +
  // Start earning now fit 320–390px phones without cutting.
  compactOnSmall?: boolean;
}) {
  const logo = (
      <SafeImage
        src={squirrelLogoSmall}
        alt="TapOne logo"
        width={36}
        height={36}
        fetchPriority="high"
        loading="eager"
        decoding="async"
        className={`rounded-xl object-cover shadow-md ${
          compactOnSmall ? "h-7 w-7 shrink-0 min-[360px]:h-8 min-[360px]:w-8 min-[480px]:h-9 min-[480px]:w-9" : "h-9 w-9 shrink-0"
        }`}
      />
  );
  const name = (
      <span
        className={`whitespace-nowrap font-display font-bold tracking-tight ${
          compactOnSmall ? "shrink-0 text-base min-[360px]:text-lg min-[480px]:text-xl" : "shrink-0 text-xl"
        } ${light ? "text-white" : "text-[var(--text)]"}`}
      >
        Tap<span className="text-[var(--brand)]">One</span>
      </span>
  );
  return (
    // Brand lockup is always LTR (owner 2026-12-19): in RTL
    // languages (ar/fa/he/dv) the squirrel + TapOne flipped to the
    // right and read as the logo having vanished/moved. Logo stays
    // in the same place in every language; page text still mirrors.
    <span
      dir="ltr"
      data-no-translate="1"
      className={`flex shrink-0 items-center ${compactOnSmall ? "gap-1 min-[480px]:gap-2" : "gap-2"}`}
    >
      {gateArea === "header" ? <Gate id="header.logo" group="Sign up / Log in — Header" label="Logo">{logo}</Gate> : gateArea === "footer" ? <Gate id="footer.logo" group="Footer" label="Footer logo">{logo}</Gate> : logo}
      {gateArea === "header" ? <Gate id="header.name" group="Sign up / Log in — Header" label="TapOne name">{name}</Gate> : gateArea === "footer" ? <Gate id="footer.name" group="Footer" label="Footer TapOne name">{name}</Gate> : name}
    </span>
  );
}


// ------------------------------------------------------------ static text

type StaticPageContent = { title: string; body: string[]; sections?: { heading: string; body: string[] }[] };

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
  const [fieldErrors, setFieldErrors] = useState<{ country?: string; email?: string; body?: string }>({});
  const [sent, setSent] = useState(false);
  // Fix 29: country names in the chosen language (Intl), sorted by
  // that name; the name sent to the server stays the English one.
  const countryOptions = COUNTRIES.map((c) => ({
    ...c,
    label: countryNameFor(c.code, lang, c.name),
  })).sort((a, b) => a.label.localeCompare(b.label, localeForLang(lang)));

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
    <Gate id="support.master" group="Support form" label="Support page (whole page)">
    <section className="mx-auto w-full max-w-md py-10" aria-label={tp(lang, "Support")}>
      <Gate id="support.back" group="Support form" label="Back button">
      <button type="button" onClick={onBack} className="mb-5 text-sm font-semibold text-[var(--dim)]">
        {tp(lang, "← Back")}
      </button>
      </Gate>
      <div className="rounded-3xl bg-[var(--surface)] p-6 ring-1 ring-[var(--border)] sm:p-8">
        <Gate id="support.title" group="Support form" label="Support title">
        <h1 className="text-center font-display text-3xl font-extrabold">{tp(lang, "Support")}</h1>
        </Gate>
        <Gate id="support.subtitle" group="Support form" label="Support subtitle">
        <p className="mt-2 text-center text-sm leading-relaxed text-[var(--dim)]">
          {tp(lang, "Send us a message — no account needed. We reply to your email.")}
        </p>
        </Gate>
        {sent ? (
          <Gate id="support.sent-confirmation" group="Support form" label="Message sent confirmation">
          <p className="mt-6 rounded-2xl bg-[var(--surface-2)] px-4 py-5 text-center text-sm font-medium" role="status">
            {tp(lang, "Message sent. Thank you — we will reply to your email.")}
          </p>
          </Gate>
        ) : (
          <form
            className="mt-6 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              // Audit #40: galti usi field ke neechay + laal border
              // + focus seedha usi field par.
              const errs: { country?: string; email?: string; body?: string } = {};
              if (!countryCode) errs.country = tp(lang, "Please choose your country.");
              if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = tp(lang, "Enter your email address.");
              if (!body.trim()) errs.body = tp(lang, "Write your message first.");
              setFieldErrors(errs);
              const firstBad = errs.country ? "support-country" : errs.email ? "support-email" : errs.body ? "support-message" : null;
              if (firstBad) { document.getElementById(firstBad)?.focus(); return; }
              send.mutate();
            }}
          >
            <div ref={countryWrapRef} className="relative">
              <Gate id="support.country-label" group="Support form" label="Country label">
              <span className="text-sm font-semibold">{tp(lang, "Country")}</span>
              </Gate>
              <Gate id="support.country-dropdown" group="Support form" label="Country dropdown">
              <button
                type="button"
                id="support-country"
                aria-haspopup="listbox"
                aria-expanded={countryOpen}
                aria-invalid={Boolean(fieldErrors.country)}
                aria-describedby={fieldErrors.country ? "support-country-error" : undefined}
                onClick={() => setCountryOpen((o) => !o)}
                className={`${inputCls} flex items-center gap-2.5 text-start ${fieldErrors.country ? "!border-red-500" : ""}`}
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
                    <span className="min-w-0 flex-1 truncate">{countryOptions.find((c) => c.code === countryCode)?.label}</span>
                  </>
                ) : (
                  <span className="flex-1 text-[var(--dim)]">{tp(lang, "Choose your country")}</span>
                )}
                <span aria-hidden="true" className="text-[var(--dim)]">▾</span>
              </button>
              </Gate>
              {countryOpen && (
                <Gate id="support.country-list" group="Support form" label="Country list">
                <ul className="absolute z-20 mt-1.5 max-h-64 w-full overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] py-1 shadow-lg" role="listbox" aria-label={tp(lang, "Countries")}>
                  {countryOptions.map((c) => (
                    <li key={c.code}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={countryCode === c.code}
                        className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-start text-base hover:bg-[var(--surface-2)]"
                        onClick={() => {
                          setCountryCode(c.code);
                          setFieldErrors((f) => ({ ...f, country: undefined }));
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
                        <span className="min-w-0 truncate">{c.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                </Gate>
              )}
              {fieldErrors.country && <Gate id="support.field-errors" group="Support form" label="Field error lines"><p id="support-country-error" role="alert" className="mt-1 text-sm font-medium text-red-600 dark:text-red-400">{fieldErrors.country}</p></Gate>}
            </div>
            <div>
              <Gate id="support.email-label" group="Support form" label="Your email label">
              <label htmlFor="support-email" className="text-sm font-semibold">{tp(lang, "Your email")}</label>
              </Gate>
              <Gate id="support.email-box" group="Support form" label="Your email box">
              <input id="support-email" type="email" value={email} aria-invalid={Boolean(fieldErrors.email)} aria-describedby={fieldErrors.email ? "support-email-error" : undefined} onChange={(e) => { setEmail(e.target.value); setFieldErrors((f) => ({ ...f, email: undefined })); }} maxLength={254} placeholder={tp(lang, "Email address")} className={`${inputCls} ${fieldErrors.email ? "!border-red-500" : ""}`} />
              </Gate>
              {fieldErrors.email && <Gate id="support.field-errors" group="Support form" label="Field error lines"><p id="support-email-error" role="alert" className="mt-1 text-sm font-medium text-red-600 dark:text-red-400">{fieldErrors.email}</p></Gate>}
            </div>
            <div>
              <Gate id="support.message-label" group="Support form" label="Message label">
              <label htmlFor="support-message" className="text-sm font-semibold">{tp(lang, "Message")}</label>
              </Gate>
              <Gate id="support.message-box" group="Support form" label="Message box">
              <textarea id="support-message" value={body} aria-invalid={Boolean(fieldErrors.body)} aria-describedby={fieldErrors.body ? "support-message-error" : undefined} onChange={(e) => { setBody(e.target.value); setFieldErrors((f) => ({ ...f, body: undefined })); }} maxLength={2000} rows={5} placeholder={tp(lang, "Write your message…")} className={`${inputCls} ${fieldErrors.body ? "!border-red-500" : ""}`} />
              </Gate>
              {fieldErrors.body && <Gate id="support.field-errors" group="Support form" label="Field error lines"><p id="support-message-error" role="alert" className="mt-1 text-sm font-medium text-red-600 dark:text-red-400">{fieldErrors.body}</p></Gate>}
            </div>
            {error && <Gate id="support.general-error" group="Support form" label="General error line"><p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">{tp(lang, error)}</p></Gate>}
            <Gate id="support.send-button" group="Support form" label="Send message button">
            <button type="submit" disabled={send.isPending} className="w-full rounded-full bg-[var(--brand)] py-3.5 font-display text-base font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60">
              {send.isPending ? tp(lang, "Sending…") : tp(lang, "Send message")}
            </button>
            </Gate>
          </form>
        )}
      </div>
    </section>
    </Gate>
  );
}

// Instant frame (owner order 2026-12-19): chunk load hotay waqt
// koi loading/skeleton/pulse cheez nahi dikhti — sirf asal header
// frame, phir page usi jagah aa jata hai. Homepage/dashboard ka
// pehla paint index.html prerender se foran hota hai.
function PageSkeleton() {
  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <div className="flex h-[68px] items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-4">
        <div className="font-display text-lg font-extrabold text-[var(--text)]">Tap<span className="text-[var(--brand)]">One</span></div>
      </div>
    </div>
  );
}

export function App() {
  // Owner report 2026-12-20: website kholne par seedha login page
  // aa raha tha, shuru wala homepage nahi. Wajah: purana #/app link
  // (ya app shortcut) signed-out haalat mein akela login card
  // kholta tha, aur #signup wala purana link khultay hi card par
  // scroll kar deta tha. Ab: signed-out #/app = homepage shuru se;
  // pehli load par #signup bhi shuru se dikhega — Sign in tap
  // karne par card par scroll waisa hi rahega.
  const initialHashRef = useRef(window.location.hash);
  const [hash, setHash] = useState(() =>
    window.location.hash.startsWith("#/app") && getSessionToken() === null
      ? ""
      : window.location.hash,
  );
  const [token, setToken] = useState<string | null>(() => getSessionToken());
  // Owner order 2026-12-09: a signed-in user reopening the site goes
  // straight to the Dashboard — no homepage, no "Open dashboard" tap.
  // While a stored token is being verified on boot, hold the homepage
  // so it never flashes; once the server confirms the session, a root
  // load redirects to #/app. No stored token → no hold at all.
  const [sessionChecked, setSessionChecked] = useState(
    () => getSessionToken() === null,
  );
  const queryClient = useQueryClient();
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
  // RTL languages (ar/fa/he/dv) mirror the pre-login page too;
  // Roman Urdu (Latin) and every other language stay LTR.
  const preDir = lang === "ar" || lang === "fa" || lang === "he" || lang === "dv" ? "rtl" : "ltr";
  useEffect(() => {
    document.documentElement.dir = preDir;
    document.documentElement.lang = lang;
    setDisplayLocale(lang);
    return () => { document.documentElement.dir = "ltr"; document.documentElement.lang = "en"; setDisplayLocale("en"); };
  }, [lang, preDir]);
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
  // Audit #26: globe menu Escape par bhi band hota hai (bahar tap
  // par band honay wala overlay neechay menu ke saath hai).
  useEffect(() => {
    if (!langMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLangMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [langMenuOpen]);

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
  // #37 static text lazy: footer page khulay ya idle par FAQ ke liye load.
  const [staticPages, setStaticPages] = useState<Record<StaticPage, StaticPageContent> | null>(null);
  useEffect(() => {
    if (staticPages) return;
    let alive = true;
    const load = () => { void import("./staticPages").then((m) => { if (alive) setStaticPages(m.STATIC_PAGES); }).catch(() => {}); };
    if (shownStaticPage) { load(); return () => { alive = false; }; }
    const timer = setTimeout(load, 1500);
    return () => { alive = false; clearTimeout(timer); };
  }, [shownStaticPage, staticPages]);
  const supportOpen = hash === "#/support";
  const pageGates = shownStaticPage ? PAGE_GATES[shownStaticPage] : undefined;
  const footerPageOpen = shownStaticPage !== null || supportOpen;
  // Fix 6 (2026-12-19): Back from a footer page lands on the
  // sign-up card, not back at the footer where the link was tapped.
  // True only when the footer page was opened FROM the sign-in page in
  // this session, so Back can return there through history.
  const openedFooterFromHome = useRef(false);
  const scrollPageToTop = () => {
    window.scrollTo(0, 0);
    const scroller = document.querySelector<HTMLElement>("[data-generated-space-root]");
    if (scroller) scroller.scrollTop = 0;
  };
  const openFooterPage = (nextHash: string) => {
    // Owner order 2026-12-19: EVERY footer link (About + Info columns)
    // opens at the TOP — including tapping the same page's link again
    // while already on it, where the hash does not change and no
    // effect would run.
    if (hash === nextHash) { scrollPageToTop(); return; }
    if (!footerPageOpen) {
      openedFooterFromHome.current = true;
      navigate(nextHash);
      return;
    }
    // Owner order 2026-12-19: footer page → footer page REPLACES the
    // current history entry instead of pushing a new one. Pushing made
    // Back land on the previous footer page; replacing keeps exactly
    // one footer entry above the sign-in page, so Back (button or
    // browser) goes straight back to Sign up / Login.
    try { window.history.replaceState(null, "", nextHash); } catch { /* ignore */ }
    setHash(nextHash);
  };
  const openLegal = (page: "terms" | "privacy") => openFooterPage(`#/${page}`);
  const goBackFromFooterPage = () => {
    if (openedFooterFromHome.current) {
      window.history.back();
    } else {
      // Landed directly on a footer page: Back still shows the
      // Sign up / Login page at its top, replacing this entry.
      try { window.history.replaceState(null, "", window.location.pathname + window.location.search + "#signup"); } catch { /* ignore */ }
      setHash("#signup");
    }
  };
  // Footer page open → start at its top. Closed again (Back button or
  // browser back) → restore the sign-in page scroll position.
  // Owner order 2026-12-19: this must fire on EVERY footer-page change,
  // not only the first open — keying on the boolean alone left the
  // scroll at the bottom when moving footer page → footer page
  // (About/Info link tapped from another footer page's footer), so the
  // new page opened from below with its heading off-screen.
  const wasFooterPageOpen = useRef(footerPageOpen);
  useEffect(() => {
    const was = wasFooterPageOpen.current;
    wasFooterPageOpen.current = footerPageOpen;
    if (footerPageOpen) {
      scrollPageToTop();
    } else if (was) {
      // Land on the sign-up card (owner order 2026-12-19).
      requestAnimationFrame(() => {
        document.getElementById("signup")?.scrollIntoView({ behavior: "auto", block: "start" });
      });
    }
  }, [footerPageOpen, hash]); useEffect(() => {
    // Click Ads reliability (2026-12-12): preload/arm the pop-under
    // script at app mount — even on the sign-in page — so it has
    // the whole login + navigation time to load before the first
    // Click Ad tap. The guard blocks every event from reaching the
    // script until the Click Ads section registers its allow
    // handler, so nothing can fire it outside that button.
    void import("./clickAds").then((m) => m.ensureClickAdsArmed()).catch(() => {});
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
    // after 5s fall back to the homepage. Owner fix 2026-12-19: a
    // verification landing AFTER that fallback still redirects to
    // the Dashboard (root/#signup only) — a logged-in reload must
    // never sit on the Sign up/Log in page.
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      setSessionChecked(true);
    };
    const fallback = window.setTimeout(finish, 5000);
    api
      .getMe({ token: verifiedToken })
      .then((meData) => {
        // Speed (owner 2026-12-19): boot par verify wala getMe hi
        // Dashboard ke ["me"] cache mein rakh do — Dashboard khultay
        // hi doosri getMe request ka intezaar nahi hota.
        queryClient.setQueryData(["me", verifiedToken], meData);
        // Fix 37: storage mein sirf marker rakho. Fix 2026-12-19:
        // marker mit gaya tha aur presence hint se verify hua ho
        // to marker + hint dono wapas likh do.
        setSessionToken(verifiedToken);
        if (!alive) return;
        finish();
        // Auto-redirect (owner order 2026-12-09, fix 2026-12-19):
        // a verified session goes straight to the Dashboard from
        // root AND #signup, even when the server answered after
        // the 5s boot fallback. Admin/footer/other hashes the
        // user opened on purpose are left exactly as opened.
        const h = window.location.hash;
        if (h === "" || h === "#/" || h === "#signup") navigate("#/app");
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
    staleTime: 60_000,
  });
  // Show/Hide switches (Admin → Site Controls): homepage, dashboard
  // aur Admin teeno isi store se parhte hain.
  useEffect(() => {
    setVisibilityControls(home.data?.siteControls);
  }, [home.data?.siteControls]);

  // Admin save turant live (owner order 2026-12-18 #8): poll the
  // tiny site-version counter every 20s (visible tab only); when an
  // Admin save bumps it, refetch what visitors see — homepage,
  // carousel games, announcements, account/settings views — so an
  // already-open tab updates within seconds, no reload needed.
  const siteVersion = useQuery({
    queryKey: ["site-version"],
    queryFn: () => api.getSiteVersion({}),
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
    staleTime: 0,
  });
  const seenVersionRef = useRef<number | null>(null);
  useEffect(() => {
    const v = siteVersion.data?.version;
    if (v === undefined) return;
    if (seenVersionRef.current === null) {
      seenVersionRef.current = v;
      return;
    }
    if (v !== seenVersionRef.current) {
      seenVersionRef.current = v;
      for (const key of ["public-home", "many-ways", "announcements", "me", "dashboard", "withdraw-info", "live-cashout", "top-earners"]) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    }
  }, [siteVersion.data?.version, queryClient]);

  // Sign-in page games carousel (owner order 2026-12-02): the owner's
  // Admin picks when he has picked 12, else any 12 live Playtime games
  // for the visitor's own country — the server reads that country
  // from the connection itself (fix #3), the client sends nothing.
  const manyWays = useQuery({
    queryKey: ["many-ways"],
    queryFn: () => api.getManyWaysGames({}),
    // SPEED (owner order 2026-12-09): the carousel is the same 12 games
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
  // Signed-out #/app kabhi akela login page nahi kholega (owner
  // 2026-12-20) — homepage shuru se, address bhi saaf.
  useEffect(() => {
    if (!hash.startsWith("#/app") || token || !sessionChecked) return;
    try { window.history.replaceState(null, "", window.location.pathname + window.location.search); } catch { /* ignore */ }
    setHash("");
    window.scrollTo(0, 0);
  }, [hash, token, sessionChecked]);
  useEffect(() => {
    if (hash !== "#signup" || footerPageOpen) return;
    // Pehli load wala purana #signup: shuru se homepage, card par
    // khud scroll nahi (owner 2026-12-20). Baad wala tap scroll karega.
    if (initialHashRef.current === "#signup") { initialHashRef.current = ""; return; }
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
    // Speed (owner 2026-12-19): route word check ke saath saath Admin
    // chunk peechay load shuru — check khatam hotay hi Admin foran
    // khulta hai, chunk ka alag intezaar nahi.
    void loadAdmin().catch(() => undefined);
    return <PageSkeleton />;
  }
  if (routeCheck.data?.kind === "admin") {
    return (
      <Suspense fallback={<PageSkeleton />}>
        <Admin />
      </Suspense>
    );
  }
  if (routeCheck.data?.kind === "panel") {
    return (
      <Suspense fallback={<PageSkeleton />}>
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
            <Gate id="auth.app-back" group="Sign up / Log in — Sign-in card" label="Back button (app sign-in page)">
            <button
              type="button"
              onClick={() => navigate("")}
              className="mb-6 text-sm font-normal text-[var(--dim)]"
            >
              <span aria-hidden="true" className="rtl-flip inline-block">←</span> {tp(lang, "Back")}
            </button>
            </Gate>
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
      <Suspense fallback={<PageSkeleton />}>
      <Dashboard
        token={token}
        onSignOut={() => {
          void api.signOut({ token }).catch(() => undefined);
          try { window.localStorage.removeItem("tapone3.prerender"); } catch { /* ignore */ }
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
    return <PageSkeleton />;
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
    <div dir={preDir} className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <Gate id="nav.skip-link" group="Sign up / Log in — Header" label="Skip to main content link">
      <SkipLink label={tp(lang, "Skip to main content")} />
      </Gate>
      {/* Notch scrim matches the sticky header surface (white in
          light, dark surface in dark) — was hardcoded white, a
          bright strip in dark mode (fresh audit #16). */}
      <SafeAreaTopScrim backgroundColor="var(--surface)" />

      {/* header — white; STICKY (owner order 2026-12-02): the logo
          + Sign in / Start earning now stay pinned at the top no
          matter how far the user scrolls down the login page. */}
      {/* Header pinned LTR (owner 2026-12-19): language change must
          never move the logo/globe/buttons — same top bar in every
          language, only the words change. */}
      <Gate id="header.bar" group="Sign up / Log in — Header" label="Header bar (whole top bar)">
      <header dir="ltr" className="sticky top-0 z-40 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex h-[68px] w-full max-w-6xl flex-nowrap items-center justify-between gap-1 px-2 min-[480px]:gap-3 min-[480px]:px-4">
          <Wordmark compactOnSmall gateArea="header" />
          {memberChrome ? (
            <Gate id="header.open-dashboard" group="Sign up / Log in — Header" label="Open dashboard button">
            <button
              type="button"
              onClick={() => goApp()}
              className="flex shrink-0 items-center whitespace-nowrap rounded-full bg-[var(--brand)] px-3 py-2 font-display text-xs font-semibold text-white transition hover:bg-[var(--brand-deep)] min-[400px]:px-4 min-[400px]:text-sm"
            >
              {tp(lang, "Open dashboard")}
            </button>
            </Gate>
          ) : (
            <div className="relative ms-auto flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-1 min-[480px]:gap-2">
              <Gate id="header.globe" group="Sign up / Log in — Header" label="Language globe button">
              <button
                type="button"
                aria-label={tp(lang, "Language")}
                aria-haspopup="menu"
                aria-expanded={langMenuOpen}
                onClick={() => setLangMenuOpen((v) => !v)}
                className="touch-hit relative flex aspect-square h-7 w-7 min-h-0 min-w-0 flex-none items-center justify-center rounded-full bg-[var(--surface)] p-0 leading-none text-[var(--brand)] min-[480px]:h-9 min-[480px]:w-9 ring-1 ring-[var(--brand)] transition hover:bg-orange-50"
              >
                {Icons.globe("block h-4 w-4 flex-none")}
              </button>
              </Gate>
              {langMenuOpen && (
                <>
                <span aria-hidden="true" className="fixed inset-0 z-40 cursor-default" onClick={() => setLangMenuOpen(false)} />
                <Gate id="header.language-menu" group="Sign up / Log in — Header" label="Language menu">
                <div role="menu" style={{ insetInlineEnd: 0 }} className="absolute top-full z-50 mt-2 w-48 max-w-[calc(100vw-1rem)] overflow-hidden rounded-2xl bg-[var(--surface)] shadow-xl ring-1 ring-[var(--border)]">
                  {langOptions.map((o) => (
                    <button
                      key={o.code}
                      type="button"
                      role="menuitemradio"
                      aria-checked={lang === o.code}
                      onClick={() => pickLang(o.code)}
                      className={`flex w-full items-center gap-2 px-4 py-3 text-start text-sm font-semibold ${lang === o.code ? "bg-orange-50 text-[var(--brand-deep)]" : "text-[var(--text)]"}`}
                    >
                      <FlagImg flagEmoji={o.flag} />
                      {languageNameFor(o.code, lang, PRE_LOGIN_LANG_NAMES[o.code])}
                      {lang === o.code && <span className="ms-auto" aria-hidden="true">✓</span>}
                    </button>
                  ))}
                </div>
                </Gate>
                </>
              )}
              <Gate id="header.sign-in" group="Sign up / Log in — Header" label="Sign in button">
              <a
                href="#signup"
                className="flex h-11 min-w-0 flex-1 items-center justify-center overflow-hidden rounded-full bg-[var(--surface)] px-1.5 text-center font-display text-[11px] leading-tight min-[360px]:px-2 min-[360px]:text-[13px] min-[480px]:w-28 min-[480px]:flex-none min-[480px]:px-2 min-[480px]:text-sm font-semibold text-[var(--text)] ring-1 ring-[var(--border)] transition hover:ring-[var(--brand)]"
              >
                <span className="min-w-0 break-words">{tp(lang, "Sign in")}</span>
              </a>
              </Gate>
              <Gate id="header.start-earning" group="Sign up / Log in — Header" label="Start earning now button">
              <a
                href="#signup"
                className="flex h-11 min-w-0 flex-[1.5] items-center justify-center overflow-hidden rounded-full bg-[var(--brand)] px-1.5 text-center font-display text-[11px] leading-tight min-[360px]:px-2 min-[360px]:text-[13px] min-[480px]:w-44 min-[480px]:flex-none min-[480px]:px-2 min-[480px]:text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)]"
              >
                <span className="min-w-0 break-words">{tp(lang, "Start earning")}{lang === "en" ? " now" : ""}</span>
              </a>
              </Gate>
            </div>
          )}
        </div>
      </header>
      </Gate>

      {/* hero — centred Earn Smarter, mascot, sign-up / login right here.
          Hidden while a footer page is open: that page stands alone. */}
      {!footerPageOpen && (
      <section className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-6 px-4 pb-10 pt-6 sm:pb-12 md:max-w-3xl lg:max-w-6xl lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-center lg:gap-x-14 lg:gap-y-12 lg:pb-16 lg:pt-14" aria-label="Earn Smarter">
        <Gate id="hero.block" group="Sign up / Log in — Hero" label="Hero block (left side)">
        <div className="text-center lg:text-start">
          <Gate id="hero.stars" group="Sign up / Log in — Hero" label="Stars line">
          <p aria-hidden="true" className="text-lg tracking-[0.5em] text-[var(--gold)]">✦ ✦ ✦</p>
          </Gate>
          <Gate id="hero.heading" group="Sign up / Log in — Hero" label="Earn Smarter heading">
          <h1 className="mt-2 font-display text-[40px] font-bold leading-[1.05] text-[var(--ink)] sm:text-6xl lg:text-7xl">
            {tp(lang, "Earn Smarter")}
          </h1>
          </Gate>
          <Gate id="hero.subtitle" group="Sign up / Log in — Hero" label="Hero subtitle">
          <p className="mx-auto mt-4 max-w-md text-base leading-relaxed text-[var(--dim)] lg:mx-0 lg:max-w-lg lg:text-lg">
            {tp(lang, "Earn more with high-paying games, apps, and surveys — built for real users")}
          </p>
          </Gate>
          {/* 3-games showcase (owner order 2026-12-13): the hero
              "Start earning now" button + "Min. withdrawal" pill
              stood here — replaced by the first 3 Admin-chosen
              sign-in games, centre card bigger. */}
          <Gate id="hero.showcase" group="Sign up / Log in — Hero" label="3-games showcase">
          {manyWays.isPending ? (
            <HeroGamesSkeleton />
          ) : manyWays.data && manyWays.data.topGames.length > 0 ? (
            <HeroGamesShowcase games={manyWays.data.topGames} money={preMoney} lang={lang} />
          ) : null}
          </Gate>
        </div>
        </Gate>
        <div id="signup" className="mx-auto w-full max-w-md scroll-mt-24 lg:mx-0 lg:justify-self-end">
          <Gate id="auth.section-label" group="Sign up / Log in — Sign-in card" label="Sign up / Log in label above card">
          <p className="mb-2 text-center font-display text-sm font-semibold uppercase tracking-wide text-[var(--dim)]">
            {tp(lang, "Sign up / Log in")}
          </p>
          </Gate>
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
            <ManyWaysToEarn games={manyWays.data.games} money={preMoney} lang={lang} />
          )}
        </div>
      </section>
      )}

      <main id="main-content" tabIndex={-1} className={`mx-auto w-full max-w-6xl px-3 outline-none sm:px-4 ${footerPageOpen ? "min-h-[60vh]" : ""}`}>
        {supportOpen ? (
          <SupportForm token={token} onBack={goBackFromFooterPage} lang={lang} />
        ) : shownStaticPage ? (
          (pageGates?.master ?? identityWrap)(
          <section className="py-10">
            <Gate id="page.back" group="Pages — Common" label="Back button (footer pages)">
            <button
              type="button"
              onClick={goBackFromFooterPage}
              className="mb-5 text-sm font-semibold text-[var(--dim)]"
            >
              {tp(lang, "← Back")}
            </button>
            </Gate>
            <Gate id="page.title" group="Pages — Common" label="Page title (footer pages)">
            <h1 className="font-display text-3xl font-extrabold">{tp(lang, (staticPages?.[shownStaticPage].title ?? ""))}</h1>
            </Gate>
            <div className="mt-5 max-w-2xl space-y-4">
              {(staticPages?.[shownStaticPage].body ?? []).map((para, i) => (
                <Fragment key={para.slice(0, 24)}>
                {(pageGates?.body[i] ?? identityWrap)(
                <p className="leading-relaxed text-[var(--dim)]">
                  {tp(lang, para).replace("|", " ").replace("{0}", fmtPreMoney(500, preMoney, lang))}
                </p>
                )}
                </Fragment>
              ))}{staticPages?.[shownStaticPage].sections?.map((section, i) => (<Fragment key={section.heading}>{(pageGates?.sections[i] ?? identityWrap)(<div className="mt-8 max-w-2xl"><h2 className="font-display text-xl font-bold">{tp(lang, section.heading)}</h2><div className="mt-3 space-y-4">{section.body.map((para) => (<p key={para.slice(0, 24)} className="leading-relaxed text-[var(--dim)]">{tp(lang, para).replace("|", " ").replace("{0}", fmtPreMoney(500, preMoney, lang))}</p>))}</div></div>)}</Fragment>))}
            </div>
          </section>
          )
        ) : (
          <>
            {/* Offers, Surveys and Playtime/Games live ONLY
                inside the signed-in dashboard — never on this pre-login
                page (owner order). The public page is: hero + sign-in,
                how it works, FAQ, recent payouts. */}

            {/* how it works */}
            <Gate id="how.section" group="Sign up / Log in — How it works" label="How it works section (whole section)">
            <section className="pb-10" aria-label={tp(lang, "How it works")}>
              <Gate id="how.heading" group="Sign up / Log in — How it works" label="How TapOne works heading">
              <h2 className="font-display text-2xl font-bold sm:text-3xl">{tp(lang, "How TapOne works")}</h2>
              </Gate>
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
                ].map((step, i) => {
                  const g = HOW_STEP_GATES[i]!;
                  return (
                  <Fragment key={step.n}>
                  {g.card(
                  <div className="rounded-3xl bg-[var(--surface)] p-6 ring-1 ring-[var(--border)]">
                    {g.number(<span className="font-display text-4xl font-bold text-[var(--brand)]">{step.n}</span>)}
                    {g.title(<h3 className="mt-3 font-display text-lg font-semibold">{tp(lang, step.title)}</h3>)}
                    {g.text(<p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{tp(lang, step.text)}</p>)}
                  </div>
                  )}
                  </Fragment>
                  );
                })}
              </div>
            </section>
            </Gate>

            {/* FAQ (owner 2026-12-19: the "Start earning now" button
                under the FAQ was unapproved — removed, do not re-add) */}
            <Gate id="faq.section" group="Sign up / Log in — FAQ" label="FAQ section (whole section)">
            <section className="pb-12" aria-label={tp(lang, "FAQ")}>
              <Gate id="faq.heading" group="Sign up / Log in — FAQ" label="Frequently asked questions heading">
              <h2 className="font-display text-2xl font-bold sm:text-3xl">{tp(lang, "Frequently asked questions")}</h2>
              </Gate>
              <div className="mt-5 space-y-3">
                {/* One FAQ only (audit fix 2026-12-07, U2): this
                    section renders the SAME questions and answers as
                    the static FAQ page, straight from
                    staticPages.faq, so the two can never drift apart
                    again. Each canonical paragraph is "Question?
                    Answer…" — split at the first "? ". */}
                {(staticPages?.faq.body ?? []).map((para, i) => {
                  const translated = tp(lang, para);
                  const cut = translated.indexOf("|");
                  const q = cut >= 0 ? translated.slice(0, cut) : translated;
                  const a = cut >= 0 ? translated.slice(cut + 1) : "";
                  return (
                    <Fragment key={q}>
                    {(FAQ_QA_GATES[i] ?? identityWrap)(
                    <details className="rounded-2xl bg-[var(--surface)] px-5 py-4 ring-1 ring-[var(--border)]">
                      <summary className="cursor-pointer font-display text-base font-semibold">{q}</summary>
                      <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">{a}</p>
                    </details>
                    )}
                    </Fragment>
                  );
                })}
              </div>
            </section>
            </Gate>

            {/* live cashout — pre-login, screenshot design: avatar with
                country-flag badge + masked name + amount only. No time,
                no method. No "All" label: it looked like a link but
                there is nowhere to go from the sign-in page. */}
            {home.data && home.data.recentPayouts.length > 0 && (
              <Gate id="live.section" group="Sign up / Log in — Live Cashout" label="Live Cashout section (whole section)">
              <section className="pb-12" aria-label={tp(lang, "Live cashout")}>
                <h2 className="flex items-center gap-2.5 font-display text-2xl font-bold">
                  <Gate id="live.dot" group="Sign up / Log in — Live Cashout" label="Orange dot">
                  <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-full bg-[var(--brand)]" />
                  </Gate>
                  <Gate id="live.heading" group="Sign up / Log in — Live Cashout" label="Live Cashout heading">
                  {tp(lang, "Live cashout")}
                  </Gate>
                </h2>
                <ul className="mt-4 space-y-3">
                  {home.data.recentPayouts.map((p, i) => (
                    <li key={i} className="flex items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3 ring-1 ring-[var(--border)]">
                      <Gate id="live.avatar" group="Sign up / Log in — Live Cashout" label="Avatar">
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
                        <Gate id="live.flag" group="Sign up / Log in — Live Cashout" label="Flag badge">
                        <FlagBadge flagEmoji={p.flagEmoji} size="lg" />
                        </Gate>
                      </span>
                      </Gate>
                      <Gate id="live.name" group="Sign up / Log in — Live Cashout" label="Masked name">
                      <span className="min-w-0 flex-1 truncate text-base font-normal">{p.name}</span>
                      </Gate>
                      <Gate id="live.amount" group="Sign up / Log in — Live Cashout" label="Amount">
                      <span className="min-w-0 shrink truncate border-s border-[var(--border)] ps-4 font-display text-base font-semibold sm:text-lg">
                        {fmtPreMoney(p.amountCents, preMoney, lang)}
                      </span>
                      </Gate>
                    </li>
                  ))}
                </ul>
              </section>
              </Gate>
            )}
          </>
        )}
      </main>

      {/* footer — dark #3E342D. Mobile (owner order 2026-12-13):
          compact TWO columns — About left, Info right — instead of
          one long column filling the whole page. Laptop: brand,
          About, Info columns. */}
      <Gate id="footer.master" group="Footer" label="Footer (whole footer)">
      <footer className="bg-[var(--ink-soft)] text-white">
        <div className="mx-auto grid max-w-6xl grid-cols-2 gap-x-6 gap-y-5 px-4 py-6 sm:gap-8 sm:py-10 lg:grid-cols-[1.3fr_1fr_1fr]">
          <div className="col-span-2 lg:col-span-1">
            <Wordmark light gateArea="footer" />
            <Gate id="footer.tagline" group="Footer" label="Footer tagline text">
            <p className="mt-3 max-w-sm text-sm leading-relaxed text-white/65">
              {tp(lang, "Play games, complete offers and surveys, and withdraw real money. No deposits, no gambling — you only ever cash out what you earned.")}
            </p>
            </Gate>
          </div>
          <nav aria-label={tp(lang, "About")}>
            <Gate id="footer.about-heading" group="Footer" label="About heading">
            <p className="font-display text-sm font-semibold uppercase tracking-wide text-white/50">{tp(lang, "About")}</p>
            </Gate>
            <ul className="mt-2.5 space-y-2 text-sm font-normal text-white/85">
              <li><Gate id="footer.faq" group="Footer" label="FAQ link"><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-start hover:text-white" onClick={() => openFooterPage("#/faq")}>{tp(lang, "FAQ")}</button></Gate></li>
              <li><Gate id="footer.privacy-policy" group="Footer" label="Privacy Policy link"><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-start hover:text-white" onClick={() => openLegal("privacy")}>{tp(lang, "Privacy Policy")}</button></Gate></li>
              <li><Gate id="footer.cookie-policy" group="Footer" label="Cookie Policy link"><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-start hover:text-white" onClick={() => openFooterPage("#/cookies")}>{tp(lang, "Cookie Policy")}</button></Gate></li>
              <li><Gate id="footer.terms" group="Footer" label="Terms of Service link"><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-start hover:text-white" onClick={() => openLegal("terms")}>{tp(lang, "Terms of Service")}</button></Gate></li>
            </ul>
          </nav>
          <nav aria-label={tp(lang, "Info")}>
            <Gate id="footer.info-heading" group="Footer" label="Info heading">
            <p className="font-display text-sm font-semibold uppercase tracking-wide text-white/50">{tp(lang, "Info")}</p>
            </Gate>
            <ul className="mt-2.5 space-y-2 text-sm font-normal text-white/85">
              <li><Gate id="footer.forum" group="Footer" label="Forum link"><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-start hover:text-white" onClick={() => openFooterPage("#/forum")}>{tp(lang, "Forum")}</button></Gate></li>
              <li><Gate id="footer.testimonials" group="Footer" label="Testimonials link"><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-start hover:text-white" onClick={() => openFooterPage("#/testimonials")}>{tp(lang, "Testimonials")}</button></Gate></li>
              <li><Gate id="footer.support" group="Footer" label="Support link"><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-start hover:text-white" onClick={() => openFooterPage("#/support")}>{tp(lang, "Support")}</button></Gate></li>
              <li><Gate id="footer.careers" group="Footer" label="Careers link"><button type="button" className="touch-row relative block w-full min-h-0 py-1 text-start hover:text-white" onClick={() => openFooterPage("#/careers")}>{tp(lang, "Careers")}</button></Gate></li>
            </ul>
          </nav>
        </div>
        {/* Follow Us row — always rendered (like the TapOne blog),
            with or without social links set. */}
        <Gate id="footer.follow-us" group="Footer" label="Follow us row">
        <div className="border-t border-white/10 px-4 py-3.5 sm:py-5">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2" aria-label={tp(lang, "Follow us")}>
            <Gate id="footer.follow-us-label" group="Footer" label="Follow us label">
            <span className="font-display text-sm font-semibold text-white">{tp(lang, "Follow us")}</span>
            </Gate>
            {(home.data?.socialLinks ?? []).map((s) => (
              <Fragment key={s.platform}>
              <Gate id="footer.social-pill" group="Footer" label="Social link pill">
              <a
                href={s.url}
                target="_blank"
                rel="noreferrer"
                className="touch-hit relative inline-flex h-9 min-h-9 items-center justify-center rounded-full bg-white/10 px-4 text-sm font-semibold leading-none text-white ring-1 ring-white/15 transition hover:bg-[var(--brand)]"
              >
                {s.label}
              </a>
              </Gate>
              </Fragment>
            ))}
          </div>
        </div>
        </Gate>
        <div className={`border-t border-white/10 px-4 py-4 lg:pb-4 ${memberChrome ? "pb-24" : ""}`}>
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3">
            <FooterThemePill token={token} lang={lang} gated />
            <Gate id="footer.copyright" group="Footer" label="Copyright line">
            <p className="text-xs text-white/45">
              {tp(lang, "© 2026 TapOne. All rights reserved. · Launched 19 November 2026.")}
            </p>
            </Gate>
          </div>
        </div>
      </footer>
      </Gate>

      {/* mobile bottom navigation — signed-in members only. Before
          login there is NO bottom bar: Sign in lives in the header,
          next to "Start earning now" (owner order). */}
      {memberChrome && (
        <Gate id="nav.mobile-bottom-bar" group="Sign up / Log in — Mobile bottom bar" label="Mobile bottom bar (whole bar)">
        <nav
          className="fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border)] bg-[var(--surface)] pb-safe text-[var(--text)] lg:hidden"
          aria-label={tp(lang, "Mobile")}
        >
          <div className="grid grid-cols-2">
            <Gate id="nav.mobile-home" group="Sign up / Log in — Mobile bottom bar" label="Home button">
            <button type="button" onClick={() => window.scrollTo({ top: 0, behavior: scrollBehavior() })} className="flex flex-col items-center gap-1 py-2.5 text-xs font-normal text-[#f77419]">
              {Icons.home("h-6 w-6")} {tp(lang, "Home")}
            </button>
            </Gate>
            <Gate id="nav.mobile-account" group="Sign up / Log in — Mobile bottom bar" label="Account button">
            <button type="button" onClick={() => goApp()} className="flex flex-col items-center gap-1 py-2.5 text-xs font-normal text-[var(--dim)]">
              {Icons.user("h-6 w-6")} {tp(lang, "Account")}
            </button>
            </Gate>
          </div>
        </nav>
        </Gate>
      )}
    </div>
  );
}
