import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(p, "utf8");
describe("weekly check-in timer hamesha right 2026-12-20", () => {
  test("progress row wrap nahi hoti, timer neeche nahi girta", () => {
    const d = src("client/src/Dashboard.tsx");
    expect(d).toContain(
      '<div className="mt-3 flex flex-nowrap items-center justify-between gap-2">',
    );
    expect(d).not.toContain(
      '<div className="mt-3 flex flex-wrap items-center justify-between gap-2">',
    );
  });
  test("dono timer (Finish today / Next day) right par pinned hain", () => {
    const d = src("client/src/Dashboard.tsx");
    const pinned =
      'className="ms-auto min-w-0 text-right text-xs font-semibold text-[#f97516]"';
    expect(d.split(pinned).length - 1).toBe(2);
    expect(d).toContain('tf("Finish today in {0}"');
    expect(d).toContain('tf("Next day in {0}"');
  });
  test("earned text apni side mein wrap ho sakta hai, timer ko dhakelta nahi", () => {
    const d = src("client/src/Dashboard.tsx");
    expect(d).toContain(
      '<p className="min-w-0 font-display text-sm font-bold text-black">',
    );
  });
});
