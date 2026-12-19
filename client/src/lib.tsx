import { useCallback, useEffect, useRef, useState, type ImgHTMLAttributes, type InputHTMLAttributes, type ReactNode, type RefObject } from "react";
import easypaisaLogo from "./assets/logo-easypaisa.webp";
import jazzcashLogo from "./assets/logo-jazzcash.webp";
import paypalLogo from "./assets/logo-paypal.webp";
import binanceLogo from "./assets/logo-binance.webp";
import wiseLogo from "./assets/logo-wise.webp";
import payoneerLogo from "./assets/logo-payoneer.webp";
import upiLogo from "./assets/logo-upi.webp";
import bankLogo from "./assets/logo-bank.webp";

// Reduced motion (retest #7): one check every JS-driven movement
// uses, so smooth scrolling stops too — CSS alone cannot override
// an explicit behavior:"smooth". The carousel already checks this
// itself; theme.css stops CSS animations/transitions.
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}

// ------------------------------------------------------------------ money

// Display currency (owner order 2026-12-02): amounts are always
// STORED in USD cents — only how they are SHOWN changes. The
// signed-in Dashboard sets the display currency from the user's
// saved choice (getMe: user.currency + currencyRate) and resets it
// to USD when it unmounts, so the pre-login homepage, the Live
// Cashout feed there, and the Admin panel always stay in USD.
// fmt() is the ONE money formatter every user-facing amount goes
// through, so converting here converts the balance, earnings,
// contests, levels, Top 100, Live Cashout, Withdraw and History
// together — no call site needs to change, and Admin (which never
// mounts the Dashboard) can never inherit a user's currency.
// Rounding/decimals come from Intl per currency, so zero-decimal
// currencies (JPY, KRW, …) correctly show 0 decimals and the rest
// show 2. USD output is unchanged: "$5.00".
let displayCurrency = "USD";
let displayRate = 1;

// Display locale (retest #11, fix 28): dates/numbers/money follow
// the selected app language in EVERY language, set by
// Dashboard/PromoterPanel alongside display currency. The language
// code itself is the Intl locale (de -> 18. Dez. 2026 / 1.234,56;
// ar/fa/he -> their own month names and digits), so no per-language
// table can fall behind. Exceptions: English keeps en-US exactly,
// and Roman Urdu keeps Latin month names/digits (en-PK) — never
// Urdu script. A code Intl does not know falls back to en-US.
let displayLocale = "en-US";
const LOCALE_FOR_LANG: Record<string, string> = {
  en: "en-US",
  "ur-Latn": "en-PK", // Latin month names — never Urdu script
  hi: "hi-IN",
  ne: "ne-NP",
  bn: "bn-BD",
};
export function localeForLang(lang: string): string {
  const mapped = LOCALE_FOR_LANG[lang];
  if (mapped) return mapped;
  if (!/^[a-z]{2,3}(-[A-Za-z]{4})?$/.test(lang)) return "en-US";
  try {
    return new Intl.DateTimeFormat(lang).resolvedOptions().locale;
  } catch {
    return "en-US";
  }
}
let displayLang = "en";
export function setDisplayLocale(lang: string): void {
  displayLang = lang;
  displayLocale = localeForLang(lang);
}
// Fix 17 (2026-12-19): Roman Urdu dates in Roman Urdu month names,
// never English and never Urdu script.
const UR_MONTHS = ["Janwari","Farwari","March","April","Mayi","June","Julyi","Agast","September","October","November","December"];
function urDate(d: Date, withYear: boolean): string {
  return `${d.getDate()} ${UR_MONTHS[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ""}`;
}
export function getDisplayLocale(): string {
  return displayLocale;
}
export function fmtNumber(n: number): string {
  return n.toLocaleString(displayLocale);
}
/** Zero-padded number in the language's own digits (rank 07, clock). */
export function fmtPadded(n: number, width = 2): string {
  try {
    return new Intl.NumberFormat(displayLocale, {
      minimumIntegerDigits: width,
      useGrouping: false,
    }).format(n);
  } catch {
    return String(n).padStart(width, "0");
  }
}

// Small names in the chosen language (fix 29): currency / country /
// language names come from Intl.DisplayNames in that language
// instead of staying English inside a translated page. The English
// fallback (server name / dictionary name) is kept when Intl has no
// name for the code in that language. Roman Urdu keeps its own
// name — Intl would call it "Urdu (Latin)" / Urdu script.
function displayName(
  type: "currency" | "region" | "language",
  code: string,
  lang: string | undefined,
  fallback: string,
): string {
  if (!code) return fallback;
  try {
    const name = new Intl.DisplayNames([localeForLang(lang ?? "en")], {
      type,
    }).of(code);
    return name && name !== code ? name : fallback;
  } catch {
    return fallback;
  }
}
export function currencyNameFor(code: string, lang: string, fallback: string): string {
  return displayName("currency", code, lang, fallback);
}
export function countryNameFor(code: string, lang: string, fallback: string): string {
  return displayName("region", code, lang, fallback);
}
export function languageNameFor(code: string, lang: string, fallback: string): string {
  if (code === "ur-Latn") return fallback;
  return displayName("language", code, lang, fallback);
}

/** Called by the signed-in Dashboard from the user's saved choice. */
export function setDisplayMoney(currency: string, rate: number): void {
  const code = /^[A-Z]{3}$/.test((currency ?? "").toUpperCase())
    ? currency.toUpperCase()
    : "USD";
  displayCurrency = code;
  displayRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
}

/** Back to plain USD (Dashboard unmount, Admin mount, sign-out). */
export function resetDisplayMoney(): void {
  displayCurrency = "USD";
  displayRate = 1;
  displayLocale = "en-US";
}

export function getDisplayMoney(): { currency: string; rate: number } {
  return { currency: displayCurrency, rate: displayRate };
}

/** Format USD cents in a chosen currency (explicit form, for tests
 *  and one-off call sites). */
// Audit #28: raqam hamesha ek LTR unit — Arabic/RTL page par
// "+PKR 69.00" ulta "PKR 69+" nahi banta. FSI/PDI isolate.
export const BIDI_ISOLATE_START = "\u2066";
export const BIDI_ISOLATE_END = "\u2069";
function isolateMoney(text: string): string {
  return BIDI_ISOLATE_START + text + BIDI_ISOLATE_END;
}
function fmtInRaw(cents: number, currency: string, rate: number): string {
  const code = /^[A-Z]{3}$/.test((currency ?? "").toUpperCase())
    ? currency.toUpperCase()
    : "USD";
  const r = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const value = (cents / 100) * r;
  // Owner 2026-12-19: har language mein sirf $ dikhe, US$ nahi
  // (en-PK jaisi locale USD ko US$ bana deti thi). Number ka
  // andaaz language wala rehta hai, nishan hamesha $.
  if (code === "USD") {
    // Fix 21 (2026-12-19): minus sign first — "-$5.00", never "$-5.00".
    const sign = value < 0 ? "-" : "";
    try {
      return sign + "$" + new Intl.NumberFormat(displayLocale, {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      }).format(Math.abs(value));
    } catch { return `${sign}$${Math.abs(value).toFixed(2)}`; }
  }
  try {
    return new Intl.NumberFormat(displayLocale, {
      style: "currency",
      currency: code,
    })
      .format(value)
      // Intl puts a NON-BREAKING space between the code and the
      // number ("PKR\u00A026,844.77"), so the whole amount is ONE
      // unbreakable token: in a narrow slot (e.g. the Profile
      // Performance row, ~128px at 390px wide) it cannot wrap and
      // paints over the neighbouring button. A normal space lets it
      // wrap cleanly after the code ("PKR" / "26,844.77"). The
      // visible text is identical; only the break behaviour changes.
      // USD ("$97.00") has no space at all, so it is untouched.
      .replace(/ /g, " ");
  } catch {
    return `${code} ${value.toFixed(2)}`;
  }
}

/** Convert USD cents back to a display-currency amount (what the
 *  user typed in that currency, in that currency's units). Used by
 *  the Withdraw tab before sending USD cents to the server. */
export function fromDisplayAmount(amount: number, rate: number): number {
  const r = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return amount / r;
}

export function fmtIn(cents: number, currency: string, rate: number): string {
  return isolateMoney(fmtInRaw(cents, currency, rate));
}

export function fmt(cents: number): string {
  return fmtIn(cents, displayCurrency, displayRate);
}

/** Audit #28: "+raqam" ek hi LTR unit, RTL mein bhi sahi order. */
export function fmtSigned(cents: number): string {
  const raw = fmtInRaw(cents, displayCurrency, displayRate);
  return isolateMoney(cents >= 0 ? "+" + raw : raw);
}

// Click Ads amounts (owner order 2026-12-12): the per-click user
// share is SUB-CENT, so Click Ads money is stored in MILLICENTS
// (thousandths of a cent) and shown in USD with 3 decimals —
// "$0.003", "$0.022". Always USD (no display-currency conversion):
// at these sizes a conversion would only add noise, and the balance
// itself only ever moves in whole cents.
export function fmtMillicents(millicents: number): string {
  const value = millicents / 100000;
  const sign = value < 0 ? "-" : "";
  try {
    return `${sign}$${new Intl.NumberFormat(displayLocale, {
      minimumFractionDigits: 3,
      maximumFractionDigits: 3,
    }).format(Math.abs(value))}`;
  } catch {
    return `${sign}$${Math.abs(value).toFixed(3)}`;
  }
}

// Length-adaptive money sizing (owner order 2026-12-02 — currency
// amounts overflow): a converted amount is much longer than its USD
// form ("PKR 26,844.77" is 14 chars vs "$97.00" at 6), and the
// big display slots (hero, Performance rows, contest banner) were
// sized for USD, so long currencies painted over neighbouring
// buttons ("PKR 26,844.77" is 13 chars vs "$97.00" at 6). The
// thresholds below are measured against the real slots at 390px
// wide (Sora extrabold): USD strings keep their EXACT current
// classes, longer strings step down one size at a time so they fit
// the same slot. `break-words` on the Money span is the safety net:
// a single token that is still too long breaks instead of
// overlapping anything.
export type MoneySize = "4xl" | "2xl" | "xl" | "lg" | "base" | "card" | "checkin";
export function moneyFitClass(text: string, size: MoneySize): string {
  const n = text.replace(/[\u2066\u2069]/g, "").length;
  switch (size) {
    case "checkin": // Weekly check-in day boxes: ~40px wide on phones.
      // The longest word decides: "PKR 276.75" wraps at the space, so
      // only "276.75" (6) has to fit on one line; symbol currencies
      // ("₹277.78") have no space, so the whole string must fit.
      // Widths are real Sora-800 advances measured with fontkit (see
      // VERIFY.md): a 6-char word is at most 35.4px at 9px, a 7-char
      // word at most 36.2px at 8px, an 8-char word at most 35.2px at
      // 8px — all inside the ~36px box content on a 360px phone. USD
      // strings (5 chars) keep today's exact classes, so USD is
      // byte-identical.
      const longest = Math.max(...text.split(" ").map((w) => w.length), 0);
      if (longest <= 5) return "text-[12px] sm:text-[13px]";
      if (longest === 6) return "text-[9px] sm:text-[12px]";
      if (longest === 7) return "text-[8px] sm:text-[11px]";
      return "text-[8px] sm:text-[10px]";
    case "4xl": // hero balance, Withdraw hero, contest pool banner
      // Owner 2026-12-19: PKR 32,644.09 (13 chars) text-4xl par
      // screen se bahar cut raha tha, coins kinaron par cut thay.
      // USD chhoti raqam same bari, lambi currency auto chhoti —
      // har currency (IDR/VND/IRR jaisi lambi bhi) fit.
      if (n <= 8) return "text-4xl sm:text-5xl";
      if (n <= 11) return "text-[28px] sm:text-5xl";
      if (n <= 14) return "text-2xl sm:text-4xl";
      if (n <= 17) return "text-xl sm:text-3xl";
      return "text-lg sm:text-2xl";
    case "2xl": // Performance rows, survey payout
      // Thresholds from exact Sora-800 widths measured at 390px (the
      // Performance amount box is only ~126px wide beside the Cashout
      // button): "PKR 26,844.77" (13) is 121px at 16px but 136px at
      // 18px, so 13 chars drop to text-base; "IDR 300,600.00" (14) is
      // 137px at 16px, so 14–16 chars need text-sm ("IDR 1,619,900.00"
      // is 125px at 14px); 17+ chars need text-xs. "$97.00" (6) keeps
      // text-2xl, "$1,234.56" (9) keeps text-xl, 12-char USD keeps
      // text-lg — USD unchanged for realistic amounts.
      if (n <= 8) return "text-2xl";
      if (n <= 9) return "text-xl";
      if (n <= 12) return "text-lg";
      if (n <= 13) return "text-base";
      if (n <= 16) return "text-sm";
      return "text-xs";
    case "xl": // quick-stat amounts (cell inner width only ~70px, so
      // anything over 8 chars wraps — the tier only keeps the wrap to
      // two clean lines: "PKR 2,767.50" is 2 lines at text-sm but 3 at
      // text-lg; "$234.75" keeps text-xl, wrapping to 2 lines exactly
      // as it does live today in USD).
      if (n <= 8) return "text-xl";
      if (n <= 10) return "text-lg";
      if (n <= 11) return "text-base";
      if (n <= 12) return "text-sm";
      return "text-xs";
    case "lg": // withdraw requests, contest stats, section totals
      if (n <= 10) return "text-lg";
      if (n <= 14) return "text-base";
      return "text-sm";
    case "base": // history rows, prize tickets
      if (n <= 12) return "text-base";
      return "text-sm";
    case "card": // Playtime card price (was 19px / sm 24px)
      if (n <= 8) return "text-[19px] sm:text-[24px]";
      if (n <= 12) return "text-[17px] sm:text-[20px]";
      if (n <= 15) return "text-base sm:text-lg";
      return "text-sm sm:text-base";
  }
}

/** A money amount that always fits its slot, in any currency. */
export function Money({
  cents,
  size,
  className,
}: {
  cents: number;
  size: MoneySize;
  className?: string;
}) {
  const s = fmt(cents);
  // Audit #47: raqam beech se kabhi nahi toot-ti — code aur number
  // ke darmiyan line badal sakti hai, number hamesha ek tukra.
  const raw = s.replace(/[\u2066\u2069]/g, "");
  const cut = raw.lastIndexOf(" ");
  return (
    <span dir="ltr" className={`${moneyFitClass(s, size)} [unicode-bidi:isolate] ${className ?? ""}`}>
      {cut > 0 ? (
        <>
          {raw.slice(0, cut + 1)}
          <span className="whitespace-nowrap">{raw.slice(cut + 1)}</span>
        </>
      ) : (
        <span className="whitespace-nowrap">{raw}</span>
      )}
    </span>
  );
}

export function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (displayLang === "ur-Latn") return urDate(d, true);
  return d.toLocaleDateString(displayLocale, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (displayLang === "ur-Latn")
    return `${urDate(d, true)}, ${d.toLocaleTimeString("en-PK", { hour: "numeric", minute: "2-digit" })}`;
  return d.toLocaleString(displayLocale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

// Time only (no date, no month) — used by the signed-in Live Cashout
// "Latest completed" rows (owner order 2026-12-01). Deliberately separate
// from fmtDateTime, which must keep showing dates everywhere else
// (withdraw requests/history, chat, Admin).
export function fmtTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString(displayLocale, {
    hour: "numeric",
    minute: "2-digit",
  });
}

// -------------------------------------------------------------- countries

// Full ISO 3166-1 alpha-2 country list (249 codes). Names come from
// the platform's own region names (Intl.DisplayNames) so the list is
// complete without shipping a name table; sorted by name.
const COUNTRY_CODES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " ",
  );

export const COUNTRIES: { code: string; name: string }[] = (() => {
  let display: Intl.DisplayNames | null = null;
  try {
    display = new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    display = null;
  }
  return COUNTRY_CODES.map((code) => {
    let name = code;
    try {
      name = display?.of(code) ?? code;
    } catch {
      name = code;
    }
    return { code, name };
  }).sort((a, b) => a.name.localeCompare(b.name));
})();

export function flagEmojiFor(countryCode: string): string {
  const code = countryCode.toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return "🌐";
  return String.fromCodePoint(
    ...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65),
  );
}

// Small country-flag badge that overlaps the bottom-right edge of a
// circular avatar, exactly like the owner's reference picture (flag ≈
// 1/4–1/3 of the avatar width). The flat flag image sits inside a
// LIGHT white box — ~1px white padding, small rounded corners, no
// ring, no shadow (owner order 2026-12-01, from his reference
// screenshot: the box is barely noticeable, it just frames the flag).
// Renders nothing when flagEmoji is null — no placeholder, no empty
// space. The parent avatar must sit inside a `relative` wrapper (this
// badge is absolute). One component feeds every place — Top 100,
// Daily + Affiliate standings, Latest completed, pre-login Live
// cashout rows — so all of them change together.
// The two regional-indicator letters of a flag emoji (🇵🇰 -> "pk").
// TapOne stores only ISO country flags, so every flag converts;
// anything else returns null and the emoji is used as a fallback.
function flagEmojiToCode(flagEmoji: string): string | null {
  const points = Array.from(flagEmoji);
  if (points.length !== 2) return null;
  const p0 = points[0];
  const p1 = points[1];
  if (!p0 || !p1) return null;
  const a = p0.codePointAt(0)! - 0x1f1e6;
  const b = p1.codePointAt(0)! - 0x1f1e6;
  if (a < 0 || a > 25 || b < 0 || b > 25) return null;
  return String.fromCharCode(97 + a, 97 + b);
}

/**
 * Country flag badge — FLAT flag image in a LIGHT white box, exactly
 * like the reference (owner order 2026-12-01): thin white padding
 * (~1px) around the flag, rounded-[2px], NO ring, NO shadow. The box
 * is barely noticeable — it just frames the flag and keeps it straight.
 *
 * SIZES (owner order 2026-12-01, reference ratio): the TOTAL badge
 * (flag + 1px box) is ~1/3 of the avatar it sits on — sm 11x8 on a
 * 40px avatar (13px badge, 32.5%), md 12x9 on a 44px avatar (14px
 * badge, 31.8%), lg 14x10 on a 48px avatar (16px badge, 33.3%).
 *
 * Why an image, not the emoji: the raw flag emoji renders as a WAVY
 * flag on the owner's phone (Samsung-style emoji font) — that is the
 * "tedhe-medhe" look. A flat PNG from flagcdn is straight on EVERY
 * device and EVERY country, so the problem cannot come back. The ISO
 * code is derived from the emoji itself, so every call site keeps
 * passing flagEmoji unchanged and every country works the same way.
 * If the image ever fails to load, the plain emoji shows (no box).
 */
export function FlagBadge({
  flagEmoji,
  size,
}: {
  flagEmoji: string | null | undefined;
  size: "sm" | "md" | "lg";
}) {
  const [failed, setFailed] = useState(false);
  if (!flagEmoji) return null;
  const dims =
    size === "lg"
      ? "h-[10px] w-[14px]"
      : size === "md"
        ? "h-[9px] w-[12px]"
        : "h-[8px] w-[11px]";
  const code = flagEmojiToCode(flagEmoji);
  if (!code || failed) {
    // Fallback is the country CODE text, never the emoji (Windows
    // laptop cannot render flag emoji) and never a broken icon.
    return code ? (
      <span
        aria-hidden="true"
        className={`absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-[2px] bg-white font-bold leading-none text-[var(--ink)] ${dims} text-[5px]`}
      >
        {code.toUpperCase()}
      </span>
    ) : null;
  }
  return (
    <span
      aria-hidden="true"
      className="absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-[2px] bg-white p-[1px]"
    >
      <img
        src={`https://flagcdn.com/w40/${code}.png`}
        srcSet={`https://flagcdn.com/w40/${code}.png 40w, https://flagcdn.com/w80/${code}.png 80w`}
        sizes="14px"
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={`block rounded-[1px] object-cover ${dims}`}
      />
    </span>
  );
}

// Inline flag IMAGE for rows (owner order 2026-12-02 — flags missing
// on laptop): the Profile Country, Language and Currency rows rendered
// the flag as an EMOJI, and Windows browsers do not render
// regional-indicator emoji as flags at all — on the owner's laptop
// those rows showed NO flag, while his phone showed them fine. This
// renders the same flat flagcdn PNG FlagBadge already uses on
// avatars, sized for a text row, so the flag shows on laptop AND
// mobile. Same source of truth (the emoji string) — the ISO code is
// derived from it, so every country works. If the image ever fails
// to load, the raw emoji shows as a last resort.
export function FlagImg({
  flagEmoji,
  countryCode,
  className,
}: {
  flagEmoji?: string | null | undefined;
  countryCode?: string | null | undefined;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const cc = countryCode?.trim().toLowerCase();
  const code =
    cc && /^[a-z]{2}$/.test(cc)
      ? cc
      : flagEmoji
        ? flagEmojiToCode(flagEmoji)
        : null;
  if (!code || failed) {
    // Fallback: country code text (never flag emoji — Windows laptop
    // shows no flag for it — and never a broken-image icon). A
    // non-flag symbol (e.g. globe) still shows as itself.
    if (code)
      return (
        <span aria-hidden="true" className="text-xs font-bold">
          {code.toUpperCase()}
        </span>
      );
    return flagEmoji ? <span aria-hidden="true">{flagEmoji}</span> : null;
  }
  return (
    <img
      src={`https://flagcdn.com/w40/${code}.png`}
      srcSet={`https://flagcdn.com/w40/${code}.png 40w, https://flagcdn.com/w80/${code}.png 80w`}
      sizes="19px"
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className={
        className ??
        "inline-block h-[14px] w-[19px] shrink-0 rounded-[2px] object-cover"
      }
    />
  );
}

// Letter-avatar colours, index 0–7 (must stay in this order — the server
// hash indexes into it). White bold letters on every one.
export const LETTER_AVATAR_COLORS = [
  "bg-[#c62828]", // 0 red
  "bg-[#e65100]", // 1 deep orange
  "bg-[#6a1b9a]", // 2 purple
  "bg-[#1565c0]", // 3 blue
  "bg-[#00695c]", // 4 teal
  "bg-[#2e7d32]", // 5 green
  "bg-[#ad1457]", // 6 pink
  "bg-[#283593]", // 7 indigo
];

// Letter avatar for email-signup users with no photo (owner order
// 2026-12-01): { letter, colorIndex } computed server-side from the
// email. Google users get null — their avatar is untouched.
export type LetterAvatar = { letter: string; colorIndex: number } | null;

export function letterAvatarBg(colorIndex: number): string {
  const i =
    ((colorIndex % LETTER_AVATAR_COLORS.length) + LETTER_AVATAR_COLORS.length) %
    LETTER_AVATAR_COLORS.length;
  return LETTER_AVATAR_COLORS[i] ?? LETTER_AVATAR_COLORS[0]!;
}

// ---------------------------------------------------------------- session

const SESSION_KEY = "tapone3.session";
// Fix 37 (2026-12-19): asli token httpOnly cookie mein hai;
// storage mein sirf ye marker rehta hai.
export const COOKIE_TOKEN_MARKER = "__cookie__";
const SESSION_COOKIE = "tapone3_session";
// Owner fix 2026-12-19: readable presence hint (value sirf "1",
// asli token httpOnly cookie mein hi hai). Browser localStorage
// marker mita de to bhi ye hint session verify karwata hai.
export const SESSION_PRESENT_COOKIE = "tapone3_session_present";
const ADMIN_KEY = "tapone3.admin";
const REF_KEY = "tapone3.ref";

function readSessionCookie(): string | null {
  try {
    const match = document.cookie
      .split("; ")
      .find((row) => row.startsWith(`${SESSION_COOKIE}=`));
    if (!match) return null;
    const value = decodeURIComponent(match.slice(SESSION_COOKIE.length + 1));
    return value || null;
  } catch {
    return null;
  }
}

function writeSessionCookie(token: string | null) {
  try {
    if (token) {
      const secure = window.location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}; path=/; max-age=2592000; SameSite=Lax${secure}`;
    } else {
      document.cookie = `${SESSION_COOKIE}=; path=/; max-age=0; SameSite=Lax`;
    }
  } catch {
    /* cookies unavailable */
  }
}

export function getSessionToken(): string | null {
  try {
    const stored = window.localStorage.getItem(SESSION_KEY);
    if (stored) return stored;
  } catch {
    /* storage unavailable — fall through to the cookie mirror */
  }
  // Cookie mirror: some phone webviews evict localStorage between
  // visits while keeping cookies (or the reverse). Either store alone
  // losing the token used to sign the visitor out silently and made
  // sign-in look dead after a reload.
  const mirror = readSessionCookie();
  if (mirror) return mirror;
  // Marker gaya, httpOnly cookie zinda: presence hint se verify
  // karwao — server cookie se asli token lagayega, galat hint par
  // getMe auth error dega aur session saaf ho jayega.
  try {
    if (document.cookie.split("; ").some((row) => row === `${SESSION_PRESENT_COOKIE}=1`))
      return COOKIE_TOKEN_MARKER;
  } catch { /* cookies unavailable */ }
  return null;
}
export function setSessionToken(token: string | null) {
  try {
    if (token) window.localStorage.setItem(SESSION_KEY, COOKIE_TOKEN_MARKER);
    else window.localStorage.removeItem(SESSION_KEY);
  } catch {
    /* storage unavailable */
  }
  // Purani readable cookie saaf — asli token ab httpOnly hai.
  writeSessionCookie(null);
  try {
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = token
      ? `${SESSION_PRESENT_COOKIE}=1; path=/; max-age=2592000; SameSite=Lax${secure}`
      : `${SESSION_PRESENT_COOKIE}=; path=/; max-age=0; SameSite=Lax`;
  } catch { /* cookies unavailable */ }
}
/**
 * True only when an action error is one of the server's own session
 * errors from `requireUser` in actions.ts ("Please sign in again.",
 * "Account not found. Please sign in again.", "This account has been
 * blocked."). Anything else — a network failure, a gateway 404/500
 * while a new build rolls out, a timeout — is transient: the session
 * is still valid and must NOT be thrown away. An earlier loose match
 * on /not found/ treated a plain "404 Not Found" transport error as a
 * dead session, so the dashboard bounced straight back to the
 * homepage (deleting the brand-new session) and sign-in looked like
 * it did nothing.
 */
export function isAuthError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : "";
  return /sign in again|account has been blocked/i.test(msg);
}

export function getAdminToken(): string | null {
  try {
    return window.localStorage.getItem(ADMIN_KEY);
  } catch {
    return null;
  }
}
export function setAdminToken(token: string | null) {
  try {
    if (token) window.localStorage.setItem(ADMIN_KEY, COOKIE_TOKEN_MARKER);
    else window.localStorage.removeItem(ADMIN_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** Captures ?r=CODE from the page URL once and keeps it for sign-up. */
export function captureReferralCode(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("r");
    if (fromUrl) {
      window.localStorage.setItem(REF_KEY, fromUrl.toUpperCase());
      return fromUrl.toUpperCase();
    }
    return window.localStorage.getItem(REF_KEY);
  } catch {
    return null;
  }
}
export function clearReferralCode() {
  try {
    window.localStorage.removeItem(REF_KEY);
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------ Google GIS

interface GoogleIdApi {
  initialize: (config: {
    client_id: string;
    callback: (response: { credential: string }) => void;
    ux_mode?: "popup" | "redirect";
    login_uri?: string;
  }) => void;
  renderButton: (
    parent: HTMLElement,
    options: Record<string, string | number>,
  ) => void;
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdApi } };
  }
}

let gisPromise: Promise<boolean> | null = null;
let gisScriptEl: HTMLScriptElement | null = null;

/**
 * Loads Google's sign-in library. With `forceRetry`, a previously failed
 * load is discarded and the script is fetched again — the sign-in card's
 * "Try again" button depends on this; without it one blocked load would
 * leave the card empty forever.
 */
export function loadGoogleIdentity(forceRetry = false): Promise<boolean> {
  if (window.google?.accounts?.id) return Promise.resolve(true);
  if (gisPromise && !forceRetry) return gisPromise;
  if (forceRetry) {
    gisScriptEl?.remove();
    gisScriptEl = null;
    gisPromise = null;
  }
  gisPromise = new Promise<boolean>((resolve) => {
    // Retest #17: index.html no longer preloads Google on every route
    // (Admin/dashboard never use it). The sign-in card is the only
    // caller, so warm the connection here, right before the script.
    if (!document.querySelector('link[rel="preconnect"][href="https://accounts.google.com"]')) {
      const preconnect = document.createElement("link");
      preconnect.rel = "preconnect";
      preconnect.href = "https://accounts.google.com";
      preconnect.crossOrigin = "anonymous";
      document.head.appendChild(preconnect);
    }
    // Adopt an already-started tag (the card warms the load on mount,
    // then the render effect asks again) instead of fetching twice.
    let existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    if (existing?.dataset.failed) {
      // A previous load already failed; a dead tag never fires
      // load/error again, so start fresh immediately.
      existing.remove();
      existing = null;
    }
    const script = existing ?? document.createElement("script");
    gisScriptEl = script;
    if (!existing) {
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
    }
    // Slow connections (3G in many countries) can take well over a
    // few seconds for Google's script; give it a generous window
    // before calling the load failed. The caller auto-retries, and a
    // script that lands after the timeout is picked up on retry.
    const timer = window.setTimeout(
      () => resolve(Boolean(window.google?.accounts?.id)),
      12000,
    );
    script.onload = () => {
      window.clearTimeout(timer);
      resolve(Boolean(window.google?.accounts?.id));
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    if (!existing) document.head.appendChild(script);
  });
  return gisPromise;
}

/** This page's origin — the value Google checks against the OAuth client's
 *  Authorized JavaScript origins. Shown in the sign-in help and in Admin →
 *  Settings so the owner can approve this exact address in Google Cloud
 *  Console (the app has no address bar to copy it from). */
export function getSiteOrigin(): string {
  try {
    return window.location.origin;
  } catch {
    return "";
  }
}

// ------------------------------------------------------------------ copy
//
// Every Copy button goes through here (#25): the async Clipboard API is
// missing or refused in some browsers (insecure context, permission,
// unfocused document), and the old fire-and-forget call showed nothing
// at all then — the user could not tell the copy had failed. Try the
// Clipboard API first, fall back to the legacy selection copy, and
// report success/failure so the button can say "Copy failed".
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused — fall through to the legacy path below.
  }
  const prevFocus = document.activeElement as HTMLElement | null;
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.readOnly = true;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    area.remove();
    prevFocus?.focus?.({ preventScroll: true });
    return ok;
  } catch {
    prevFocus?.focus?.({ preventScroll: true });
    return false;
  }
}

export type CopyState = "idle" | "copied" | "failed";

/** Copy-button feedback: "copied" / "failed" for a moment, then idle. */
export function useCopyFeedback(): {
  copyState: CopyState;
  copy: (text: string) => void;
} {
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback((text: string) => {
    void copyTextToClipboard(text).then((ok) => {
      setCopyState(ok ? "copied" : "failed");
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopyState("idle"), 2500);
    });
  }, []);
  return { copyState, copy };
}

// ------------------------------------------------------------- popup Escape
//
// Owner order 2026-12-17: every popup/menu closes with the Escape key —
// EXCEPT the welcome bonus popup, which only its Continue button may
// dismiss. Active popups register here in open order; one Escape press
// closes only the most recently opened (topmost) one. While the
// welcome bonus dialog is on screen Escape closes nothing at all, so a
// popup sitting underneath it can never be dismissed unseen.
const escapeCloseStack: symbol[] = [];

export function useEscapeClose(active: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active) return;
    const id = Symbol("escape-close");
    escapeCloseStack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector('[aria-label="Welcome bonus"]')) return;
      if (escapeCloseStack[escapeCloseStack.length - 1] !== id) return;
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const i = escapeCloseStack.indexOf(id);
      if (i >= 0) escapeCloseStack.splice(i, 1);
    };
  }, [active]);
}


// ------------------------------------------------- menus/dialogs keyboard
//
// Fresh audit #13: menus had no arrow-key navigation, dialogs had no
// focus trap (Tab wandered into the page behind), and the invisible
// full-screen backdrop was a tabbable button. Backdrops are plain
// aria-hidden divs now; these two hooks give every menu/listbox arrow
// keys and every modal dialog a real focus trap. Interface unchanged.

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableWithin(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) =>
      el.getClientRects().length > 0 &&
      getComputedStyle(el).visibility !== "hidden" &&
      el.getAttribute("aria-hidden") !== "true",
  );
}

/** True when no OTHER modal dialog sits after this one in the DOM —
 *  only the topmost dialog traps Tab (e.g. welcome over the page). */
function isTopmostModal(container: HTMLElement): boolean {
  const modals = Array.from(
    document.querySelectorAll<HTMLElement>('[aria-modal="true"]'),
  );
  return modals.every(
    (m) =>
      m === container ||
      container.contains(m) ||
      !(container.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING),
  );
}

/**
 * Modal focus trap: on open, focus moves inside; Tab/Shift+Tab cycle
 * within the dialog and can never reach the page behind; if the
 * focused control unmounts (face-scan "sent" state) focus is pulled
 * back inside; on close, focus returns to whatever opened it.
 * The container should carry tabIndex={-1} as the no-controls fallback.
 */
export function useFocusTrap(
  active: boolean,
  containerRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!active) return;
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusInside = (last = false) => {
      const container = containerRef.current;
      if (!container) return;
      const items = focusableWithin(container);
      (last ? items[items.length - 1] : items[0])?.focus({ preventScroll: true });
      if (items.length === 0) container.focus({ preventScroll: true });
    };
    const raf = requestAnimationFrame(() => {
      const container = containerRef.current;
      if (container && !container.contains(document.activeElement)) focusInside();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const container = containerRef.current;
      if (!container || !isTopmostModal(container)) return;
      const items = focusableWithin(container);
      if (items.length === 0) {
        e.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (index === -1) {
        e.preventDefault();
        focusInside(e.shiftKey);
      } else if (e.shiftKey && index === 0) {
        e.preventDefault();
        items[items.length - 1]?.focus({ preventScroll: true });
      } else if (!e.shiftKey && index === items.length - 1) {
        e.preventDefault();
        items[0]?.focus({ preventScroll: true });
      }
    };
    window.addEventListener("keydown", onKey, true);
    // Focused control removed while the dialog stays open (e.g. the
    // face-scan Start button replaced by Done): focus falls to <body>,
    // pull it back to the first control instead of losing the user.
    const observer = new MutationObserver(() => {
      const container = containerRef.current;
      if (
        container &&
        isTopmostModal(container) &&
        (document.activeElement === document.body || document.activeElement === null)
      ) {
        focusInside();
      }
    });
    if (containerRef.current) {
      observer.observe(containerRef.current, { childList: true, subtree: true });
    }
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey, true);
      observer.disconnect();
      const container = containerRef.current;
      const activeEl = document.activeElement;
      if (
        previouslyFocused &&
        previouslyFocused.isConnected &&
        (!container || container.contains(activeEl) || activeEl === document.body)
      ) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [active, containerRef]);
}

/**
 * Menu/listbox keyboard: ArrowDown/ArrowUp on the closed trigger opens
 * the menu focused on the first/last item; inside, arrows cycle,
 * Home/End jump, typing a letter jumps to the next item starting with
 * it (country list), and Tab closes the menu and moves on past the
 * trigger instead of wandering through every item. Opening with the
 * mouse never steals focus. `wrapperRef` is the always-rendered
 * relative wrapper holding both the [aria-expanded] trigger and the
 * menu, so the trigger is findable while the menu is still closed.
 */
export function useMenuKeyboard(
  open: boolean,
  wrapperRef: RefObject<HTMLElement | null>,
  setOpen: (open: boolean) => void,
): void {
  const pendingFocus = useRef<"first" | "last" | null>(null);
  const setOpenRef = useRef(setOpen);
  setOpenRef.current = setOpen;

  const triggerOf = (): HTMLElement | null =>
    wrapperRef.current?.querySelector<HTMLElement>(':scope > [aria-expanded]') ?? null;
  const itemsOf = (): HTMLElement[] => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return [];
    const trigger = triggerOf();
    return focusableWithin(wrapper).filter((el) => el !== trigger);
  };

  // Arrow keys on the closed trigger open the menu.
  useEffect(() => {
    if (open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (document.activeElement !== triggerOf()) return;
      e.preventDefault();
      pendingFocus.current = e.key === "ArrowDown" ? "first" : "last";
      setOpenRef.current(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // triggerOf/itemsOf read only the ref — stable for this hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, wrapperRef]);

  useEffect(() => {
    if (!open) return;
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    if (pendingFocus.current) {
      const items = itemsOf();
      const selected = items.find((el) => el.getAttribute("aria-selected") === "true");
      const target =
        pendingFocus.current === "last" ? items[items.length - 1] : (selected ?? items[0]);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
      pendingFocus.current = null;
    }
    const onKey = (e: KeyboardEvent) => {
      const items = itemsOf();
      if (items.length === 0) return;
      const activeEl = document.activeElement as HTMLElement | null;
      const inside = !!activeEl && items.includes(activeEl);
      const onTrigger = activeEl !== null && activeEl === triggerOf();
      if (!inside && !onTrigger) return;
      const index = activeEl ? items.indexOf(activeEl) : -1;
      const move = (next: HTMLElement | undefined) => {
        if (!next) return;
        e.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "nearest" });
      };
      if (e.key === "ArrowDown") {
        move(items[(index + 1) % items.length]);
      } else if (e.key === "ArrowUp") {
        move(items[(index - 1 + items.length) % items.length]);
      } else if (e.key === "Home") {
        move(items[0]);
      } else if (e.key === "End") {
        move(items[items.length - 1]);
      } else if (e.key === "Tab" && inside) {
        // Close and continue past the trigger (Shift+Tab: before it),
        // like a native menu — never tab through every item.
        e.preventDefault();
        const trig = triggerOf();
        setOpenRef.current(false);
        if (trig) {
          const pageItems = focusableWithin(document.body).filter(
            (el) => el === trig || !wrapper.contains(el),
          );
          const at = pageItems.indexOf(trig);
          const next = e.shiftKey ? pageItems[at - 1] : pageItems[at + 1];
          requestAnimationFrame(() => (next ?? trig).focus({ preventScroll: true }));
        }
      } else if (
        inside &&
        e.key.length === 1 &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !(activeEl instanceof HTMLInputElement) &&
        !(activeEl instanceof HTMLTextAreaElement)
      ) {
        const letter = e.key.toLowerCase();
        const ordered = [...items.slice(index + 1), ...items.slice(0, index + 1)];
        move(ordered.find((el) => el.textContent?.trim().toLowerCase().startsWith(letter)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, wrapperRef]);
}

/** The redirect URI the full-page Google sign-in returns to: this page's
 *  own address. It must be registered under Authorized redirect URIs. */
export function getGoogleRedirectUri(): string {
  try {
    return window.location.origin + window.location.pathname;
  } catch {
    return "";
  }
}

const GOOGLE_STATE_KEY = "tapone3.gstate";



/**
 * Reads a full-page Google sign-in result out of the URL fragment
 * (`#id_token=…` or `#error=…`), verifies the anti-forgery state value,
 * and scrubs the fragment so the token does not linger in the address.
 * Returns an empty object when this page load is not a Google return.
 */
export function consumeGoogleRedirectResult(): { idToken?: string; error?: string } {
  try {
    const hash = window.location.hash;
    if (!hash.startsWith("#id_token=") && !hash.startsWith("#error")) return {};
    const params = new URLSearchParams(hash.slice(1));
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
    const error = params.get("error");
    if (error) return { error };
    const idToken = params.get("id_token");
    if (!idToken) return {};
    const expected = window.sessionStorage.getItem(GOOGLE_STATE_KEY);
    window.sessionStorage.removeItem(GOOGLE_STATE_KEY);
    if (expected && params.get("state") !== expected) {
      return { error: "state_mismatch" };
    }
    return { idToken };
  } catch {
    return {};
  }
}

export function renderGoogleButton(
  el: HTMLElement,
  clientId: string,
  onCredential: (idToken: string) => void,
): boolean {
  const idApi = window.google?.accounts?.id;
  if (!idApi) return false;
  try {
  idApi.initialize({
    client_id: clientId,
    callback: (response) => {
      if (response.credential) onCredential(response.credential);
    },
  });
  el.innerHTML = "";
  // White button, "Continue with Google" (owner order 2026-12-13:
  // account may already exist or not),
  // as wide as its container allows (GIS accepts 200-400px).
  idApi.renderButton(el, {
    theme: "outline",
    size: "large",
    text: "continue_with",
    shape: "rectangular",
    logo_alignment: "left",
    width: Math.min(400, Math.max(200, el.clientWidth || 320)),
  });
  return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ icons

function Icon({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className ?? "h-5 w-5"}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}


// ------------------------------------------------------------ dark / light

export type ThemeMode = "light" | "dark";

export function getThemeMode(): ThemeMode {
  try {
    return window.localStorage.getItem("tapone3.theme") === "dark"
      ? "dark"
      : "light";
  } catch {
    return "light";
  }
}

// Keep the pre-paint surfaces in sync with the theme (fresh audit
// #16): the inline script in index.html sets data-theme + the
// theme-color metas before first paint; toggling must update the
// same places or the browser chrome keeps the old colour until
// reload.
function syncThemeSurfaces(mode: ThemeMode) {
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode;
  const color = mode === "dark" ? "#1c1410" : "#fff8f1";
  document
    .querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
    .forEach((m) => {
      m.removeAttribute("media");
      m.content = color;
    });
}

export function applyThemeMode(mode: ThemeMode) {
  syncThemeSurfaces(mode);
  try {
    window.localStorage.setItem("tapone3.theme", mode);
  } catch {
    /* ignore */
  }
}

export function initTheme() {
  syncThemeSurfaces(getThemeMode());
}

export const Icons = {
  home: (c?: string) => (
    <Icon className={c}>
      <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />
    </Icon>
  ),
  grid: (c?: string) => (
    <Icon className={c}>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </Icon>
  ),
  survey: (c?: string) => (
    <Icon className={c}>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4.5V3h6v1.5" />
      <path d="m9 13 2 2 4-4" />
    </Icon>
  ),
  // Two quick tasks starter row (Demo 7 patch): clipboard with a
  // check, same feather outline style as the other icons.
  checklist: (c?: string) => (
    <Icon className={c}>
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4.5V3h6v1.5" />
      <path d="M9 11h6" />
      <path d="m9 15 1.5 1.5L13 14" />
    </Icon>
  ),
  game: (c?: string) => (
    <Icon className={c}>
      <path d="M6 9h12a4 4 0 0 1 4 4.6c0 2.3-1.9 4.4-4 4.4-1.2 0-2-.5-2.7-1.3L14.5 16h-5l-.8.7C8 17.5 7.2 18 6 18c-2.1 0-4-2.1-4-4.4A4 4 0 0 1 6 9z" />
      <path d="M7 12v4M5 14h4" />
      <circle cx="16" cy="13" r="0.5" fill="currentColor" />
      <circle cx="18" cy="15" r="0.5" fill="currentColor" />
    </Icon>
  ),
  clock: (c?: string) => (
    <Icon className={c}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 3" />
    </Icon>
  ),
  calendar: (c?: string) => (
    <Icon className={c}>
      <rect x="3" y="4" width="18" height="17" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </Icon>
  ),
  chevronRight: (c?: string) => (
    <Icon className={c}>
      <path d="m9 6 6 6-6 6" />
    </Icon>
  ),
  chevronLeft: (c?: string) => (
    <Icon className={c}>
      <path d="m15 6-6 6 6 6" />
    </Icon>
  ),
  // Language dropdown pill (owner order 2026-11-30): the chevron in
  // the pill, same feather outline style as chevronRight/Left.
  chevronDown: (c?: string) => (
    <Icon className={c}>
      <path d="m6 9 6 6 6-6" />
    </Icon>
  ),
  // Admin search bar (owner order 2026-12-04): magnifier, same
  // feather outline style as the other icons.
  search: (c?: string) => (
    <Icon className={c}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </Icon>
  ),
  wallet: (c?: string) => (
    <Icon className={c}>
      <path d="M20 7H4a2 2 0 0 1 0-4h14v4" />
      <path d="M4 7v12a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1" />
      <circle cx="16.5" cy="14" r="1" fill="currentColor" />
    </Icon>
  ),
  piggy: (c?: string) => (
    <Icon className={c}>
      <ellipse cx="12" cy="13.5" rx="8" ry="5" />
      <path d="M8 9.2 9 6.5l2.2 1.4" />
      <path d="M20 12.5h1a1.5 1.5 0 0 1 0 3H20" />
      <path d="M4 12.5c-1.2 0-1.8.8-1 1.8" />
      <path d="M8 18.2v1.8M15.5 18.2v1.8" />
      <path d="M10.5 8.6h3" />
      <circle cx="17" cy="12" r="0.4" fill="currentColor" stroke="none" />
    </Icon>
  ),
  arrowUpRight: (c?: string) => (
    <Icon className={c}>
      <path d="M7 17 17 7M8 7h9v9" />
    </Icon>
  ),
  history: (c?: string) => (
    <Icon className={c}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 3" />
    </Icon>
  ),
  trophy: (c?: string) => (
    <Icon className={c}>
      <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z" />
      <path d="M7 6H4a1 1 0 0 0-1 1c0 2 1.5 3.5 4 3.5M17 6h3a1 1 0 0 1 1 1c0 2-1.5 3.5-4 3.5" />
    </Icon>
  ),
  users: (c?: string) => (
    <Icon className={c}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
      <path d="M16 5.2a3.5 3.5 0 0 1 0 5.6M18.5 15.4c1.7.7 2.7 2 3.1 4.6" />
    </Icon>
  ),
  user: (c?: string) => (
    <Icon className={c}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1-4 4.2-6 8-6s7 2 8 6" />
    </Icon>
  ),
  mail: (c?: string) => (
    <Icon className={c}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </Icon>
  ),
  gift: (c?: string) => (
    <Icon className={c}>
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13" />
      <path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5" />
    </Icon>
  ),
  bell: (c?: string) => (
    <Icon className={c}>
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 0 1-3.4 0" />
    </Icon>
  ),
  shield: (c?: string) => (
    <Icon className={c}>
      <path d="M12 3 5 5.8v5.4c0 4.6 3 7.7 7 9.3 4-1.6 7-4.7 7-9.3V5.8z" />
      <path d="m9 11.5 2.2 2.2L15.5 9" />
    </Icon>
  ),
  chart: (c?: string) => (
    <Icon className={c}>
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </Icon>
  ),
  settings: (c?: string) => (
    <Icon className={c}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2-1.2L14.2 3h-4l-.4 2.5a7 7 0 0 0-2 1.2l-2.3-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2 1.2l.4 2.5h4l.4-2.5a7 7 0 0 0 2-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z" />
    </Icon>
  ),
  moon: (c?: string) => (
    <Icon className={c}>
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
    </Icon>
  ),
  sun: (c?: string) => (
    <Icon className={c}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </Icon>
  ),

  logout: (c?: string) => (
    <Icon className={c}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5M21 12H9" />
    </Icon>
  ),
  // Globe (owner 2026-12-19): perfect gol — symmetric circle +
  // symmetric meridian, kabhi tedha/pointed nahi.
  globe: (c?: string) => (
    <Icon className={c}>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20" />
      <path d="M2 12h20" />
    </Icon>
  ),
  send: (c?: string) => (
    <Icon className={c}>
      <path d="m22 2-7 20-4-9-9-4z" />
      <path d="M22 2 11 13" />
    </Icon>
  ),
  check: (c?: string) => (
    <Icon className={c}>
      <path d="M20 6 9 17l-5-5" />
    </Icon>
  ),
  x: (c?: string) => (
    <Icon className={c}>
      <path d="M18 6 6 18M6 6l12 12" />
    </Icon>
  ),
  ban: (c?: string) => (
    <Icon className={c}>
      <circle cx="12" cy="12" r="9" />
      <path d="m5.5 5.5 13 13" />
    </Icon>
  ),
  plus: (c?: string) => (
    <Icon className={c}>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  ),
  trash: (c?: string) => (
    <Icon className={c}>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13" />
    </Icon>
  ),
  edit: (c?: string) => (
    <Icon className={c}>
      <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" />
    </Icon>
  ),
  dollar: (c?: string) => (
    <Icon className={c}>
      <path d="M12 2v20M17 6.5C16.2 5.4 14.3 4.8 12 4.8c-2.8 0-5 1.5-5 3.7 0 5 10 2.6 10 7.3 0 2.2-2.2 3.7-5 3.7-2.3 0-4.2-.7-5-1.8" />
    </Icon>
  ),
  // Click Ads More-sheet tile (owner order 2026-12-12): the same
  // play button in a rounded rectangle the old section had, same
  // feather outline style as the other icons.
  play: (c?: string) => (
    <Icon className={c}>
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="M10 9.3v5.4l4.8-2.7z" fill="currentColor" stroke="none" />
    </Icon>
  ),
};

// ------------------------------------------------------- payment logos

/**
 * Official logos of the built-in withdraw methods, bundled with the
 * app (sourced from the brands' public logo files — see DATA-PLAN).
 * Owner-added methods carry their own image link from Admin →
 * Withdraw Methods instead. Every method on the Withdraw page shows
 * its logo next to its name (owner order 2026-11-21).
 */
export const METHOD_LOGOS: Record<string, string> = {
  easypaisa: easypaisaLogo,
  jazzcash: jazzcashLogo,
  paypal: paypalLogo,
  binance: binanceLogo,
  wise: wiseLogo,
  payoneer: payoneerLogo,
  upi: upiLogo,
  bank: bankLogo,
  bank_ach: bankLogo,
};

/**
 * Responsive srcset for remote images whose CDN can resize (retest
 * #14): list cards used to download the supplier's original file
 * (e.g. a 512px game icon shown at 144px). Only URL shapes with a
 * known resize parameter are rewritten — Google image CDN
 * (=w512-h512 / =s96), flagcdn (/w40/) and ?w= query CDNs; anything
 * else returns undefined and the original src loads as before.
 */
export function responsiveSrcSet(
  src: string,
  widths: number[] = [96, 192, 384, 512],
): string | undefined {
  const google = src.match(
    /^(https:\/\/[^/]*googleusercontent\.com\/[^=]+)=(.+)$/,
  );
  if (google) {
    const base = google[1] ?? "";
    const params = google[2] ?? "";
    const wh = params.match(/^w(\d+)-h(\d+)(.*)$/);
    if (wh) {
      const ratio = Number(wh[2]) / Number(wh[1]);
      return widths
        .map((w) => `${base}=w${w}-h${Math.round(w * ratio)}${wh[3]} ${w}w`)
        .join(", ");
    }
    const s = params.match(/^s(\d+)(.*)$/);
    if (s) {
      return widths.map((w) => `${base}=s${w}${s[2]} ${w}w`).join(", ");
    }
    return undefined;
  }
  if (/^https:\/\/flagcdn\.com\/w\d+\//.test(src)) {
    return [40, 80, 160]
      .map((w) => `${src.replace(/\/w\d+\//, `/w${w}/`)} ${w}w`)
      .join(", ");
  }
  if (/[?&]w=\d+/.test(src)) {
    return widths
      .map((w) => `${src.replace(/([?&]w=)\d+/, `$1${w}`)} ${w}w`)
      .join(", ");
  }
  return undefined;
}

// Auto-srcset only when the original is clearly oversized for a list
// box, so small avatars (=s96) never get upsized by a default sizes.
function autoSrcSet(src: string): string | undefined {
  const big =
    /googleusercontent\.com\/[^=]+=w(\d+)-h\d+/.exec(src)?.[1] ??
    /[?&]w=(\d+)/.exec(src)?.[1];
  if (big && Number(big) >= 384) return responsiveSrcSet(src);
  if (/^https:\/\/flagcdn\.com\//.test(src)) return responsiveSrcSet(src);
  return undefined;
}

/**
 * Image with a clean fallback (fresh audit #11): a dead partner,
 * game, avatar or logo URL used to show the browser broken-image
 * icon. On error (or an empty src) this renders a warm placeholder
 * in the SAME box (same className, so size/shape/layout are
 * unchanged) with the first letter of the alt/fallback text.
 * Changing src retries automatically.
 */
export function SafeImage({
  src,
  alt = "",
  className,
  fallbackText,
  fallbackIcon,
  onError,
  ...rest
}: ImgHTMLAttributes<HTMLImageElement> & { fallbackText?: string; fallbackIcon?: boolean }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const srcText = typeof src === "string" ? src : "";
  if (!srcText || failedSrc === srcText) {
    const label = (fallbackText ?? alt).trim();
    return (
      <span
        role={alt ? "img" : undefined}
        aria-label={alt || undefined}
        aria-hidden={alt ? undefined : true}
        className={`safe-image-fallback ${className ?? ""}`}
      >
        {fallbackIcon ? Icons.game("h-1/2 w-1/2 max-h-16 max-w-16") : label.charAt(0).toUpperCase()}
      </span>
    );
  }
  const derivedSrcSet = rest.srcSet ?? autoSrcSet(srcText);
  return (
    <img
      src={srcText}
      alt={alt}
      className={className}
      loading="lazy"
      decoding="async"
      {...rest}
      srcSet={derivedSrcSet}
      sizes={derivedSrcSet ? (rest.sizes ?? "320px") : rest.sizes}
      onError={(e) => {
        setFailedSrc(srcText);
        onError?.(e);
      }}
    />
  );
}

export function MethodLogo({
  methodId,
  imageUrl,
  label,
}: {
  methodId: string;
  imageUrl?: string | null;
  label: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = METHOD_LOGOS[methodId] ?? imageUrl ?? null;
  if (!src || failed) return null;
  return (
    // Owner 2026-12-19: peeche white box nahi — Airtm jaisa sirf
    // logo. Built-in logos transparent hain; custom (Admin) logos
    // bhi bina box ke. Dark mode mein kaale logo parhne ke liye
    // sirf wahan halka pill rehta hai.
    <span className="method-logo flex h-9 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg dark:bg-white/90 dark:px-1.5">
      <img
        src={src}
        alt={`${label} logo`}
        className={`${methodId === "bank" || methodId === "bank_ach" ? "max-h-9" : "max-h-7"} w-auto max-w-full object-contain mix-blend-multiply dark:mix-blend-normal`}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    </span>
  );
}

// Skip-link (retest #4): first Tab stop on public/dashboard pages,
// visible only on keyboard focus, jumps focus to <main
// id="main-content">. Hash routing owns location.hash, so the click
// is intercepted — the hash (and route) never changes.
export function SkipLink({ label }: { label: string }) {
  return (
    <a
      href="#main-content"
      onClick={(e) => {
        e.preventDefault();
        document.getElementById("main-content")?.focus();
      }}
      className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-[var(--brand)] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
    >
      {label}
    </a>
  );
}

// Password show/hide eye (retest #6): same input look, eye button
// inside the right edge; aria-pressed + label announce the state.
export function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const [show, setShow] = useState(false);
  const { className = "", ...rest } = props;
  return (
    <span className="relative block">
      <input {...rest} type={show ? "text" : "password"} className={`${className} pr-11`} />
      <button
        type="button"
        aria-pressed={show}
        aria-label={show ? "Hide password" : "Show password"}
        onClick={() => setShow((v) => !v)}
        className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-[var(--dim)] transition hover:text-[var(--text)]"
      >
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {!show && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </span>
  );
}
