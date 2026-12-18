// Automated money-path guards (owner approved 2026-12-18 #31).
// Run: bun test tests/
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  clickAdAwaySatisfied,
  containsChatLink,
  nameChangesLeftInWindow,
  sessionIdleExpired,
} from "../server/src/policy";
import { ADMIN_SEARCH_ENTRIES } from "../client/src/adminSearch";

const DAY = 24 * 60 * 60 * 1000;

describe("session idle logout (#4)", () => {
  test("active within a month stays, idle over a month ends", () => {
    const now = 1_800_000_000_000;
    expect(sessionIdleExpired(now - 29 * DAY, now)).toBe(false);
    expect(sessionIdleExpired(now - 31 * DAY, now)).toBe(true);
  });
});

describe("username 3 per year (#29)", () => {
  test("window resets after a year", () => {
    const now = 1_800_000_000_000;
    expect(nameChangesLeftInWindow(3, now - 10 * DAY, now)).toBe(0);
    expect(nameChangesLeftInWindow(3, now - 366 * DAY, now)).toBe(3);
    expect(nameChangesLeftInWindow(0, null, now)).toBe(3);
    expect(nameChangesLeftInWindow(1, now - DAY, now)).toBe(2);
  });
});

describe("live chat links blocked (#27)", () => {
  test("urls and bare domains blocked, plain message allowed", () => {
    expect(containsChatLink("visit https://scam.example")).toBe(true);
    expect(containsChatLink("www.free-money.com")).toBe(true);
    expect(containsChatLink("t.me/freecoins")).toBe(true);
    expect(containsChatLink("example.com")).toBe(true);
    expect(containsChatLink("hello. how are you? paisa mila")).toBe(false);
    expect(containsChatLink("mera withdraw aa gaya, shukriya")).toBe(false);
  });
});

describe("click ads server-timed away (#19)", () => {
  test("needs full server-timed 10 seconds", () => {
    const now = 1_800_000_000_000;
    expect(clickAdAwaySatisfied(null, now)).toBe(false);
    expect(clickAdAwaySatisfied(now - 9_999, now)).toBe(false);
    expect(clickAdAwaySatisfied(now - 10_000, now)).toBe(true);
  });
});

describe("admin search coverage (#32)", () => {
  const admin = ["Admin.tsx", "PromoterPanelsAdmin.tsx"]
    .map((f) => readFileSync(`client/src/${f}`, "utf8"))
    .join("\n");
  test("every Admin tab has a search entry", () => {
    const typeLine = admin.match(/type AdminTab = ([^;]+);/)?.[1] ?? "";
    const tabs = [...typeLine.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(tabs.length).toBeGreaterThan(10);
    for (const tab of tabs)
      expect(
        ADMIN_SEARCH_ENTRIES.some((e) => e.tab === tab),
        `tab ${tab} missing from admin search`,
      ).toBe(true);
  });
  test("every search anchor exists in Admin.tsx", () => {
    for (const e of ADMIN_SEARCH_ENTRIES) {
      if (!e.anchor) continue;
      expect(
        admin.includes(`id="${e.anchor}"`) || admin.includes(`id={'${e.anchor}'}`) || admin.includes(`"${e.anchor}"`),
        `anchor ${e.anchor} (${e.label}) not found`,
      ).toBe(true);
    }
  });
});

describe("section change scrolls to top (owner bug)", () => {
  test("dashboard resets scroll on tab change", () => {
    const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
    expect(dash).toContain("firstTabRender");
    expect(dash).toContain("scroller.scrollTop = 0");
  });
});

import { languageOptionsForUser } from "../server/src/languages";
import { normalizePreLoginLang, tp } from "../client/src/preLoginI18n";
describe("pre-login language (2026-12-18)", () => {
  test("English plus IP-country language only", () => {
    expect(languageOptionsForUser("PK", null).map((o) => o.code)).toEqual(["en", "ur-Latn"]);
    expect(languageOptionsForUser("BD", null).map((o) => o.code)).toEqual(["en", "bn"]);
    expect(languageOptionsForUser("US", null).map((o) => o.code)).toEqual(["en"]);
    expect(languageOptionsForUser("DE", null).map((o) => o.code)).toEqual(["en", "de"]);
    expect(normalizePreLoginLang("xx")).toBe("en");
    expect(tp("ur-Latn", "Start earning now")).not.toBe("Start earning now");
    expect(tp("en", "Start earning now")).toBe("Start earning now");
  });
});
import { COUNTRY_MAIN_LANGUAGE, SUPPORTED_LANGUAGES, languageForCountry } from "../server/src/languages";
describe("all countries language (2026-12-18)", () => {
  // Complete ISO 3166-1 alpha-2 officially assigned list — 249 codes
  // (owner order: "249 karo, ek country nahi chhootni").
  const ISO_3166_ALPHA2 =
    "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
      " ",
    );
  test("exactly 249 codes, no missing, no extra vs ISO list", () => {
    expect(ISO_3166_ALPHA2.length).toBe(249);
    expect(new Set(ISO_3166_ALPHA2).size).toBe(249);
    const countries = Object.keys(COUNTRY_MAIN_LANGUAGE);
    expect(countries.length).toBe(249);
    expect([...countries].sort()).toEqual([...ISO_3166_ALPHA2].sort());
  });
  test("every mapped country resolves to a supported language, English first", () => {
    for (const cc of ISO_3166_ALPHA2) {
      expect(SUPPORTED_LANGUAGES).toContain(COUNTRY_MAIN_LANGUAGE[cc]);
      expect(SUPPORTED_LANGUAGES).toContain(languageForCountry(cc));
      const opts = languageOptionsForUser(cc, null);
      expect(opts[0]?.code).toBe("en");
      expect(opts.length).toBe(languageForCountry(cc) === "en" ? 1 : 2);
    }
    expect(languageForCountry("PK")).toBe("ur-Latn");
    expect(languageForCountry("CN")).toBe("zh");
    expect(languageForCountry("JP")).toBe("ja");
    expect(languageForCountry("DE")).toBe("de");
    expect(languageForCountry("US")).toBe("en");
    expect(languageForCountry("GB")).toBe("en");
    expect(languageOptionsForUser("CN", null)[1]?.code).toBe("zh");
    expect(languageOptionsForUser("JP", null)[1]?.code).toBe("ja");
    expect(languageOptionsForUser("DE", null)[1]?.code).toBe("de");
  });
});
describe("orange contrast (#14)", () => {
  test("brand orange with white text is at least 4.5:1", () => {
    const css = readFileSync("client/src/theme.css", "utf8");
    const hex = css.match(/--brand:\s*(#[0-9a-f]{6})/i)?.[1] ?? "";
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    const lum = 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    expect(1.05 / (lum + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
