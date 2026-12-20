// Per-user display currency (owner order 2026-12-02).
//
// Rules the owner set (mirrors the Language option, 2026-11-30):
// - Every account opens in USD. In Profile, below the Language row,
//   a Currency row offers exactly TWO options at most: USD always,
//   plus the main currency of the user's account country — the LOCKED
//   signup-IP country (users.countryCode). If that country's currency
//   IS USD (USA, …) there is only the USD option.
// - Each option carries its country's FLAG, following the chosen
//   currency: USD -> US flag, PKR -> Pakistan flag, INR -> India
//   flag, and so on (owner correction 2026-12-02). The flag for the
//   country's currency is the user's stored flagEmoji — the SAME value
//   the Profile Country row shows — falling back to the map flag
//   below when the row has none stored. USD always uses the US flag.
// - The choice is saved per user (users.currency) and persists across
//   devices and sessions. Sign-in page and Admin stay in USD — only
//   the signed-in user's own views convert.
// - Amounts are STORED in USD cents and never change; only the
//   DISPLAY converts (client fmt() in lib.tsx). The $5 minimum
//   withdraw stays $5 in value; a withdraw amount entered in another
//   currency is converted back to USD cents before it is sent.
//   Payout accounting stays in USD everywhere server-side.
// - Rates come live from ExchangeRate-API's free endpoint
//   (https://open.er-api.com/v6/latest/USD, base USD) and are cached
//   in the settings table for 12h; when the fetch fails (offline,
//   blocked, bad response) the static snapshot below — taken
//   2026-12-02 00:02 UTC from that same endpoint — is used instead,
//   so conversion never breaks. Rates are NEVER invented.
// - Rounding: Intl.NumberFormat with style "currency" decides the
//   decimals per currency, so zero-decimal currencies (JPY, KRW, …)
//   correctly show 0 decimals and the rest show 2.
//
// Country -> its currency (ISO 4217). Covers EVERY country (ISO
// 3166-1 alpha-2). Territories with no currency of their own use
// the currency they actually spend (USD/EUR/AUD/…).
export const COUNTRY_MAIN_CURRENCY: Record<string, string> = {
  AD: "EUR", AE: "AED", AF: "AFN", AG: "XCD", AI: "XCD", AL: "ALL", AM: "AMD", AO: "AOA",
  AQ: "USD", AR: "ARS", AS: "USD", AT: "EUR", AU: "AUD", AW: "AWG", AX: "EUR", AZ: "AZN",
  BA: "BAM", BB: "BBD", BD: "BDT", BE: "EUR", BF: "XOF", BG: "BGN", BH: "BHD", BI: "BIF",
  BJ: "XOF", BL: "EUR", BM: "BMD", BN: "BND", BO: "BOB", BQ: "USD", BR: "BRL", BS: "BSD",
  BT: "BTN", BV: "NOK", BW: "BWP", BY: "BYN", BZ: "BZD", CA: "CAD", CC: "AUD", CD: "CDF",
  CF: "XAF", CG: "XAF", CH: "CHF", CI: "XOF", CK: "NZD", CL: "CLP", CM: "XAF", CN: "CNY",
  CO: "COP", CR: "CRC", CU: "CUP", CV: "CVE", CW: "ANG", CX: "AUD", CY: "EUR", CZ: "CZK",
  DE: "EUR", DJ: "DJF", DK: "DKK", DM: "XCD", DO: "DOP", DZ: "DZD", EC: "USD", EE: "EUR",
  EG: "EGP", EH: "MAD", ER: "ERN", ES: "EUR", ET: "ETB", FI: "EUR", FJ: "FJD", FK: "FKP",
  FM: "USD", FO: "DKK", FR: "EUR", GA: "XAF", GB: "GBP", GD: "XCD", GE: "GEL", GF: "EUR",
  GG: "GBP", GH: "GHS", GI: "GIP", GL: "DKK", GM: "GMD", GN: "GNF", GP: "EUR", GQ: "XAF",
  GR: "EUR", GS: "GBP", GT: "GTQ", GU: "USD", GW: "XOF", GY: "GYD", HK: "HKD", HM: "AUD",
  HN: "HNL", HR: "EUR", HT: "HTG", HU: "HUF", ID: "IDR", IE: "EUR", IL: "ILS", IM: "GBP",
  IN: "INR", IO: "USD", IQ: "IQD", IR: "IRR", IS: "ISK", IT: "EUR", JE: "GBP", JM: "JMD",
  JO: "JOD", JP: "JPY", KE: "KES", KG: "KGS", KH: "KHR", KI: "AUD", KM: "KMF", KN: "XCD",
  KP: "KPW", KR: "KRW", KW: "KWD", KY: "KYD", KZ: "KZT", LA: "LAK", LB: "LBP", LC: "XCD",
  LI: "CHF", LK: "LKR", LR: "LRD", LS: "LSL", LT: "EUR", LU: "EUR", LV: "EUR", LY: "LYD",
  MA: "MAD", MC: "EUR", MD: "MDL", ME: "EUR", MF: "EUR", MG: "MGA", MH: "USD", MK: "MKD",
  ML: "XOF", MM: "MMK", MN: "MNT", MO: "MOP", MP: "USD", MQ: "EUR", MR: "MRU", MS: "XCD",
  MT: "EUR", MU: "MUR", MV: "MVR", MW: "MWK", MX: "MXN", MY: "MYR", MZ: "MZN", NA: "NAD",
  NC: "XPF", NE: "XOF", NF: "AUD", NG: "NGN", NI: "NIO", NL: "EUR", NO: "NOK", NP: "NPR",
  NR: "AUD", NU: "NZD", NZ: "NZD", OM: "OMR", PA: "PAB", PE: "PEN", PF: "XPF", PG: "PGK",
  PH: "PHP", PK: "PKR", PL: "PLN", PM: "EUR", PN: "NZD", PR: "USD", PS: "ILS", PT: "EUR",
  PW: "USD", PY: "PYG", QA: "QAR", RE: "EUR", RO: "RON", RS: "RSD", RU: "RUB", RW: "RWF",
  SA: "SAR", SB: "SBD", SC: "SCR", SD: "SDG", SE: "SEK", SG: "SGD", SH: "SHP", SI: "EUR",
  SJ: "NOK", SK: "EUR", SL: "SLE", SM: "EUR", SN: "XOF", SO: "SOS", SR: "SRD", SS: "SSP",
  ST: "STN", SV: "USD", SX: "ANG", SY: "SYP", SZ: "SZL", TC: "USD", TD: "XAF", TF: "EUR",
  TG: "XOF", TH: "THB", TJ: "TJS", TK: "NZD", TL: "USD", TM: "TMT", TN: "TND", TO: "TOP",
  TR: "TRY", TT: "TTD", TV: "AUD", TW: "TWD", TZ: "TZS", UA: "UAH", UG: "UGX", UM: "USD", US: "USD",
  UY: "UYU", UZ: "UZS", VA: "EUR", VC: "XCD", VE: "VES", VG: "USD", VI: "USD", VN: "VND",
  VU: "VUV", WF: "XPF", WS: "WST", YE: "YER", YT: "EUR", ZA: "ZAR", ZM: "ZMW", ZW: "ZWL",
};

// Fallback flag per currency (used only when the user row has no
// stored flagEmoji). The live flag for the country's currency is the
// user's own stored flagEmoji — see currencyOptionsForUser.
export const CURRENCY_FLAG: Record<string, string> = {
  AED: "🇦🇪", AFN: "🇦🇫", ALL: "🇦🇱", AMD: "🇦🇲", ANG: "🇨🇼", AOA: "🇦🇴",
  ARS: "🇦🇷", AUD: "🇦🇺", AWG: "🇦🇼", AZN: "🇦🇿", BAM: "🇧🇦", BBD: "🇧🇧",
  BDT: "🇧🇩", BGN: "🇧🇬", BHD: "🇧🇭", BIF: "🇧🇮", BMD: "🇧🇲", BND: "🇧🇳",
  BOB: "🇧🇴", BRL: "🇧🇷", BSD: "🇧🇸", BTN: "🇧🇹", BWP: "🇧🇼", BYN: "🇧🇾",
  BZD: "🇧🇿", CAD: "🇨🇦", CDF: "🇨🇩", CHF: "🇨🇭", CLP: "🇨🇱", CNY: "🇨🇳",
  COP: "🇨🇴", CRC: "🇨🇷", CUP: "🇨🇺", CVE: "🇨🇻", CZK: "🇨🇿", DJF: "🇩🇯",
  DKK: "🇩🇰", DOP: "🇩🇴", DZD: "🇩🇿", EGP: "🇪🇬", ERN: "🇪🇷", ETB: "🇪🇹",
  EUR: "🇦🇩", FJD: "🇫🇯", FKP: "🇫🇰", GBP: "🇬🇧", GEL: "🇬🇪", GHS: "🇬🇭",
  GIP: "🇬🇮", GMD: "🇬🇲", GNF: "🇬🇳", GTQ: "🇬🇹", GYD: "🇬🇾", HKD: "🇭🇰",
  HNL: "🇭🇳", HTG: "🇭🇹", HUF: "🇭🇺", IDR: "🇮🇩", ILS: "🇮🇱", INR: "🇮🇳",
  IQD: "🇮🇶", IRR: "🇮🇷", ISK: "🇮🇸", JMD: "🇯🇲", JOD: "🇯🇴", JPY: "🇯🇵",
  KES: "🇰🇪", KGS: "🇰🇬", KHR: "🇰🇭", KMF: "🇰🇲", KPW: "🇰🇵", KRW: "🇰🇷",
  KWD: "🇰🇼", KYD: "🇰🇾", KZT: "🇰🇿", LAK: "🇱🇦", LBP: "🇱🇧", LKR: "🇱🇰",
  LRD: "🇱🇷", LSL: "🇱🇸", LYD: "🇱🇾", MAD: "🇪🇭", MDL: "🇲🇩", MGA: "🇲🇬",
  MKD: "🇲🇰", MMK: "🇲🇲", MNT: "🇲🇳", MOP: "🇲🇴", MRU: "🇲🇷", MUR: "🇲🇺",
  MVR: "🇲🇻", MWK: "🇲🇼", MXN: "🇲🇽", MYR: "🇲🇾", MZN: "🇲🇿", NAD: "🇳🇦",
  NGN: "🇳🇬", NIO: "🇳🇮", NOK: "🇧🇻", NPR: "🇳🇵", NZD: "🇨🇰", OMR: "🇴🇲",
  PAB: "🇵🇦", PEN: "🇵🇪", PGK: "🇵🇬", PHP: "🇵🇭", PKR: "🇵🇰", PLN: "🇵🇱",
  PYG: "🇵🇾", QAR: "🇶🇦", RON: "🇷🇴", RSD: "🇷🇸", RUB: "🇷🇺", RWF: "🇷🇼",
  SAR: "🇸🇦", SBD: "🇸🇧", SCR: "🇸🇨", SDG: "🇸🇩", SEK: "🇸🇪", SGD: "🇸🇬",
  SHP: "🇸🇭", SLE: "🇸🇱", SOS: "🇸🇴", SRD: "🇸🇷", SSP: "🇸🇸", STN: "🇸🇹",
  SYP: "🇸🇾", SZL: "🇸🇿", THB: "🇹🇭", TJS: "🇹🇯", TMT: "🇹🇲", TND: "🇹🇳",
  TOP: "🇹🇴", TRY: "🇹🇷", TTD: "🇹🇹", TWD: "🇹🇼", TZS: "🇹🇿", UAH: "🇺🇦",
  UGX: "🇺🇬", USD: "🇦🇶", UYU: "🇺🇾", UZS: "🇺🇿", VES: "🇻🇪", VND: "🇻🇳",
  VUV: "🇻🇺", WST: "🇼🇸", XAF: "🇨🇫", XCD: "🇦🇬", XOF: "🇧🇫", XPF: "🇳🇨",
  YER: "🇾🇪", ZAR: "🇿🇦", ZMW: "🇿🇲", ZWL: "🇿🇼",
};

/** A stored currency value is only trusted when it is a real ISO
 *  4217 code we know. Anything else reads back as USD. */
export function normalizeCurrency(code: string | null | undefined): string {
  if (!code) return "USD";
  const c = code.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) && (c === "USD" || Object.values(COUNTRY_MAIN_CURRENCY).includes(c))
    ? c
    : "USD";
}

/** The country's currency ("USD" when unknown / missing country). */
export function currencyForCountry(
  countryCode: string | null | undefined,
): string {
  if (!countryCode) return "USD";
  return COUNTRY_MAIN_CURRENCY[countryCode.toUpperCase()] ?? "USD";
}

/** Display name for a currency code ("Pakistani Rupee", …) in the
 *  user's chosen language (fix 29) — Intl names it in that language
 *  so the Currency row is not English inside a translated page.
 *  Roman Urdu keeps Latin letters (en-PK), never Urdu script. */
export function currencyName(code: string, lang = "en"): string {
  const locale = lang === "ur-Latn" ? "en-PK" : lang;
  try {
    const name = new Intl.DisplayNames([locale], { type: "currency" }).of(code);
    if (name && name !== code) return name;
  } catch {
    /* fall through */
  }
  try {
    const name = new Intl.DisplayNames(["en"], { type: "currency" }).of(code);
    if (name) return name;
  } catch {
    /* fall through */
  }
  return code;
}

export type CurrencyOption = { code: string; name: string; flag: string };

/** The dropdown options for one user: USD always (US flag), plus the
 *  account country's currency when it is not USD — with that
 *  country's flag (the user's stored flagEmoji, same value the
 *  Profile Country row shows). A US user therefore sees USD only. */
export function currencyOptionsForUser(
  countryCode: string | null | undefined,
  flagEmoji: string | null | undefined,
  lang = "en",
): CurrencyOption[] {
  const options: CurrencyOption[] = [
    { code: "USD", name: currencyName("USD", lang), flag: "🇺🇸" },
  ];
  const second = currencyForCountry(countryCode);
  if (second !== "USD") {
    options.push({
      code: second,
      name: currencyName(second, lang),
      flag: flagEmoji ?? CURRENCY_FLAG[second] ?? "🌐",
    });
  }
  return options;
}

/** The currencies one user may pick: USD always, plus the account
 *  country's currency. Used to validate setCurrency — anything else
 *  is rejected. */
export function allowedCurrenciesForCountry(
  countryCode: string | null | undefined,
): string[] {
  const second = currencyForCountry(countryCode);
  return second === "USD" ? ["USD"] : ["USD", second];
}

// Static fallback rates (per 1 USD), taken 2026-12-02 00:02 UTC from
// the same live endpoint above (ExchangeRate-API free,
// https://open.er-api.com/v6/latest/USD). Used ONLY when the live
// fetch fails, so conversion never breaks offline. PKR 276.75 and
// INR 92.59 at snapshot time. GBP (missing in the snapshot dump)
// uses 0.767412 — the same snapshot value as its pegged FKP/GIP/SHP;
// KPW uses the 900 mid-market rate. Tuvalu (TV) spends AUD.
export const FALLBACK_RATES: Record<string, number> = {"AED":3.6725,"AFN":66.860331,"ALL":82.27726,"AMD":360.003759,"ANG":1.79,"AOA":930.141076,"ARS":1619.2463,"AUD":1.508735,"AWG":1.79,"AZN":1.700958,"BAM":1.798084,"BBD":2,"BDT":125.670408,"BGN":1.798084,"BHD":0.376,"BIF":3009.554097,"BMD":1,"BND":1.291886,"BOB":11.910393,"BRL":5.566386,"BSD":1,"BTN":92.597883,"BWP":14.579481,"BYN":3.006458,"BZD":2,"CAD":1.426232,"CDF":2274.781974,"CHF":0.845483,"CLP":1035.636781,"CNY":6.677358,"COP":3511.605373,"CRC":444.019116,"CUP":24,"CVE":101.371667,"CZK":22.390126,"DJF":177.721,"DKK":6.852968,"DOP":60.522289,"DZD":137.623213,"EGP":54.078397,"ERN":15,"ETB":161.674076,"EUR":0.919351,"FJD":2.299185,"FKP":0.767412,"GEL":2.590066,"GHS":11.913538,"GBP":0.767412,"GIP":0.767412,"GMD":74.807612,"GNF":8855.18397,"GTQ":7.653669,"GYD":209.162662,"HKD":7.838694,"HNL":26.915914,"HRK":6.926811,"HTG":131.178381,"HUF":338.99227,"IDR":18359.474467,"ILS":3.250861,"IMP":0.767412,"INR":92.593225,"IQD":1515.411233,"IRR":1863813.819082,"ISK":125.833589,"JEP":0.767412,"JMD":158.208448,"JOD":0.709,"JPY":160.36042,"KES":130.166041,"KGS":87.46425,"KHR":4067.825502,"KMF":452.288496,"KRW":1327.176888,"KPW":900,"KWD":0.309457,"KYD":0.833333,"KZT":454.057844,"LAK":22445.288954,"LBP":89500,"LKR":332.751125,"LRD":164.035336,"LSL":17.401984,"LYD":6.480163,"MAD":10.072848,"MDL":18.4557,"MGA":4602.813552,"MKD":56.02582,"MMK":2102.450259,"MNT":3590.544573,"MOP":8.073756,"MRU":40.765495,"MUR":47.126097,"MVR":15.446516,"MWK":1744.735711,"MXN":19.645526,"MYR":4.132666,"MZN":63.714824,"NAD":17.401984,"NGN":1366.701409,"NIO":36.837454,"NOK":9.81403,"NPR":148.156612,"NZD":1.844156,"OMR":0.384497,"PAB":1,"PEN":3.478704,"PGK":4.555742,"PHP":63.865069,"PKR":276.750176,"PLN":4.084623,"PYG":6384.997412,"QAR":3.64,"RON":4.902216,"RSD":107.856972,"RUB":82.781655,"RWF":1482.434338,"SAR":3.75,"SBD":8.056859,"SCR":14.0986,"SDG":449.133784,"SEK":10.297565,"SGD":1.2919,"SHP":0.767412,"SLE":22.966494,"SLL":22966.494237,"SOS":571.427925,"SRD":37.421435,"SSP":6100.884332,"STN":22.523973,"SYP":121.778272,"SZL":17.401984,"THB":33.896646,"TJS":9.289759,"TMT":3.499971,"TND":3.074352,"TOP":2.430985,"TRY":50.838001,"TTD":6.755285,"TWD":32.903759,"TZS":2679.955766,"UAH":45.155332,"UGX":4192.801514,"USD":1,"UYU":40.73759,"UZS":11987.899916,"VES":932.0864,"VND":25971.157624,"VUV":121.865417,"WST":2.805705,"XAF":603.051328,"XCD":2.7,"XOF":603.051328,"XPF":109.707376,"YER":236.736572,"ZAR":17.402059,"ZMW":20.968134,"ZWL":26.589};

/** Rate for one currency from a rates map (per 1 USD). Unknown code
 *  or a bad rate reads as 1 — amounts never vanish or explode. */
export function rateForCurrency(
  rates: Record<string, number> | null | undefined,
  code: string,
): number {
  if (code === "USD") return 1;
  const r = rates?.[code.toUpperCase()];
  if (typeof r === "number" && Number.isFinite(r) && r > 0) return r;
  // Fix 23 (2026-12-20): live map mein rate na ho to 1 nahi —
  // snapshot wala asal rate, warna $5 sirf "5" dikhta tha.
  const f = FALLBACK_RATES[code.toUpperCase()];
  return typeof f === "number" && Number.isFinite(f) && f > 0 ? f : 1;
}
