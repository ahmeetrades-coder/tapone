// Per-user app language (owner order 2026-11-30 — reverses the
// 2026-11-28 cancellation of the language option).
//
// Rules the owner set:
// - The website ALWAYS opens in English for everyone, any country.
// - Sign-in/login pages have a pre-login language picker (owner
//   order 2026-12-18): English first, plus ONE more option — the
//   main language of the visitor's IP country, shown with that
//   country's flag. English-main country → English only.
// - In Profile, the Language dropdown shows English (US flag) pre-
//   selected, plus ONE more option: the main language of the user's
//   account country — the LOCKED signup-IP country (users.countryCode).
//   If that country's main language is English (USA, UK, …) there is
//   NO second option, only English.
// - Selecting the second language translates the whole signed-in app
//   UI into that language. Roman Urdu is Urdu written in LATIN
//   letters — never Urdu script anywhere.
// - The choice is saved per user (users.language) and persists across
//   devices and sessions. Currency stays dollars only.
//
// The country → main-language map covers ALL 249 ISO 3166-1
// alpha-2 countries/territories (owner order 2026-12-18: "249 karo,
// ek country nahi chhootni") — tests/money-paths.test.ts asserts
// the exact 249-code set, no missing, no extra. Territories use
// their parent/main language. Only languages with a client
// dictionary are ever offered (SUPPORTED_LANGUAGES); every map
// value is a supported language, and adding a language later is
// one dictionary in client/src/i18n.ts + one entry in
// SUPPORTED_LANGUAGES below.
//
// Flags: the Language dropdown shows each option's country flag next
// to its name (English → US flag, second language → the user's own
// country flag). The flag for the second option comes from the user's
// stored flagEmoji — the SAME value the Profile Country row shows —
// so the two flags always match. LANGUAGE_FLAG below is only the
// fallback when a user row has no stored flag.

export const SUPPORTED_LANGUAGES = [
  "en", "ur-Latn", "hi", "ne", "bn", "es", "ar", "fr", "pt", "zh", "de", "nl", "it", "fa", "ms", "ko", "el", "ro", "sv", "ru", "ja", "tr", "id", "vi", "th", "uk", "pl", "cs", "da", "fi", "hu", "no", "sk", "sl", "hr", "bs", "sr", "bg", "mk", "sq", "ca", "be", "et", "lv", "lt", "lb", "mt", "cnr", "is", "fo", "hy", "az", "ka", "kk", "ky", "tg", "tk", "uz", "mn", "he", "fil", "si", "dv", "dz", "km", "lo", "my", "am", "ti", "rn", "rw", "so", "sw", "mh", "na", "sm", "to", "bi", "kl",
] as const;

export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number];

// Fallback flag per supported language (used only when the user row
// has no stored flagEmoji). The live flag for the second option is
// the user's own stored flagEmoji — see languageOptionsForUser.
export const LANGUAGE_FLAG: Record<LanguageCode, string> = {
  "en": "🇺🇸",
  "ur-Latn": "🇵🇰",
  "hi": "🇮🇳",
  "ne": "🇳🇵",
  "bn": "🇧🇩",
  "es": "🇪🇸",
  "ar": "🇸🇦",
  "fr": "🇫🇷",
  "pt": "🇵🇹",
  "zh": "🇨🇳",
  "de": "🇩🇪",
  "nl": "🇳🇱",
  "it": "🇮🇹",
  "fa": "🇮🇷",
  "ms": "🇲🇾",
  "ko": "🇰🇷",
  "el": "🇬🇷",
  "ro": "🇷🇴",
  "sv": "🇸🇪",
  "ru": "🇷🇺",
  "ja": "🇯🇵",
  "tr": "🇹🇷",
  "id": "🇮🇩",
  "vi": "🇻🇳",
  "th": "🇹🇭",
  "uk": "🇺🇦",
  "pl": "🇵🇱",
  "cs": "🇨🇿",
  "da": "🇩🇰",
  "fi": "🇫🇮",
  "hu": "🇭🇺",
  "no": "🇳🇴",
  "sk": "🇸🇰",
  "sl": "🇸🇮",
  "hr": "🇭🇷",
  "bs": "🇧🇦",
  "sr": "🇷🇸",
  "bg": "🇧🇬",
  "mk": "🇲🇰",
  "sq": "🇦🇱",
  "ca": "🇦🇩",
  "be": "🇧🇾",
  "et": "🇪🇪",
  "lv": "🇱🇻",
  "lt": "🇱🇹",
  "lb": "🇱🇺",
  "mt": "🇲🇹",
  "cnr": "🇲🇪",
  "is": "🇮🇸",
  "fo": "🇫🇴",
  "hy": "🇦🇲",
  "az": "🇦🇿",
  "ka": "🇬🇪",
  "kk": "🇰🇿",
  "ky": "🇰🇬",
  "tg": "🇹🇯",
  "tk": "🇹🇲",
  "uz": "🇺🇿",
  "mn": "🇲🇳",
  "he": "🇮🇱",
  "fil": "🇵🇭",
  "si": "🇱🇰",
  "dv": "🇲🇻",
  "dz": "🇧🇹",
  "km": "🇰🇭",
  "lo": "🇱🇦",
  "my": "🇲🇲",
  "am": "🇪🇹",
  "ti": "🇪🇷",
  "rn": "🇧🇮",
  "rw": "🇷🇼",
  "so": "🇸🇴",
  "sw": "🇹🇿",
  "mh": "🇲🇭",
  "na": "🇳🇷",
  "sm": "🇼🇸",
  "to": "🇹🇴",
  "bi": "🇻🇺",
  "kl": "🇬🇱",
};

// Country → its main language, all 249 ISO 3166-1 alpha-2 codes.
// "en" = English is the main language (USA, UK, …) or no single
// main language applies. Territories use their parent/main
// language. Roman Urdu is "ur-Latn" (Latin letters — never Urdu
// script). Every value is in SUPPORTED_LANGUAGES (test-asserted).
export const COUNTRY_MAIN_LANGUAGE: Record<string, string> = {
  // Africa
  DZ: "ar", AO: "pt", BJ: "fr", BW: "en", BF: "fr", BI: "rn", CM: "fr",
  CV: "pt", CF: "fr", TD: "fr", KM: "ar", CG: "fr", CD: "fr", DJ: "fr",
  EG: "ar", GQ: "es", ER: "ti", SZ: "en", ET: "am", GA: "fr", GM: "en",
  GH: "en", GN: "fr", GW: "pt", CI: "fr", KE: "en", LS: "en", LR: "en",
  LY: "ar", MG: "fr", MW: "en", ML: "fr", MR: "ar", MU: "en", MA: "ar",
  MZ: "pt", NA: "en", NE: "fr", NG: "en", RW: "rw", ST: "pt", SN: "fr",
  SC: "fr", SL: "en", SO: "so", ZA: "en", SS: "en", SD: "ar", TZ: "sw",
  TG: "fr", TN: "ar", UG: "en", ZM: "en", ZW: "en",
  // Asia
  AF: "fa", AM: "hy", AZ: "az", BH: "ar", BD: "bn", BT: "dz", BN: "ms",
  KH: "km", CN: "zh", GE: "ka", IN: "hi", ID: "id", IR: "fa", IQ: "ar",
  IL: "he", JP: "ja", JO: "ar", KZ: "kk", KW: "ar", KG: "ky", LA: "lo",
  LB: "ar", MY: "ms", MV: "dv", MN: "mn", MM: "my", NP: "ne", KP: "ko",
  OM: "ar", PK: "ur-Latn", PS: "ar", PH: "fil", QA: "ar", SA: "ar",
  SG: "en", KR: "ko", LK: "si", SY: "ar", TW: "zh", TJ: "tg", TH: "th",
  TL: "pt", TR: "tr", TM: "tk", AE: "ar", UZ: "uz", VN: "vi", YE: "ar",
  // Europe
  AL: "sq", AD: "ca", AT: "de", BY: "be", BE: "nl", BA: "bs", BG: "bg",
  HR: "hr", CY: "el", CZ: "cs", DK: "da", EE: "et", FI: "fi", FR: "fr",
  DE: "de", GR: "el", HU: "hu", IS: "is", IE: "en", IT: "it", LV: "lv",
  LI: "de", LT: "lt", LU: "lb", MT: "mt", MD: "ro", MC: "fr", ME: "cnr",
  NL: "nl", MK: "mk", NO: "no", PL: "pl", PT: "pt", RO: "ro", RU: "ru",
  SM: "it", RS: "sr", SK: "sk", SI: "sl", ES: "es", SE: "sv", CH: "de",
  UA: "uk", GB: "en", VA: "it",
  // North America
  AG: "en", BS: "en", BB: "en", BZ: "en", CA: "en", CR: "es", CU: "es",
  DM: "en", DO: "es", SV: "es", GD: "en", GT: "es", HT: "fr", HN: "es",
  JM: "en", MX: "es", NI: "es", PA: "es", KN: "en", LC: "en", VC: "en",
  TT: "en", US: "en",
  // South America
  AR: "es", BO: "es", BR: "pt", CL: "es", CO: "es", EC: "es", GY: "en",
  PY: "es", PE: "es", SR: "nl", UY: "es", VE: "es",
  // Oceania
  AU: "en", FJ: "en", KI: "en", MH: "mh", FM: "en", NR: "na", NZ: "en",
  PW: "en", PG: "en", WS: "sm", SB: "en", TO: "to", TV: "en", VU: "bi",
  // Territories / other (parent/main language)
  HK: "zh", MO: "zh", PR: "es", GL: "kl", FO: "fo", GI: "en", AX: "sv",
  GG: "en", JE: "en", IM: "en",
  AI: "en", AQ: "en", AS: "sm", AW: "nl", BL: "fr", BM: "en", BQ: "nl",
  BV: "no", CC: "en", CK: "en", CW: "nl", CX: "en", EH: "ar", FK: "en",
  GF: "fr", GP: "fr", GS: "en", GU: "en", HM: "en", IO: "en", KY: "en",
  MF: "fr", MP: "en", MQ: "fr", MS: "en", NC: "fr", NF: "en", NU: "en",
  PF: "fr", PM: "fr", PN: "en", RE: "fr", SH: "en", SJ: "no", SX: "nl",
  TC: "en", TF: "fr", TK: "en", UM: "en", VG: "en", VI: "en", WF: "fr",
  YT: "fr",
};

export function isSupportedLanguage(code: string): code is LanguageCode {
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(code);
}

/** A stored language value is only trusted when it has a dictionary. */
export function normalizeLanguage(code: string | null | undefined): LanguageCode {
  return code && isSupportedLanguage(code) ? code : "en";
}

/**
 * The country's main language, but only when a dictionary exists for
 * it — otherwise "en" (no second option). Unknown / missing country
 * is "en" too.
 */
export function languageForCountry(
  countryCode: string | null | undefined,
): LanguageCode {
  if (!countryCode) return "en";
  const main = COUNTRY_MAIN_LANGUAGE[countryCode.toUpperCase()];
  if (!main) return "en";
  return isSupportedLanguage(main) ? main : "en";
}

/** The dropdown options for one user: English always, plus the
 *  country's main language when it has a dictionary and is not
 *  English. Each option carries its country's flag: English → US
 *  flag; the second language → the user's stored flagEmoji (the SAME
 *  value the Profile Country row shows), falling back to the
 *  language's map flag when the row has none stored. */
export function languageOptionsForUser(
  countryCode: string | null | undefined,
  flagEmoji: string | null | undefined,
): Array<{ code: LanguageCode; flag: string }> {
  const options: Array<{ code: LanguageCode; flag: string }> = [
    { code: "en", flag: LANGUAGE_FLAG.en },
  ];
  const second = languageForCountry(countryCode);
  if (second !== "en") {
    options.push({
      code: second,
      flag: flagEmoji ?? LANGUAGE_FLAG[second],
    });
  }
  return options;
}

/** The languages one user may pick: English always, plus the
 *  country's main language when it has a dictionary. Used to
 *  validate setLanguage — anything else is rejected. */
export function allowedLanguagesForCountry(
  countryCode: string | null | undefined,
): LanguageCode[] {
  const second = languageForCountry(countryCode);
  return second === "en" ? ["en"] : ["en", second];
}

/** Country name in the user's chosen language (fix 29), for the
 *  Profile Country row. Computed server-side from the locked
 *  country code so the code itself still never reaches the client.
 *  Roman Urdu keeps Latin letters (en-PK), never Urdu script.
 *  Null when Intl has no name — caller keeps the stored name. */
export function countryNameInLanguage(
  countryCode: string | null | undefined,
  lang: string,
): string | null {
  if (!countryCode) return null;
  const locale = lang === "ur-Latn" ? "en-PK" : lang;
  try {
    const name = new Intl.DisplayNames([locale], { type: "region" }).of(
      countryCode.toUpperCase(),
    );
    return name && name !== countryCode.toUpperCase() ? name : null;
  } catch {
    return null;
  }
}
