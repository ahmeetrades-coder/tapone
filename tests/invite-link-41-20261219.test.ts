import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const dashboard = readFileSync("client/src/Dashboard.tsx", "utf8");

describe("41 invite link katna", () => {
  test("referral link poora dikhta hai, truncate nahi hota", () => {
    expect(dashboard).toContain(
      '<code title={link || undefined} className="min-w-0 flex-1 select-all break-all rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm font-normal">',
    );
    expect(dashboard).not.toContain(
      '<code className="flex-1 truncate rounded-xl bg-[var(--surface-2)] px-4 py-3 text-sm font-normal">',
    );
  });

  test("referral code bhi poora dikhta hai aur copy button sikudta nahi", () => {
    expect(dashboard).toContain(
      '<span className="min-w-0 select-all break-all text-end font-display text-xl font-bold text-[var(--text)]">{aff.data?.referralCode ?? "…"}</span>',
    );
    expect(dashboard).toContain(
      'className="shrink-0 rounded-full bg-[#f77419] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[var(--brand-deep)] disabled:opacity-60"',
    );
  });
});
