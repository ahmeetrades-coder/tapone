// Demo45 (owner approved 2026-12-19): currency avatar menu mein
// shift — click par har option flag ke saath, text black (yellow/
// orange nahi). Profile ke andar currency row nahi rahi; options
// server se IP/country match (user.currencyOptions) waisay hi.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const dash = readFileSync("client/src/Dashboard.tsx", "utf8");

describe("demo45 currency dropdown 2026-12-19", () => {
  test("avatar menu currency row flag + chevron, click opens options", () => {
    expect(dash).toContain("const [avatarCurOpen, setAvatarCurOpen] = useState(false);");
    expect(dash).toContain("aria-expanded={avatarCurOpen}");
    const start = dash.indexOf("aria-expanded={avatarCurOpen}");
    const block = dash.slice(start, dash.indexOf('translate(lang, "Theme")', start));
    // Har option flag image ke saath (header row + options)
    expect(block).toContain("FlagImg");
    expect(block).toContain("opt.flag");
    expect(block).toContain("currencyOptions");
    expect(block).toContain("api.setCurrency({ token, currency: opt.code })");
    // Text black — yellow/orange nahi
    expect(block).toContain("text-[var(--text)]");
    expect(block).not.toContain("text-[#f77419]");
    expect(block).not.toContain("text-[#ff8d32]");
    expect(block).not.toContain("text-yellow");
    expect(block).not.toContain("text-orange");
  });
  test("Profile ke andar currency row nahi, Password row hai", () => {
    const profile = dash.slice(dash.indexOf("function ProfileTab("));
    expect(profile).not.toContain("curOpen");
    expect(profile).not.toContain('t("Currency")');
    expect(profile).toContain('t("Password")');
    expect(profile).toContain('t("Language")');
  });
});
