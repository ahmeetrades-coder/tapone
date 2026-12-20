import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(p, "utf8");

describe("owner loading fix 2026-12-19", () => {
  test("tabs cache: stale 30s gc 30min, focus refetch band", () => {
    const m = src("client/src/main.tsx");
    expect(m).toContain("setDefaultOptions");
    expect(m).toContain("staleTime: 30_000");
    expect(m).toContain("gcTime: 30 * 60_000");
    expect(m).toContain("refetchOnWindowFocus: false");
  });
  test("dashboard khultay hi tab data peechay prefetch", () => {
    const d = src("client/src/Dashboard.tsx");
    for (const key of [
      '["content", "offerwalls", token]',
      '["content", "partners", token]',
      '["survey-feed", token, device]',
      '["game-feed", token, device]',
      '["click-ads-status", token]',
      '["withdraw-info", token]',
    ]) expect(d).toContain(key);
    expect(d).toContain("prefetchQuery");
  });
  test("boot getMe dashboard cache seed, doosri request nahi", () => {
    const a = src("client/src/App.tsx");
    expect(a).toContain('queryClient.setQueryData(["me", verifiedToken], meData)');
    expect(a).toContain("void loadAdmin()");
    expect(a).toContain("PageSkeleton");
  });
  test("pehla page asal homepage prerender, loading/skeleton nahi, font direct stylesheet", () => {
    const h = src("client/index.html");
    expect(h).toContain("Earn Smarter");
    expect(h).not.toContain("tapone-shell");
    expect(h).not.toContain("Loading");
    // Font fix 2026-12-20: preload+onload rel-swap CSP
    // script-src-attr 'none' se block tha, font load hi nahi hota tha.
    expect(h).toContain(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope',
    );
    expect(h).not.toContain('rel="preload" as="style"');
    expect(h).not.toContain("onload=");
  });
  test("survey/game partner feed server cache 60s", () => {
    const s = src("server/src/actions.ts");
    expect(s).toContain("partnerFeedCache");
    expect(s).toContain("PARTNER_FEED_CACHE_TTL_MS = 60_000");
    expect(s).toContain("surveyFeedForPartnerFresh");
    expect(s).toContain("gameFeedForPartnerFresh");
  });
});
