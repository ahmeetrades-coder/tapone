import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const dash = readFileSync(join(root, "client/src/Dashboard.tsx"), "utf8");
const live = readFileSync(join(root, "client/src/LiveFeed.tsx"), "utf8");
const lib = readFileSync(join(root, "client/src/lib.tsx"), "utf8");
const actions = readFileSync(join(root, "server/src/actions.ts"), "utf8");

describe("header bell + latest completed + bank transfer (owner 2026-12-19)", () => {
  test("notification bell is smaller than before, avatar aligned", () => {
    expect(dash).toContain(
      'className="touch-hit relative flex h-9 w-9 items-center justify-center rounded-full bg-[var(--pill)]',
    );
    expect(dash).toContain('{Icons.bell("h-[18px] w-[18px]")}');
    expect(dash).not.toContain('{Icons.bell("h-5 w-5")}');
  });

  test("header premium: equal top/bottom space, soft shadow, thin balance", () => {
    expect(dash).toContain("pb-2 pt-[max(0.5rem,env(safe-area-inset-top))]");
    expect(dash).toContain("shadow-[0_1px_10px_rgba(0,0,0,0.05)]");
    expect(dash).toContain("flex h-8 w-auto max-w-full flex-none");
    // Balance word always shows (never dropped for long amounts)
    expect(dash).toContain('`${translate(lang, "Balance")} ${headerBalance}`');
  });

  test("Latest Completed: no white/cream box behind offer image", () => {
    const thumb = live.slice(live.indexOf("function OfferThumb"), live.indexOf("export function LiveCompletionsFeed"));
    expect(thumb).toContain("mix-blend-multiply");
    expect(thumb).toContain("dark:bg-white/90");
    expect(thumb).not.toContain("bg-[var(--surface-2)] ring-1");
  });

  test("partner/survey/game logos: white background never shows as a box", () => {
    expect(dash).toContain("max-h-16 max-w-[75%] object-contain mix-blend-multiply");
    expect(dash).toContain("h-6 max-w-[76px] flex-none object-contain mix-blend-multiply");
    expect(dash).toContain("h-5 w-5 rounded object-contain mix-blend-multiply");
  });

  test("Bank Transfer per country truth: PK none, US ACH, IN/GB/default bank", () => {
    expect(actions).toContain('PK: ["easypaisa", "jazzcash", "binance", "payoneer"]');
    expect(actions).toContain('US: ["paypal", "bank_ach", "wise", "payoneer", "binance"]');
    expect(actions).toContain('GB: ["paypal", "bank", "wise", "payoneer"]');
    expect(actions).toContain('IN: ["payoneer", "upi", "paypal", "bank"]');
    expect(actions).toContain('const DEFAULT_METHOD_IDS = ["paypal", "bank", "wise"]');
    // bank + bank_ach both use the transparent bank logo, no white box
    expect(lib).toContain("bank: bankLogo");
    expect(lib).toContain("bank_ach: bankLogo");
    expect(lib).toContain("mix-blend-multiply dark:mix-blend-normal");
  });
});
