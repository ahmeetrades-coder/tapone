import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { SITE_CONTROL_REGISTRY } from "../client/src/siteControlsRegistry";
import {
  LOCKED_SWITCHES,
  isShown,
  normalizeHidden,
  normalizeSiteControls,
} from "../client/src/siteControls";

// Owner order 2026-12-19: Site Controls mein har choti-bari cheez ka
// Show/Hide switch — Sign up/Log in, Dashboard aur Admin Panel ke
// andar ki cheezein bhi. Hide = sirf dikhna band, kaam chalta rahe.

function scanGates(): Map<string, { group: string; label: string }> {
  const byId = new Map<string, { group: string; label: string }>();
  for (const file of readdirSync("client/src").filter((f) => f.endsWith(".tsx"))) {
    const text = readFileSync(`client/src/${file}`, "utf8");
    for (const m of text.matchAll(/<Gate\b([^>]*)>/g)) {
      const props: Record<string, string> = {};
      for (const p of m[1].matchAll(/(id|group|label)="([^"]*)"/g)) props[p[1]] = p[2];
      expect(props.id, `${file}: Gate without id`).toBeTruthy();
      expect(props.group, `${file}: Gate ${props.id} without group`).toBeTruthy();
      expect(props.label, `${file}: Gate ${props.id} without label`).toBeTruthy();
      const prev = byId.get(props.id);
      if (prev) {
        expect(prev.group).toBe(props.group);
        expect(prev.label).toBe(props.label);
      }
      byId.set(props.id, { group: props.group, label: props.label });
    }
  }
  return byId;
}

describe("Site Controls har cheez ka switch (2026-12-19)", () => {
  test("registry har Gate se milti hai, koi switch bina cheez ke nahi", () => {
    const gates = scanGates();
    const registryIds = new Set(SITE_CONTROL_REGISTRY.map((e) => e.id));
    expect(registryIds.size).toBe(SITE_CONTROL_REGISTRY.length);
    for (const id of gates.keys()) expect(registryIds.has(id), `registry missing ${id}`).toBe(true);
    for (const id of registryIds) expect(gates.has(id), `Gate missing ${id}`).toBe(true);
    for (const e of SITE_CONTROL_REGISTRY) {
      expect(gates.get(e.id)?.group).toBe(e.group);
      expect(gates.get(e.id)?.label).toBe(e.label);
    }
  });

  test("kul switches 852 ya zyada (Gates + 15 tabs + 4 home blocks)", () => {
    expect(SITE_CONTROL_REGISTRY.length + 15 + 4).toBeGreaterThanOrEqual(852);
  });

  test("Privacy Policy aur Audit Log alag hide ho sakte hain", () => {
    const ids = new Set(SITE_CONTROL_REGISTRY.map((e) => e.id));
    expect(ids.has("footer.privacy-policy")).toBe(true);
    expect(ids.has("admin.tab.audit-log")).toBe(true);
  });

  test("locked switches kabhi hide nahi hotay", () => {
    const hidden = normalizeHidden([...LOCKED_SWITCHES, "footer.privacy-policy"]);
    for (const id of LOCKED_SWITCHES) expect(hidden).not.toContain(id);
    expect(hidden).toContain("footer.privacy-policy");
    const c = normalizeSiteControls({ hidden: [...LOCKED_SWITCHES] });
    for (const id of LOCKED_SWITCHES) expect(isShown(c, id)).toBe(true);
  });

  test("kam az kam ek login rasta / sign out / navigation hamesha rehta hai", () => {
    expect(normalizeHidden(["auth.email-route", "auth.google-button"])).not.toContain("auth.email-route");
    expect(
      normalizeHidden(["dash.signout.avatar", "dash.signout.more", "dash.signout.profile"]),
    ).not.toContain("dash.signout.avatar");
    expect(normalizeHidden(["dash.shell.bottom-nav", "dash.shell.sidebar"])).not.toContain(
      "dash.shell.bottom-nav",
    );
    // ek hide karna theek hai
    expect(normalizeHidden(["auth.google-button"])).toContain("auth.google-button");
  });

  test("ghalat/purani setting par sab visible (site blank nahi hoti)", () => {
    expect(normalizeHidden("nope")).toEqual([]);
    expect(normalizeHidden([42, "", "BAD ID!", null])).toEqual([]);
    const c = normalizeSiteControls({ hidden: "corrupt" });
    expect(c.hidden).toEqual([]);
    expect(isShown(c, "footer.privacy-policy")).toBe(true);
  });

  test("server bhi wohi locks lagata hai aur hidden save hota hai", () => {
    const server = readFileSync("server/src/actions.ts", "utf8");
    expect(server).toContain("normalizeHiddenSwitches");
    expect(server).toContain('"admin.tab.sitecontrols"');
    expect(server).toContain("hidden: z.array(z.string())");
    expect(server).toContain("siteControlsJson: z.string().max(200000)");
  });

  test("Admin tab hidden ho to menu/search se gayab, Site Controls locked", () => {
    const admin = readFileSync("client/src/Admin.tsx", "utf8");
    expect(admin).toContain("isShown(visControls, `admin.tab.${t.id}`)");
    expect(admin).toContain("allowedTabs={new Set(visibleTabs.map((t) => t.id))}");
  });
});
