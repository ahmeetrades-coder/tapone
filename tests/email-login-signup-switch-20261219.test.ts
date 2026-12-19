import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const app = readFileSync("client/src/App.tsx", "utf8");

describe("email Log in / Sign up switch", () => {
  test("login page right Sign up, signup page right Sign in match, click switch", () => {
    expect(app).toContain(
      'setEmailMode(emailMode === "login" ? "signup" : "login");',
    );
    expect(app).toContain(
      '{emailMode === "login" ? tp(lang, "Sign up") : tp(lang, "Sign in")}',
    );
    expect(app).toContain('hover:text-white ms-auto');
    expect(app).not.toContain('"order-first"');
  });

  test("email check wala auto scene waisa hi hai: account wala login, naya signup", () => {
    expect(app).toContain(
      'setEmailMode(result.next === "login" ? "login" : "signup");',
    );
  });
});
