// Per-user app language (owner order 2026-11-30 — reverses the
// 2026-11-28 cancellation of the language option).
//
// Rules the owner set:
// - The website ALWAYS opens in English for everyone, any country.
//   Sign-in/login pages stay English.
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
// The country → main-language map covers EVERY country (ISO 3166-1
// alpha-2). Only languages with a client dictionary are ever offered
// (SUPPORTED_LANGUAGES) — a country whose main language has no
// dictionary yet gets English only, and adding a language later is
// one dictionary in client/src/i18n.ts + one entry in
// SUPPORTED_LANGUAGES below. The map itself never needs to change
// for a new language.
//
// Flags: the Language dropdown shows each option's country flag next
// to its name (English → US flag, second language → the user's own
// country flag). The flag for the second option comes from the user's
// stored flagEmoji — the SAME value the Profile Country row shows —
// so the two flags always match. LANGUAGE_FLAG below is only the
// fallback when a user row has no stored flag.

export const SUPPORTED_LANGUAGES = [
  "en",
  "ur-Latn",
  "hi",
  "ne",
  "bn",
] as const;

export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number];

// Fallback flag per supported language (used only when the user row
// has no stored flagEmoji). The live flag for the second option is
// the user's own stored flagEmoji — see languageOptionsForUser.
export const LANGUAGE_FLAG: Record<LanguageCode, string> = {
  en: "🇺🇸",
  "ur-Latn": "🇵🇰",
  hi: "🇮🇳",
  ne: "🇳🇵",
  bn: "🇧🇩",
};

// Country → its main language. "en" = English is the main language
// (USA, UK, …) or no single main language applies. Roman Urdu is
// "ur-Latn" (Latin letters — never Urdu script). Values that are not
// in SUPPORTED_LANGUAGES are real main languages without a client
// dictionary yet — those countries get English only until their
// dictionary ships.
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
  // Territories / other
  HK: "zh", MO: "zh", PR: "es", GL: "kl", FO: "fo", GI: "en", AX: "sv",
  GG: "en", JE: "en", IM: "en",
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
