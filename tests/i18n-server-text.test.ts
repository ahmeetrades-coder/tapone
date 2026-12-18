// #4 guard: server-written History/bell texts translate at display
// time; known hardcoded labels stay in dictionaries.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DICT, t } from "../client/src/i18n";

describe("server text translation", () => {
  test("history note patterns translate, names/amounts kept", () => {
    expect(t("hi", "Level Reward — Gold (Level 5)")).toContain("Level 5");
    expect(t("hi", "TheoremReach survey completed")).not.toBe("TheoremReach survey completed");
    expect(t("hi", "Withdrawal requested via PayPal")).toContain("PayPal");
    expect(t("hi", "Redeem code ABC123")).toContain("ABC123");
    expect(t("hi", "Daily Contest prize — Rank #2 — 2026-12-18")).toContain("#2");
    expect(t("hi", "Admin ka custom note xyz")).toBe("Admin ka custom note xyz");
  });
  test("banner/day/yesterday/label keys exist", () => {
    for (const k of ["DAILY", "WEEKLY", "Day {0}", "Yesterday", "Redeem code", "Facebook username", "Earn {0} within 24 hours", "Links are not allowed in Live Chat — message only."]) {
      expect(DICT["ur-Latn"]![k], k).toBeTruthy();
    }
  });
  test("no hardcoded DAILY/WEEKLY/Day label rendering left", () => {
    const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
    expect(dash).toContain('t(period)');
    expect(dash).toContain('tf("Day {0}", i + 1)');
    expect(dash).not.toContain("{day.label}");
  });
});
