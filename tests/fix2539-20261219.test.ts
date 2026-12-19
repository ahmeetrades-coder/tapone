import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { maintenanceBlocksAction } from "../server/src/policy";
import { searchAdmin } from "../client/src/adminSearch";
import { translateAdminText } from "../client/src/adminLang";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const actions = read("server/src/actions.ts");
const admin = read("client/src/Admin.tsx");
const server = read("server/src/server.ts");
const dashboard = read("client/src/Dashboard.tsx");
const lib = read("client/src/lib.tsx");

describe("fix 25-39 + Admin language (2026-12-19)", () => {
  test("25 maintenance: callback held, gum nahi", () => {
    expect(maintenanceBlocksAction("partnerCallback")).toBe(false);
    expect(maintenanceBlocksAction("theoremReachCallback")).toBe(false);
    expect(actions).toContain('settings["maintenance_mode"] === "1") return holdForIneligible()');
    expect(admin).toContain("held in Admin → Postbacks, never lost");
  });
  test("26 helper announcement expiry form saaf", () => {
    expect(admin).toContain("required for helpers — maximum 30 days");
    expect(admin).toContain("Helper announcements must expire within 30 days — pick 1 to 30 days.");
  });
  test("27 reject/face confirm", () => {
    expect(admin).toContain("Reject ${fmt(w.amountCents)} withdrawal");
    expect(admin).toContain("Approve face verification for ${item.userName}?");
    expect(admin).toContain("Reject face verification for ${item.userName}?");
  });
  test("28 face bell sahi khabar", () => {
    expect(actions).toContain('"Your face verification was rejected. Please verify again."');
    expect(actions).toContain('held?.status === "awaiting_verification"');
  });
  test("29 held postback ghalat user block", () => {
    expect(actions).toContain("This postback belongs to a different user.");
  });
  test("30 chhoti raqam Admin handle", () => {
    expect(actions).toContain("subcentMicrocents: r.p.subcentMicrocents ?? 0");
    expect(admin).toContain("p.subcentMicrocents > 0");
  });
  test("31 partner hisaab Adsterra + entry theek", () => {
    expect(actions).toContain('ensure("Adsterra (Click Ads)")');
    expect(actions).toContain("adminUpdatePartnerReceipt");
    expect(admin).toContain("Partner accounts (ledger)");
  });
  test("32 Admin search sab mile", () => {
    expect(searchAdmin("partner ledger")[0]?.label).toContain("Partner accounts");
    expect(searchAdmin("maintenance")[0]?.label).toContain("Maintenance");
    expect(searchAdmin("email quota").length).toBeGreaterThan(0);
    expect(searchAdmin("ledgers").length).toBeGreaterThan(0);
  });
  test("33 settings save fail tab na phanse", () => {
    expect(admin).toContain("refreshSettingsVersion");
    expect(admin).toContain("Your typed values are kept here");
  });
  test("34 blocked promoter panel band", () => {
    expect(actions).toContain("blocked user ka panel bhi band");
    expect(actions).toContain("blocked user ki purani panel session bhi band");
  });
  test("35 games android/iPhone label", () => {
    expect(dashboard).toContain("platformLabel(item.platform)");
    expect(dashboard).toContain("Android + iPhone");
    expect(actions).toContain('platform: device === "iphone" ? ("ios" as const)');
  });
  test("36 maintenance message English key, translate hota hai", () => {
    expect(server).toContain("Maintenance is running — please try again in a little while. Your money will not be lost.");
    expect(server).not.toContain("Maintenance chal rahi hai");
  });
  test("37 token httpOnly cookie, storage marker", () => {
    expect(server).toContain("HttpOnly");
    expect(server).toContain("tapone3_session_http");
    expect(lib).toContain("COOKIE_TOKEN_MARKER");
    expect(lib).not.toContain("localStorage.setItem(SESSION_KEY, token)");
    expect(lib).not.toContain("localStorage.setItem(ADMIN_KEY, token)");
  });
  test("38 email quota serial + fail dobara", () => {
    expect(actions).toContain("runEmailSerial");
    expect(actions).toContain('lt(schema.emailDeliveries.attempts, 3)');
  });
  test("39 VPN pending scale", () => {
    expect(actions).toContain("desc(schema.users.totalEarnedCents)");
    expect(actions).toContain("limit = 500");
  });
  test("Admin English default, Roman Urdu option", () => {
    // Owner 2026-12-19: globe sirf Admin ke andar, login par nahi.
    expect(admin).toContain("AdminLangGlobe");
    expect(admin).not.toContain("AdminLangToggle");
    const login = admin.slice(admin.indexOf("function AdminLogin"));
    expect(login).not.toContain("AdminLangGlobe");
    expect(admin).toContain('Icons.globe("block h-[18px] w-[18px] flex-none")');
    // Admin login hang fix: language DOM sirf farq par badle,
    // warna MutationObserver loop page rok deta hai.
    const adminLang = read("client/src/adminLang.ts");
    expect(adminLang).toContain("if (node.data !== next) node.data = next;");
    expect(adminLang).not.toContain("node.data = lang ===");
    expect(admin).toContain('"Roman Urdu"');
    expect(translateAdminText("Partner accounts (ledger)")).toContain("hisaab");
    expect(translateAdminText("Save")).toContain("Save");
    // Roman Urdu lines Admin source mein nahi
    expect(admin).not.toContain("Kitna kamaya");
    expect(admin).not.toContain("baaki hisaab update ho gaya");
  });
  test("23/24/40 nahi chheda, Invite line same", () => {
    expect(dashboard).not.toContain("Surveys tab pehle");
  });
});
