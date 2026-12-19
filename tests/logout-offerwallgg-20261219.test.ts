import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const admin = readFileSync("client/src/Admin.tsx", "utf8");
const server = readFileSync("server/src/server.ts", "utf8");
const actions = readFileSync("server/src/actions.ts", "utf8");

describe("owner 2026-12-19: ek Logout + Offerwall.GG gaya", () => {
  test("Admin mein Logout sirf ek (upar wala), neeche wala gaya", () => {
    const buttons = admin.match(/aria-label="Log out of the admin panel"/g) ?? [];
    expect(buttons.length).toBe(1);
    expect(admin).toContain("neeche wala Logout hata diya");
    // Upar wala globe ke saamne hi hai.
    expect(admin).toContain("AdminLangGlobe");
  });
  test("Offerwall.GG callback + card boot par saaf, history nahi chhedte", () => {
    expect(server).toContain("removeDroppedOfferwallGg");
    expect(server).toContain("DELETE FROM partner_callbacks");
    expect(server).toContain("DELETE FROM content_items");
    expect(server).not.toContain("DELETE FROM postbacks");
  });
  test("Offerwall.GG dobara add nahi ho sakta", () => {
    const blocks = actions.match(/Offerwall\.GG was removed/g) ?? [];
    expect(blocks.length).toBe(2);
  });
});

describe("owner 2026-12-19: 3 + 4", () => {
  test("Partner Callbacks par lambi English nahi, choti baat hai", () => {
    expect(admin).not.toContain("Connect any new offerwall or survey partner (CPX Research, BitLabs, anyone)");
    expect(admin).toContain("Naya partner yahan se jodein");
  });
  test("Big server checklist band box mein, Maintenance button bahar", () => {
    expect(admin).toContain("Big server transfer checklist — Kholo ▼");
    expect(admin).toContain("<details>");
    expect(admin).toContain("Maintenance mode:");
  });
});

describe("owner 2026-12-19: keep-alive warning jhooti thi", () => {
  test("keep-alive homepage visit stamp lagata hai, aam visit nahi", () => {
    expect(server).toContain("stampKeepAliveVisit");
    expect(server).toContain('url.searchParams.get("tapone-keepalive") === "1"');
  });
});
