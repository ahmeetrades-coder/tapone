import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(p, "utf8");

// Owner report 2026-12-20 (doosri dafa): (1) website kholne par
// seedha login page, shuru wala homepage nahi; (2) font load fix ke
// baad bhi kuch jagah text patala reh gaya — khaas Top 12 games.
describe("shuru wala page + font leftovers 2026-12-20", () => {
  const app = src("client/src/App.tsx");

  test("signed-out #/app homepage shuru se khulta hai, akela login nahi", () => {
    expect(app).toContain('window.location.hash.startsWith("#/app") && getSessionToken() === null');
    expect(app).toContain('if (!hash.startsWith("#/app") || token || !sessionChecked) return;');
  });

  test("pehli load wala #signup card par khud scroll nahi karta", () => {
    expect(app).toContain('if (initialHashRef.current === "#signup")');
  });

  test("Top 12 carousel + hero top-3 game naam mota (semibold)", () => {
    expect(app).toContain('text-[13px] font-semibold leading-snug');
    expect(app).toContain('break-words font-semibold leading-snug');
    expect(app).not.toContain('text-[13px] font-normal leading-snug');
  });

  test("index.html mein head/body/font/script do dafa nahi", () => {
    const h = src("client/index.html");
    expect(h.match(/<\/head>/g)?.length).toBe(1);
    expect(h.match(/<body>/g)?.length).toBe(1);
    expect(h.match(/src="\.\/src\/main\.tsx"/g)?.length).toBe(1);
    // 2 = ek direct + ek noscript wala, teesra duplicate nahi.
    expect(h.match(/rel="stylesheet" href="https:\/\/fonts\.googleapis\.com/g)?.length).toBe(2);
  });

  test("server info pages + 404 bhi Manrope par hain", () => {
    expect(src("server/src/infoPages.ts")).toContain("font-family:Manrope,system-ui");
    expect(src("server/src/infoPages.ts")).toContain("family=Manrope");
    expect(src("server/src/server.ts")).toContain("font-family:Manrope,system-ui");
  });
});
