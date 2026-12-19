// Pre-login full language + currency (owner orders 2026-12-18):
// whole signup/login page in chosen language, amounts converted.
import { describe, expect, test } from "bun:test";
import { PRELOGIN_KEYS } from "../client/src/preLoginKeys";
import { loadPreLoginFull, PRELOGIN_FULL_LANGS } from "../client/src/preLoginFull/index";
import { fmtPreMoney } from "../client/src/App";

// Proper names / identical-by-nature strings allowed to match English.
const ALLOWED_IDENTICAL = new Set(["FAQ", "Email", "Username", "Forum", "Info", "Mobile", "6. Cookies"]);

describe("pre-login language parity", () => {
  test("78 languages, every key present, translated, placeholders kept", async () => {
    expect(PRELOGIN_FULL_LANGS.length).toBe(78);
    expect(PRELOGIN_KEYS.length).toBeGreaterThan(200);
    for (const lang of PRELOGIN_FULL_LANGS) {
      const dict = await loadPreLoginFull(lang);
      expect(dict, lang).not.toBeNull();
      expect(Object.keys(dict!).sort(), lang).toEqual([...PRELOGIN_KEYS].sort());
      for (const key of PRELOGIN_KEYS) {
        const value = dict![key]!;
        expect(value.trim().length, `${lang}: ${key}`).toBeGreaterThan(0);
        if (key.includes("{0}")) expect(value, `${lang}: ${key}`).toContain("{0}");
        if (key.includes("|")) expect(value, `${lang}: ${key}`).toContain("|");
        if (!ALLOWED_IDENTICAL.has(key)) {
          expect(value, `${lang} untranslated: ${key}`).not.toBe(key);
        }
      }
    }
  });
  test("Roman Urdu is Latin only", async () => {
    const dict = await loadPreLoginFull("ur-Latn");
    for (const value of Object.values(dict!)) {
      expect(/[؀-ۿݐ-ݿ]/.test(value), value).toBe(false);
    }
  });
});

describe("pre-login currency display", () => {
  test("English/USD unchanged, PKR converts, bad rate falls back", () => {
    expect(fmtPreMoney(500, null)).toBe("$5.00"); // audit #22: hamesha 2 decimal
    expect(fmtPreMoney(500, { currency: "USD", rate: 1 })).toBe("$5.00");
    const pkr = fmtPreMoney(500, { currency: "PKR", rate: 276.75 });
    expect(pkr).toContain("PKR");
    expect(pkr).toContain("1,383.75");
    expect(fmtPreMoney(3660, { currency: "PKR", rate: 276.75 })).toContain("10,129");
    expect(fmtPreMoney(500, { currency: "PKR", rate: 0 })).toBe("$5.00");
    expect(fmtPreMoney(500, { currency: "XXX", rate: 2 })).toContain("10");
  });
});
