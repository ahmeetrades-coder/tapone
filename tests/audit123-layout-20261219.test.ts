import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const dash = readFileSync(new URL("../client/src/Dashboard.tsx", import.meta.url), "utf8");
const app = readFileSync(new URL("../client/src/App.tsx", import.meta.url), "utf8");
const promoter = readFileSync(new URL("../client/src/PromoterPanel.tsx", import.meta.url), "utf8");

describe("audit 1 avatar/bell menu + layout fixed (2026-12-19)", () => {
  test("end-0 utility (CSS mein banti hi nahi) kahin istemal nahi", () => {
    expect(dash).not.toContain("absolute end-0");
    expect(app).not.toContain("absolute end-0");
    expect(promoter).not.toContain("absolute end-0");
  });
  test("avatar aur bell menu right-fixed, screen se bahar nahi", () => {
    expect(dash).toContain("absolute right-0 z-20 mt-2 block w-60 max-w-[calc(100vw-1rem)]");
    expect(dash).toContain("absolute right-0 z-20 mt-2 block w-80 max-w-[calc(100vw-1rem)]");
  });
  test("header balance pill patla content-size — bell/avatar jagah nahi badaltay", () => {
    // Owner 2026-12-19: pill pehle jaisa patla (sirf text jitna),
    // mobile par flex-1 / laptop par fixed chaura box nahi. Lambi
    // currency par shrink + chhota font, bell/avatar right par fixed.
    expect(dash).toContain("flex h-8 w-auto max-w-full flex-none items-center justify-center whitespace-nowrap rounded-full");
    expect(dash).not.toContain("lg:w-56");
    expect(dash).not.toContain("min-w-0 flex-1 items-center justify-center truncate rounded-full bg-[var(--pill)]");
  });
  test("balance/buttons/tiles/nav fixed size language/currency par", () => {
    expect(dash).toContain("flex h-[3.25rem] w-fit items-center justify-center lg:h-16");
    expect(dash).toContain("h-11 min-w-0 max-w-44 flex-1 truncate rounded-full bg-[#f77419]");
    expect(dash).toContain("flex h-[5.625rem] flex-col items-center justify-center");
    expect(dash).toContain("flex h-16 min-w-0 flex-col items-center justify-center");
  });
  test("level reward line sach hai, purani jhoot line nahi", () => {
    expect(dash).toContain("part of a reward already paid can be taken back");
    expect(dash).not.toContain("a reward already paid is never taken back");
  });
});
