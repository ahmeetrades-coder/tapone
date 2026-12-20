import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(p, "utf8");

// Owner report 2026-12-20: poori website ka text patala lag raha tha,
// pehle jaisa nahi. Wajah: Manrope/Sora font load hi nahi ho raha tha.
// index.html font ko rel="preload" as="style" + inline onload rel-swap
// se load karta tha, lekin page CSP script-src-attr 'none' inline
// onload handler block kar deta hai — preload kabhi stylesheet bana
// hi nahi, aur noscript wala link JavaScript on honay par lagta nahi.
// Nateeja: har jagah phone/laptop ka patala system font.
// Fix: direct rel="stylesheet" link, wahi weights, wahi display=swap.
describe("font fix 2026-12-20 — Manrope/Sora asal mein load ho", () => {
  const h = src("client/index.html");

  test("font direct stylesheet hai, wahi Manrope/Sora weights", () => {
    expect(h).toContain(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Manrope:wght@400;500;600;700;800&family=Sora:wght@600;700;800&display=swap" />',
    );
    expect(h).toContain('<link rel="preconnect" href="https://fonts.googleapis.com" />');
    expect(h).toContain('<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />');
  });

  test("preload+onload wala toota tareeqa wapas nahi ayega", () => {
    expect(h).not.toContain('rel="preload" as="style"');
    expect(h).not.toContain("onload=");
  });

  test("CSP font ko allow karti hai aur inline handler block rehta hai", () => {
    const s = src("server/src/server.ts");
    expect(s).toContain("\"script-src-attr 'none'\"");
    expect(s).toContain("https://fonts.googleapis.com");
    expect(s).toContain('"font-src \'self\' data: https://fonts.gstatic.com"');
  });

  test("theme ke font naam waisay hi hain — Manrope body, Sora display", () => {
    const t = src("client/src/theme.css");
    expect(t).toContain('--font-sans: "Manrope"');
    expect(t).toContain('--font-display: "Sora", "Manrope"');
  });
});
