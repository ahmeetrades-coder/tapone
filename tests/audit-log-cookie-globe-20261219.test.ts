import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const server = readFileSync("server/src/server.ts", "utf8");
const admin = readFileSync("client/src/Admin.tsx", "utf8");
describe("audit log cookie + admin globe (owner 2026-12-19)", () => {
  test("direct Admin endpoints resolve cookie marker", () => {
    expect(server).toContain("function resolveAdminDirectToken");
    expect(server.split("resolveAdminDirectToken(req,").length - 1).toBe(3);
  });
  test("audit log loading timeout + retry", () => {
    expect(admin).toContain("AbortSignal.timeout(15_000)");
    expect(admin).toContain("Try again");
  });
  test("globe logout ke saamne side par, beech mein nahi", () => {
    expect(admin).toContain('ms-auto flex items-center gap-2.5');
    const i = admin.indexOf("ms-auto flex items-center gap-2.5");
    expect(admin.slice(i, i + 400)).toContain("AdminLangGlobe");
    expect(admin.slice(i, i + 900)).toContain("Logout");
  });
});
