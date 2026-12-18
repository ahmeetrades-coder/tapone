// Owner order 2026-12-18 (79-list #1 + #2): flag IMAGE everywhere
// (Windows laptop cannot render flag emoji) and sign-in carousel
// exactly 12 games (was 7 — laptop badi screen par repeat dikhta tha).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseManyWaysGames, selectSignInGames } from "../server/src/actions";

const game = (n: number) => ({
  key: `k${n}`,
  offerId: null,
  provider: "PubScale",
  title: `Game ${n}`,
  imageUrl: `https://img.example/${n}.png`,
  payoutCents: 100 + n,
  priceCountry: null,
});
const pool = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => game(from + i));

describe("carousel exactly 12", () => {
  test("hero 3 + carousel 12, no overlap", () => {
    const { games, topGames } = selectSignInGames(pool(1, 3), pool(4, 12), pool(100, 20));
    expect(topGames.length).toBe(3);
    expect(games.length).toBe(12);
    const topTitles = new Set(topGames.map((g) => g.title));
    expect(games.some((g) => topTitles.has(g.title))).toBe(false);
  });
  test("existing 7 picks preserved first, filled to 12 from catalogue", () => {
    const picks = pool(1, 7);
    const { games } = selectSignInGames(pool(50, 3), picks, pool(100, 20));
    expect(games.length).toBe(12);
    expect(games.slice(0, 7).map((g) => g.key)).toEqual(picks.map((g) => g.key));
  });
  test("picks parse keeps 12, drops the 13th", () => {
    const raw = JSON.stringify(pool(1, 15));
    expect(parseManyWaysGames(raw).length).toBe(12);
    expect(parseManyWaysGames(raw, 3).length).toBe(3);
  });
});

describe("flag image, never emoji rendering", () => {
  const read = (f: string) => readFileSync(f, "utf8");
  test("globe menu, promoter list and Admin use FlagImg", () => {
    expect(read("client/src/App.tsx")).toContain("<FlagImg flagEmoji={o.flag} />");
    const promoter = read("client/src/PromoterPanel.tsx");
    expect(promoter).toContain("<FlagImg flagEmoji={LANGUAGE_META[code].flag} />");
    expect(promoter).not.toContain("{LANGUAGE_META[code].flag} {LANGUAGE_META[code].name}");
    const admin = read("client/src/Admin.tsx");
    expect(admin).not.toContain("flagEmojiFor(");
    expect(admin).toContain("<FlagImg flagEmoji={b.flagEmoji}");
    expect(admin).toContain("<FlagImg countryCode={c.code} />");
  });
  test("FlagImg fallback is country code text", () => {
    const lib = read("client/src/lib.tsx");
    expect(lib).toContain("code.toUpperCase()");
    expect(lib).toContain("https://flagcdn.com/w40/${code}.png");
  });
});
