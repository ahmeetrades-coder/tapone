import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const src = (p: string) => readFileSync(p, "utf8");
describe("withdraw payment method ek left ek right 2026-12-20", () => {
  test("list flex-wrap waisi hi, button mobile par itna chota ke do saath aayein", () => {
    const d = src("client/src/Dashboard.tsx");
    expect(d).toContain('className="mt-3 flex flex-wrap gap-2" role="radiogroup"');
    // Mobile logo 36px (400px+ par 48px), laptop par purana 64px waisa hi.
    expect(d).toContain("[&_.method-logo]:w-9 min-[400px]:[&_.method-logo]:w-12 sm:[&_.method-logo]:w-16");
    expect(d).toContain("gap-1.5 rounded-full py-1.5 pl-1 pr-2");
  });
  test("method ka naam kabhi kata/truncate nahi hota", () => {
    const d = src("client/src/Dashboard.tsx");
    expect(d).toContain('<span className="whitespace-nowrap">{t(m.label)}</span>');
    expect(d).not.toContain('className="min-w-0 truncate">{t(m.label)}');
  });
});
