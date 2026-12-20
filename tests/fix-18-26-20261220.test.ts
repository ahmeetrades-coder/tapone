import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { searchAdmin } from "../client/src/adminSearch";
import { matchesSwitchSearch, normalizeHidden } from "../client/src/siteControls";
import { rateForCurrency } from "../server/src/currencies";

const admin = readFileSync("client/src/Admin.tsx", "utf8");
const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
const server = readFileSync("server/src/actions.ts", "utf8");
const serverTs = readFileSync("server/src/server.ts", "utf8");
const backup = readFileSync("server/src/backup.ts", "utf8");

describe("fix 18-26 (2026-12-20)", () => {
  test("18 face waiting badge count server se aata hai", () => {
    expect(server).toContain("pendingFaceVerifications");
    expect(admin).toContain("stats.pendingFaceVerifications");
    expect(admin).toContain('t.id === "face"');
  });
  test("19 login ke zaroori hisse Google ke saath band nahi hotay", () => {
    for (const id of ["auth.entry-email-box","auth.continue-button","auth.password-box","auth.submit-button"]) {
      expect(normalizeHidden([id, "auth.google-button"])).not.toContain(id);
    }
    expect(server).toContain('"auth.password-box", "auth.google-button"');
  });
  test("20 admin search logout par ghalat result nahi deta", () => {
    const labels = searchAdmin("logout").map((e) => e.label);
    expect(labels).not.toContain("Withdraw Methods");
    expect(labels).not.toContain("Audit Log");
    expect(searchAdmin("backup").length).toBeGreaterThan(0);
  });
  test("21 site controls search: privacy footer, logout, ek harf", () => {
    const privacy = { id: "footer.privacy-policy", group: "Footer", label: "Privacy Policy link" };
    expect(matchesSwitchSearch(privacy, "privacy footer")).toBe(true);
    const signout = { id: "dash.signout.more", group: "Dashboard — Shell", label: "Sign out (More menu)" };
    expect(matchesSwitchSearch(signout, "logout")).toBe(true);
    expect(matchesSwitchSearch(privacy, "a")).toBe(false);
  });
  test("22 account language pre-login choice ko sync karti hai", () => {
    expect(dash).toContain('localStorage.setItem("tapone.preLoginLanguage", lang)');
  });
  test("23 rate missing ho to snapshot rate, 1 nahi", () => {
    expect(rateForCurrency({}, "PKR")).toBeGreaterThan(200);
    expect(rateForCurrency({ PKR: 280 }, "PKR")).toBe(280);
    expect(rateForCurrency({}, "USD")).toBe(1);
  });
  test("24 bottom nav naam 2 lines par rukta hai", () => {
    expect(dash).toContain("line-clamp-2");
  });
  test("26 held badge faislay tak rehta hai", () => {
    expect(server).toContain("badge tab kholne se gayab nahi hoga");
    expect(server).not.toContain("gt(schema.postbacks.id, postbacksLastReviewedId)");
  });
  test("47 login 4 parallel, halke kaam light lane mein", () => {
    expect(server).toContain("auth: 4");
    expect(server).toContain('"clickAdHeartbeat"');
    expect(server).toContain('"setLanguage"');
    expect(server).toContain("eq(schema.users.nameChanges, user.nameChanges)");
  });
  test("48 VPN flag Admin se clear ho sakta hai", () => {
    expect(server).toContain("adminClearVpnFlag");
    expect(admin).toContain("Clear VPN flag");
  });
  test("49 backup har 6 ghantay, 28 copies", () => {
    expect(backup).toContain("6 * 60 * 60 * 1000");
    expect(backup).toContain("SCHEDULED_BACKUP_KEEP = 28");
  });
  test("50/55 static JS/CSS gzip hoti hai", () => {
    expect(serverTs).toContain("Bun.gzipSync");
    expect(serverTs).toContain('"content-encoding": "gzip"');
  });
  test("52 check-in total SQL sum, 1000 hadd nahi", () => {
    expect(server).toContain("totalCheckinCents: Number(checkinTotal?.n ?? 0)");
  });
  test("54 face candidates hadd 5000", () => {
    expect(server).toContain(".limit(5000)");
  });
});
