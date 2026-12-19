// Fix 1031-d: problems 26-31 (owner order 2026-12-18).
// 26 RTL homepage games strip, 27 Tuvalu + GBP/KPW backup rates,
// 28 Intl date/number andaaz har language, 29 chhoti lines language
// mein, 30 delete request wapis dikhe + cancel + ghari restart nahi,
// 31 homepage halka (74-language dictionary entry chunk mein nahi).
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";
import {
  COUNTRY_MAIN_CURRENCY,
  FALLBACK_RATES,
  currencyForCountry,
  currencyName,
  currencyOptionsForUser,
  rateForCurrency,
} from "../server/src/currencies";
import { COUNTRY_MAIN_LANGUAGE, countryNameInLanguage } from "../server/src/languages";
import {
  COUNTRIES,
  countryNameFor,
  currencyNameFor,
  fmtDate,
  fmtMillicents,
  fmtNumber,
  fmtPadded,
  languageNameFor,
  localeForLang,
  setDisplayLocale,
} from "../client/src/lib";
import { DICT, LANGUAGE_META, t } from "../client/src/i18n";
import { FULL_DICT_LOADERS } from "../client/src/worldFull/index";
import { fmtPreMoney } from "../client/src/App";
import { fmtTimeAgo } from "../client/src/LiveFeed";

const read = (p: string) => readFileSync(p, "utf8");

describe("26 RTL homepage games patti", () => {
  test("strip dir=ltr pinned, card page direction, glide math same", () => {
    const app = read("client/src/App.tsx");
    // Strip wrapper pinned LTR: scrollLeft + negative margin math
    // identical in ar/fa/he/dv, no empty side space.
    expect(app).toContain('dir="ltr"\n      className="overflow-hidden"');
    expect(app).toContain("dir={cardDir}");
    expect(app).toContain('lang === "ar" || lang === "fa" || lang === "he" || lang === "dv" ? "rtl" : "ltr"');
    // Glide loop itself untouched (same speed/wrap as LTR).
    expect(app).toContain("posRef.current += dt * 0.045");
    expect(app).toContain("if (posRef.current >= setWidth) posRef.current -= setWidth;");
    // Mobile look untouched: same card classes.
    expect(app).toContain('className="w-[120px] shrink-0 rounded-2xl');
  });
});

describe("27 Tuvalu + backup rates", () => {
  test("TV country+currency list mein, 249 total", () => {
    expect(Object.keys(COUNTRY_MAIN_CURRENCY).length).toBe(249);
    expect(currencyForCountry("TV")).toBe("AUD");
    expect(COUNTRIES.length).toBe(249);
    expect(COUNTRIES.find((c) => c.code === "TV")?.name).toBe("Tuvalu");
    // Currency map and language map cover the exact same 249 codes.
    expect(Object.keys(COUNTRY_MAIN_CURRENCY).sort()).toEqual(
      Object.keys(COUNTRY_MAIN_LANGUAGE).sort(),
    );
  });
  test("GBP backup ~0.77, KPW 900, har currency ka rate hai", () => {
    expect(rateForCurrency(FALLBACK_RATES, "GBP")).toBeGreaterThan(0.7);
    expect(rateForCurrency(FALLBACK_RATES, "GBP")).toBeLessThan(0.85);
    expect(rateForCurrency(FALLBACK_RATES, "KPW")).toBe(900);
    const missing = [...new Set(Object.values(COUNTRY_MAIN_CURRENCY))].filter(
      (c) => !(c in FALLBACK_RATES) || !(FALLBACK_RATES[c]! > 0),
    );
    expect(missing).toEqual([]);
    // GBP user gets a real converted option, not rate 1.
    const opts = currencyOptionsForUser("GB", "🇬🇧");
    expect(opts.map((o) => o.code)).toEqual(["USD", "GBP"]);
  });
});

describe("28 date/number andaaz har language (Intl)", () => {
  test("localeForLang: har language apna locale, ur-Latn Latin", () => {
    expect(localeForLang("en")).toBe("en-US");
    expect(localeForLang("ur-Latn")).toBe("en-PK");
    expect(localeForLang("de")).toBe("de");
    expect(localeForLang("ar")).toBe("ar");
    expect(localeForLang("fa")).toBe("fa");
    expect(localeForLang("he")).toBe("he");
    expect(localeForLang("bogus!")).toBe("en-US");
    // Every supported language resolves without throwing.
    for (const lang of Object.keys(LANGUAGE_META)) {
      expect(() => new Intl.DateTimeFormat(localeForLang(lang))).not.toThrow();
    }
  });
  test("date/number language ke andaaz mein, English same", () => {
    const iso = "2026-12-18T10:30:00.000Z";
    setDisplayLocale("en");
    expect(fmtNumber(1234567)).toBe("1,234,567");
    expect(fmtPadded(7)).toBe("07");
    expect(fmtMillicents(300)).toBe("$0.003");
    const enDate = fmtDate(iso);
    setDisplayLocale("de");
    expect(fmtNumber(1234567)).toContain("1.234.567");
    expect(fmtDate(iso)).not.toBe(enDate);
    expect(fmtDate(iso)).toContain("Dez");
    setDisplayLocale("ar");
    expect(fmtDate(iso)).toMatch(/ديسمبر/);
    setDisplayLocale("fa");
    expect(fmtNumber(1234)).toMatch(/[۰-۹]/); // Persian digits
    setDisplayLocale("ur-Latn");
    expect(fmtDate(iso)).not.toMatch(/[؀-ۿ]/); // never Urdu script
    setDisplayLocale("en");
  });
  test("pre-login price + time-ago locale mein, English same", () => {
    expect(fmtPreMoney(500, null)).toBe("$5.00");
    expect(fmtPreMoney(245, null)).toBe("$2.45");
    expect(fmtPreMoney(500, { currency: "PKR", rate: 276.75 }, "de")).toContain("1.383");
    const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
    expect(fmtTimeAgo(twoHoursAgo, "en")).toBe("2h ago");
    expect(fmtTimeAgo(twoHoursAgo, "fa")).toMatch(/[۰-۹]/);
  });
});

describe("29 chhoti lines language mein", () => {
  test("currency/country/language naam Intl se", () => {
    expect(currencyName("PKR", "de")).toContain("Rupie");
    expect(currencyName("USD", "ar")).toMatch(/دولار/);
    expect(countryNameInLanguage("PK", "de")).toBe("Pakistan");
    expect(countryNameInLanguage("DE", "es")).toBe("Alemania");
    expect(countryNameInLanguage("PK", "ur-Latn")).toBe("Pakistan"); // Latin
    expect(countryNameFor("DE", "es", "Germany")).toBe("Alemania");
    expect(currencyNameFor("EUR", "de", "Euro")).toBe("Euro");
    expect(languageNameFor("ar", "de", "Arabic")).toBe("Arabisch");
    expect(languageNameFor("ur-Latn", "en", "Roman Urdu")).toBe("Roman Urdu");
    // Client wiring: Dashboard + picker + support + panel badge.
    const dash = read("client/src/Dashboard.tsx");
    expect(dash).toContain("languageNameFor(normalizeLang(opt.code), lang,");
    expect(dash).toContain("currencyNameFor(opt.code, lang, opt.name)");
    const app = read("client/src/App.tsx");
    expect(app).toContain("languageNameFor(o.code, lang, PRE_LOGIN_LANG_NAMES[o.code])");
    expect(app).toContain("countryNameFor(c.code, lang, c.name)");
    const panel = read("client/src/PromoterPanel.tsx");
    expect(panel).toContain('t("Promoter Panel").toLocaleUpperCase(localeForLang(lang))');
    expect(panel).not.toContain("PROMOTER<span");
  });
  test("level naam + footer dictionary mein, parity 657", async () => {
    const keys = ["Bronze", "Silver", "Gold", "Diamond", "Champion", "Master",
      "All amounts in {0}.",
      "© 2026 TapOne. All rights reserved. · Launched 19 November 2026."];
    const master = Object.keys(DICT["ur-Latn"]!).sort();
    expect(master.length).toBe(657);
    for (const k of keys) expect(master).toContain(k);
    // Every lazy full dictionary carries them translated.
    for (const [lang, load] of Object.entries(FULL_DICT_LOADERS)) {
      const dict = (await load()).default;
      // Master keys sab maujood (exact parity i18n-parity.test.ts mein hai).
      for (const k of master) expect(dict[k], `${lang}: ${k}`).toBeDefined();
      for (const k of keys) expect(dict[k]?.trim().length, `${lang}: ${k}`).toBeGreaterThan(0);
      expect(dict["All amounts in {0}."], lang).toContain("{0}");
    }
    expect(t("ur-Latn", "Bronze")).toBe("Kansi");
    // Server history note: frame + level name both translate.
    expect(t("ur-Latn", "Level Reward — Bronze (Level 5)")).toContain("Kansi");
    const dash = read("client/src/Dashboard.tsx");
    expect(dash).toContain("{t(shown.name)}");
    expect(dash).toContain('translate(lang, "All amounts in {0}.")');
  });
});

describe("31 homepage halka", () => {
  test("runtime 74-language dictionary import nahi karta", () => {
    for (const f of ["client/src/App.tsx", "client/src/preLoginI18n.ts",
      "client/src/i18n.ts", "client/src/worldDict.ts", "client/src/main.tsx"]) {
      expect(read(f), f).not.toMatch(/from "\.\/worldCoreDict"/);
      expect(read(f), f).not.toMatch(/import \{[^}]*WORLD_DICT/);
    }
    // Names-only worldDict stays tiny; dictionaries lazy-load.
    expect(read("client/src/worldDict.ts").length).toBeLessThan(6000);
    expect(read("client/src/App.tsx")).toContain('import("./preLoginFull/index")');
    expect(Object.keys(FULL_DICT_LOADERS).length).toBe(74);
  });
});

// --- 30 server behaviour on a real in-memory DB ---
process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "tapone-d31-")), "t.db");
const A = await import("../server/src/actions");
const sqlite = new Database(":memory:");
for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()) {
  for (const stmt of readFileSync(join("drizzle", file), "utf8").split("--> statement-breakpoint")) {
    const t2 = stmt.trim(); if (!t2) continue;
    try { sqlite.exec(t2); } catch (e) { if (!/duplicate column name|already exists/i.test(String(e))) throw e; }
  }
}
const rawDb = drizzle(sqlite, { schema });
const db = Object.assign(rawDb, { batch: async (statements: unknown[]) => {
  const execOne = (stmt: unknown): unknown => {
    const q = stmt as { sync?: () => unknown; all?: () => unknown; run?: () => unknown; config?: { returning?: unknown; fields?: unknown } };
    if (typeof q.sync === "function") return q.sync();
    if ((q.config?.returning || q.config?.fields) && q.all) return q.all();
    if (q.run) return q.run(); if (q.all) return q.all(); return stmt;
  };
  sqlite.exec("BEGIN IMMEDIATE");
  try { const out = statements.map(execOne); sqlite.exec("COMMIT"); return out; }
  catch (e) { sqlite.exec("ROLLBACK"); throw e; }
} });
const ctx = { db: () => db, clientIp: "127.0.0.1", invalidateQueries: () => {},
  blobs: { put: async () => {}, getUrl: async (k: string) => `blob://${k}`, delete: async () => {} } } as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (A.Actions as Record<string, { handler: (c: never, a: never) => Promise<any> }>)[action]!.handler(ctx, args as never);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

describe("30 delete request: dikhe, cancel, ghari restart nahi", () => {
  test("submit -> wapis dikhe -> dobara submit same deleteAfter -> cancel", async () => {
    A.clearSettingsCacheForTests();
    const now = Date.now();
    sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,face_verified,country_code,last_seen_at,created_at)
      VALUES (1,'U-1','user1','user1@example.com','REF1','OT-1',2000,5000,1,1,'PK',${now},${now})`);
    sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash("sessd-1")}',1,${now - 7200000},${now - 7200000})`);
    const token = "sessd-1";

    expect((await call("getMyDeleteRequest", { token })).request).toBeNull();
    const first = await call("requestAccountDeletion", { token, reason: "pehli wajah" });
    const shown = await call("getMyDeleteRequest", { token });
    expect(shown.request.deleteAfter).toBe(first.deleteAfter);

    // Mahina pehle se chal raha hai: requested_at purana kar ke
    // dobara dabao — deleteAfter wahi purana rehna chahiye.
    const oldRequested = now - 10 * 86400000;
    const oldDeleteAfter = oldRequested + 30 * 86400000;
    sqlite.exec(`UPDATE account_delete_requests SET requested_at=${oldRequested}, delete_after=${oldDeleteAfter} WHERE user_id=1 AND status='pending'`);
    const again = await call("requestAccountDeletion", { token, reason: "doosri wajah" });
    expect(again.deleteAfter).toBe(new Date(oldDeleteAfter).toISOString());
    const row = sqlite.query("SELECT reason, requested_at FROM account_delete_requests WHERE user_id=1 AND status='pending'").get() as any;
    expect(row.reason).toBe("doosri wajah");
    expect(row.requested_at).toBe(oldRequested);

    // Activity (getMe) se auto-cancel nahi hoti.
    await call("getMe", { token });
    expect((await call("getMyDeleteRequest", { token })).request).not.toBeNull();

    // Cancel button wala rasta.
    await call("cancelAccountDeletion", { token });
    expect((await call("getMyDeleteRequest", { token })).request).toBeNull();
    const after = sqlite.query("SELECT status FROM account_delete_requests WHERE user_id=1").get() as any;
    expect(after.status).toBe("cancelled");
  });
  test("Profile UI: pending dikhe + Cancel button", () => {
    const dash = read("client/src/Dashboard.tsx");
    expect(dash).toContain("api.getMyDeleteRequest({ token })");
    expect(dash).toContain("api.cancelAccountDeletion({ token })");
    expect(dash).toContain('{t("Cancel")}');
  });
});
