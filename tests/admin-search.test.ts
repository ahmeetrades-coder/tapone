// Admin search complete (owner order 2026-12-18 #7): every Admin tab
// and every important control is findable; a future tab/section
// without a search entry fails here.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ADMIN_SEARCH_ENTRIES, searchAdmin } from "../client/src/adminSearch";

describe("admin search coverage", () => {
  test("every Admin tab has a search entry", () => {
    const admin = readFileSync("client/src/Admin.tsx", "utf8");
    const tabsBlock = admin.slice(admin.indexOf("const ADMIN_TABS"), admin.indexOf("];", admin.indexOf("const ADMIN_TABS")));
    const tabIds = [...tabsBlock.matchAll(/\{ id: "([^"]+)"/g)].map((m) => m[1]);
    expect(tabIds.length).toBeGreaterThanOrEqual(23);
    for (const id of tabIds) {
      expect(ADMIN_SEARCH_ENTRIES.some((e) => e.tab === id), `tab ${id}`).toBe(true);
    }
  });
  test("every anchor exists in Admin source", () => {
    const src =
      readFileSync("client/src/Admin.tsx", "utf8") +
      readFileSync("client/src/PromoterPanelsAdmin.tsx", "utf8");
    for (const e of ADMIN_SEARCH_ENTRIES) {
      if (e.anchor) expect(src.includes(`id="${e.anchor}"`), `${e.label} -> ${e.anchor}`).toBe(true);
    }
  });
  test("owner queries find the right place", () => {
    const cases: [string, string][] = [
      ["ad code", "click-ads"],
      ["network hisaab", "click-ads"],
      ["totp", "settings"],
      ["two factor", "settings"],
      ["vpn", "users"],
      ["face delete", "face"],
      ["social links", "settings"],
      ["team helper", "team"],
      ["health link", "settings"],
      ["route words", "settings"],
      ["backup", "overview"],
      ["carousel games", "settings"],
      ["security question", "settings"],
      ["global daily cap", "click-ads"],
    ];
    for (const [q, tab] of cases) {
      const hits = searchAdmin(q);
      expect(hits.length, q).toBeGreaterThan(0);
      expect(hits[0]!.tab, q).toBe(tab);
    }
  });
});
