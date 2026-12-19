import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const app = readFileSync(join(root, "client/src/App.tsx"), "utf8");
const server = readFileSync(join(root, "server/src/server.ts"), "utf8");

describe("owner fixes 1-6, 9, 10 (2026-12-19)", () => {
  test("1 signup card space reserved while games load", () => {
    expect(app).toContain("HeroGamesSkeleton");
    expect(app).toContain("manyWays.isPending ? (");
  });
  test("2+3 header fixed height, one-line bigger buttons", () => {
    expect(app).toContain("h-[68px]");
    expect(app).toContain("text-[11px] leading-tight min-[360px]:px-2 min-[360px]:text-[13px]"); // audit #31: 320px par bhi poora
    expect(app).not.toContain("whitespace-normal break-words rounded-full bg-[var(--surface)]");
  });
  test("4 Enter submits password/code/forgot fields", () => {
    expect(app.match(/enterSubmits\(submitEmailMain\)/g)?.length).toBe(3);
    expect(app.match(/enterSubmits\(submitCode\)/g)?.length).toBe(2);
    expect(app).toContain("enterSubmits(submitForgot)");
  });
  test("5 Back + Skip lines translated in every language", () => {
    expect(app).toContain('{tp(lang, "Back")}');
    expect(app).not.toMatch(/>\s*\n\s*Back\s*\n\s*<\/button>/);
    const dir = join(root, "client/src/preLoginFull");
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "index.ts");
    expect(files.length).toBe(78);
    for (const f of files) {
      expect(readFileSync(join(dir, f), "utf8")).toContain('"Skip to main content":');
    }
  });
  test("6 footer Back lands on signup card", () => {
    expect(app).toContain('document.getElementById("signup")?.scrollIntoView({ behavior: "auto"');
    expect(app).not.toContain("savedHomeScroll");
  });
  test("9 wrong email refocuses email field", () => {
    expect(app).toContain('focusField("entry-email")');
    expect(app).toContain('focusField("email-addr")');
    expect(app).toContain('focusField("forgot-email")');
  });
  test("10 no unrecognised CSP directive", () => {
    expect(server).not.toContain('"prefetch-src');
  });
  test("12 More sheet Surveys + Level nahi (owner 2026-12-10, reaffirmed 2026-12-19)", () => {
    const dash = readFileSync(join(root, "client/src/Dashboard.tsx"), "utf8");
    expect(dash).toContain('t.id !== "surveys"');
    expect(dash).toContain('t.id !== "level"');
  });
  test("15 ad na khule alag message, 19 Live Chat public line", () => {
    const dash = readFileSync(join(root, "client/src/Dashboard.tsx"), "utf8");
    expect(dash).toContain('setPhase("noad")');
    expect(dash).toContain('t("The ad did not open. Click again.")');
    expect(dash).toContain('t("Public room — everyone can read this. Do not share personal details.")');
    expect(dash).not.toContain("Chat with TapOne team");
  });
  test("17 Roman Urdu ek jaisi + Heera, 18 balance ek source", () => {
    const dash = readFileSync(join(root, "client/src/Dashboard.tsx"), "utf8");
    const i18n = readFileSync(join(root, "client/src/i18n.ts"), "utf8");
    expect(dash).toContain("{t(d.title)}");
    expect(i18n).toContain('"Available balance": "Maujooda balance"');
    expect(dash).toContain("balanceCents={user?.balanceCents}");
  });
  test("20 notification amount, 21 minus pehle", () => {
    const actions = readFileSync(join(root, "server/src/actions.ts"), "utf8");
    const lib = readFileSync(join(root, "client/src/lib.tsx"), "utf8");
    expect(actions).toContain("Withdrawal request submitted — $");
    expect(actions).toContain("Withdrawal approved — ${amount}");
    expect(lib).toContain('const sign = value < 0 ? "-" : "";');
  });
  test("11 invite line unchanged (owner cancelled)", () => {
    const dash = readFileSync(join(root, "client/src/Dashboard.tsx"), "utf8");
    expect(dash).toContain("Invite friends with your link. When someone you invite takes their first withdrawal (minimum $5)");
  });
});
