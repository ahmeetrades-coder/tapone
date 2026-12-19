import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const app = readFileSync("client/src/App.tsx", "utf8");
const lib = readFileSync("client/src/lib.tsx", "utf8");
const index = readFileSync("client/index.html", "utf8");
const server = readFileSync("server/src/server.ts", "utf8");

describe("login reload Dashboard redirect (owner fix 2026-12-19)", () => {
  test("slow session verify (5s fallback ke baad bhi) Dashboard bhejta hai", () => {
    expect(app).not.toContain("const wasPending = !settled;");
    expect(app).toContain(
      'if (h === "" || h === "#/" || h === "#signup") navigate("#/app");',
    );
  });

  test("#signup reload par bhi verified session Dashboard jata hai", () => {
    expect(app).toContain('h === "#signup"');
  });

  test("marker mit jaye to presence hint cookie session verify karwata hai", () => {
    expect(lib).toContain('SESSION_PRESENT_COOKIE = "tapone3_session_present"');
    expect(lib).toContain("return COOKIE_TOKEN_MARKER;");
    expect(index).toContain("tapone3_session_present=1");
    expect(app).toContain("tapone3_session_present=1");
  });

  test("server presence hint lagata hai, signOut par saaf karta hai", () => {
    expect(server).toContain("presentCookieHeader(req, value !== null)");
    expect(server).toContain("presentCookieHeader(req, false)");
    // hint mein asli token kabhi nahi, sirf "1"
    expect(server).toContain('${present ? "1" : ""}');
  });

  test("sign-out ke baad marker + hint dono saaf, Dashboard redirect nahi", () => {
    expect(lib).toContain("max-age=0; SameSite=Lax`");
    expect(app).toContain("setSessionToken(null);");
  });
});
