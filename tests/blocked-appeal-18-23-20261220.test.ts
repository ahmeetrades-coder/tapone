// Blocked appeal + audit 18/23 (owner order 2026-12-20; 22 owner ne hata diya, bilkul nahi karna).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const app = readFileSync("client/src/App.tsx", "utf8");
const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
const actions = readFileSync("server/src/actions.ts", "utf8");
const theme = readFileSync("client/src/theme.css", "utf8");
const manifest = JSON.parse(readFileSync("client/manifest.webmanifest", "utf8"));

describe("blocked user appeal", () => {
  test("blocked screen par email + appeal, Admin Inbox subject", () => {
    expect(app).toContain("blocked-appeal-email");
    expect(app).toContain("blocked-appeal-message");
    expect(app).toContain("api.sendBlockedAppeal");
    expect(app).not.toContain("sign in and contact us from the Help section");
    expect(actions).toContain('subject: "Account blocked appeal"');
    expect(actions).toContain('"Contact email: " + email');
    expect(actions).toContain("status: \"pending\"");
  });
  test("appeal pass one-use, 30 minute, session kabhi nahi", () => {
    expect(actions).toContain('newToken("appeal")');
    expect(actions).toContain("BLOCKED_APPEAL_TTL_MS = 30 * 60 * 1000");
    expect(actions).toContain('token.startsWith("appeal_")');
    expect(actions).toContain("const consumed = await db");
    // har blocked sign-in rasta appeal pass deta hai
    expect(actions.match(/blockedAppealResult\(db,/g)?.length).toBeGreaterThanOrEqual(6);
  });
});

describe("18 tablet + app start", () => {
  test("tablet par header/bottom bar/More beech mein, mobile same", () => {
    expect(dash).toContain("md:mx-auto md:w-full md:max-w-3xl md:border-x");
    expect(dash).toContain("md:left-1/2 md:w-full md:max-w-3xl md:-translate-x-1/2");
    expect(dash).toContain("md:mx-auto md:max-w-3xl");
    expect(dash).toContain("lg:hidden");
  });
  test("app dashboard se khulti hai", () => {
    expect(manifest.start_url).toBe("/#/app");
  });
});

describe("23 dark mode readable", () => {
  test("warning box/text dark mein readable, light same", () => {
    expect(theme).toContain(':root[data-theme="dark"] .bg-red-50');
    expect(theme).toContain(':root[data-theme="dark"] .bg-amber-50');
    expect(theme).toContain(':root[data-theme="dark"] .text-red-600');
    expect(theme).toContain(':root[data-theme="dark"] .text-amber-800');
  });
});
