// Full language parity (owner order 2026-12-18): changing the
// language must show the WHOLE signed-in website in that language,
// no English lines left inside. Every one of the 78 non-English
// languages carries the exact same key set, no blank strings, and
// the same {0}/{1} placeholders as the English key. Roman Urdu is
// Latin letters only, never Urdu/Arabic script.
import { describe, expect, test } from "bun:test";
import { DICT, LANGUAGE_META, type Lang } from "../client/src/i18n";
import { WORLD_DICT } from "../client/src/worldCoreDict";
import { FULL_DICT_LOADERS } from "../client/src/worldFull/index";

const placeholders = (s: string) =>
  (s.match(/\{\d+\}/g) ?? []).sort().join(",");

describe("language key parity (full website, no English left inside)", () => {
  test("79 languages; 4 built-in + 74 lazy full dictionaries", () => {
    expect(Object.keys(LANGUAGE_META).length).toBe(79);
    expect(Object.keys(DICT).sort()).toEqual(["bn", "hi", "ne", "ur-Latn"]);
    expect(Object.keys(FULL_DICT_LOADERS).length).toBe(74);
    expect(Object.keys(WORLD_DICT).length).toBe(74);
  });

  test("every language has the exact same keys, no blanks, placeholder parity", async () => {
    const master = Object.keys(DICT["ur-Latn"]!).sort();
    expect(master.length).toBe(652);
    const dicts: Record<string, Record<string, string>> = {};
    for (const lang of Object.keys(DICT)) dicts[lang] = DICT[lang as Lang]!;
    for (const [lang, load] of Object.entries(FULL_DICT_LOADERS)) {
      dicts[lang] = (await load()).default;
    }
    expect(Object.keys(dicts).length).toBe(78);
    for (const [lang, dict] of Object.entries(dicts)) {
      expect(Object.keys(dict).sort(), lang).toEqual(master);
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim().length, `${lang}: ${key}`).toBeGreaterThan(0);
        expect(placeholders(value), `${lang}: ${key}`).toBe(
          placeholders(key),
        );
      }
    }
    // Sign-in core values in the full files match the pre-login core
    // dictionary, so sign-in and dashboard never disagree.
    for (const [lang, core] of Object.entries(WORLD_DICT)) {
      for (const [key, value] of Object.entries(core!)) {
        expect(dicts[lang]![key], `${lang}: ${key}`).toBe(value);
      }
    }
  });

  test("Roman Urdu is Latin letters only", () => {
    for (const value of Object.values(DICT["ur-Latn"]!)) {
      expect(/[\u0600-\u06FF\u0750-\u077F]/.test(value), value).toBe(false);
    }
  });
});
