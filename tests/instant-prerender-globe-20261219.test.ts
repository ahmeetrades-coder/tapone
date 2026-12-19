import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(p, "utf8");
describe("owner instant open + gol globe 2026-12-19", () => {
  test("pehla paint asal homepage, loading/skeleton/spinner nahi", () => {
    const h = src("client/index.html");
    expect(h).toContain("Earn Smarter");
    expect(h).toContain("Start earning now");
    expect(h).toContain("tp-pre-globe");
    expect(h).not.toContain("tapone-shell");
    expect(h).not.toContain("Loading");
    expect(h).not.toContain("pulse");
    expect(h.indexOf("Instant prerender")).toBeGreaterThan(h.indexOf("<body>"));
  });
  test("signed-in dashboard frame cache se, homepage flash nahi", () => {
    const h = src("client/index.html");
    expect(h).toContain("tapone3.prerender");
    expect(h).toContain('data-tp-pre="dash"');
    const d = src("client/src/Dashboard.tsx");
    expect(d).toContain('localStorage.setItem("tapone3.prerender"');
  });
  test("globe perfect gol chota, tedha nahi", () => {
    const a = src("client/src/App.tsx");
    expect(a).toContain("aspect-square h-7 w-7 min-h-0 min-w-0 flex-none");
    expect(a).toContain("min-[480px]:h-9 min-[480px]:w-9");
    const l = src("client/src/lib.tsx");
    expect(l).toContain('<circle cx="12" cy="12" r="10" />');
    expect(l).toContain("M12 2a14.5 14.5 0 0 0 0 20");
    expect(l).not.toContain("M3 12h18M12 3c2.5");
    const h = src("client/index.html");
    expect(h).toContain("aspect-ratio:1/1");
    expect(h).toContain("border-radius:50%");
  });
  test("chunk frame mein skeleton pulse nahi", () => {
    const a = src("client/src/App.tsx");
    expect(a).not.toContain("animate-pulse");
  });
});
