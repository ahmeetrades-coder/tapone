// Audit 83 (owner order 2026-12-20): plain /health permanent —
// 16 Jan 2027 wali deadline khatam, keep-alive kabhi nahi tootega.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const server = readFileSync("server/src/server.ts", "utf8");
const actions = readFileSync("server/src/actions.ts", "utf8");
const adminUi = readFileSync("client/src/PromoterPanelsAdmin.tsx", "utf8");

describe("83 health link permanent", () => {
  test("plain /health hamesha jawab, grace/deadline nahi", () => {
    expect(server).toContain(
      'return word === "health" || word === healthLinkWord();',
    );
    expect(server).not.toContain("HEALTH_GRACE_MS");
    expect(server).not.toContain("healthGraceUntil");
    expect(actions).not.toContain("HEALTH_GRACE_MS");
    expect(actions).toContain("healthGraceUntil: null,");
  });
  test("plain par sirf basic status, full detail secret word par", () => {
    expect(server).toContain("function serveHealth(req: Request, detailed: boolean)");
    expect(server).toContain(": { status, time: new Date().toISOString() },");
    expect(server.match(/serveHealth\(req, \(healthMatch\[1\] \?\? ""\) === healthLinkWord\(\)\)/g)?.length).toBe(2);
  });
  test("Admin mein deadline warning nahi, permanent note hai", () => {
    expect(adminUi).toContain("answers permanently with basic status");
    expect(adminUi).not.toContain("healthGraceUntil");
    expect(adminUi).not.toContain("after it, /health");
  });
});
