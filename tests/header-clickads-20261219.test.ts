// Live owner screenshots 2026-12-19: (1) pre-login header at
// 414px showed "TapOn" — the 400px breakpoint upsized wordmark +
// globe (44px) + fixed buttons past the screen, globe overlapping
// the final "e". Compact sizes must hold until 480px, globe small
// fixed. (2) Click Ads red "Request did not match the action's
// fields." — away stamp raced the /click-ad-go hit, was refused,
// never retried, and completeClickAd was sent an empty challenge.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const app = readFileSync("client/src/App.tsx", "utf8");
const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
const liveFeed = readFileSync("client/src/LiveFeed.tsx", "utf8");

describe("header 2026-12-19", () => {
  test("compact wordmark/globe/buttons hold until 480px", () => {
    expect(app).toContain("min-[480px]:text-xl");
    // Owner 2026-12-19 (dusri dafa): globe circle/icon halka sa
    // chhota — mobile 28px, laptop 36px, icon 16px; Sign in /
    // Start earning buttons (44px) se halka chhota, overlap nahi.
    const header = app.slice(app.indexOf("<header"), app.indexOf("</header>"));
    expect(header).toContain("aspect-square h-7 w-7 min-h-0 min-w-0 flex-none items-center justify-center rounded-full");
    expect(header).toContain("min-[480px]:h-9 min-[480px]:w-9");
    expect(header).toContain('Icons.globe("block h-4 w-4 flex-none")');
    expect(header).not.toContain("min-[480px]:h-11 min-[480px]:w-11");
    // The old 400px upsize that overflowed 414px phones is gone
    // from the header controls.
    expect(header).not.toContain("min-[400px]:h-11");
    expect(header).not.toContain("min-[400px]:flex-none");
    expect(header).not.toContain("min-[430px]:px-4");
  });
  test("wordmark text never shrinks/cuts", () => {
    expect(app).toContain('"shrink-0 text-base');
    expect(app).toContain("whitespace-nowrap font-display");
  });
  test("language change never moves the logo (RTL pin)", () => {
    // Owner 2026-12-19: switching language made the top logo
    // vanish/move — RTL languages mirrored the whole header.
    // Wordmark + pre-login header + dashboard top bar are LTR-pinned.
    const wordmark = app.slice(app.indexOf("export function Wordmark"), app.indexOf("export function Wordmark") + 2400);
    expect(wordmark).toContain('dir="ltr"');
    expect(app).toContain('<header dir="ltr" className="sticky top-0 z-40');
    expect(dash).toContain('<header dir="ltr" className="sticky top-0 z-30');
  });
});

describe("faq button removed 2026-12-19", () => {
  test("no Start earning now button under FAQ", () => {
    const faq = app.slice(app.indexOf('"Frequently asked questions"'), app.indexOf('"Live cashout"'));
    expect(faq).not.toContain("Start earning now");
    expect(faq).not.toContain('href="#signup"');
  });
});

describe("footer pages open at top 2026-12-19", () => {
  test("every About/Info link scrolls to top, footer page to footer page too", () => {
    // Owner: footer pages opened from below. The scroll effect was
    // keyed on the footerPageOpen boolean only, so moving from one
    // footer page to another never re-ran it.
    expect(app).toContain("}, [footerPageOpen, hash]);");
    expect(app).not.toContain("}, [footerPageOpen]);");
    // Same page's link tapped again (hash unchanged) also goes top.
    expect(app).toContain("if (hash === nextHash) { scrollPageToTop(); return; }");
    // All 8 footer links go through openFooterPage/openLegal.
    for (const h of ["#/faq", "#/cookies", "#/forum", "#/testimonials", "#/support", "#/careers"]) {
      expect(app).toContain(`openFooterPage("${h}")`);
    }
    expect(app).toContain('openLegal("privacy")');
    expect(app).toContain('openLegal("terms")');
  });
  test("back from footer page B goes straight to Sign up/Login, not page A", () => {
    // Owner 2026-12-19: home → Info A → footer link → Info B → Back
    // landed on A. Footer→footer must replace the history entry.
    expect(app).toContain("window.history.replaceState(null, \"\", nextHash)");
    expect(app).toContain("openedFooterFromHome");
  });
});

describe("click ads 2026-12-19", () => {
  test("away stamp retries the ad-open race", () => {
    expect(dash).toContain("attempt < 9");
    expect(dash).toContain("awayStampedAtMs");
  });
  test("empty completeChallenge is never sent", () => {
    const guard = dash.indexOf("if (!active.completeChallenge)");
    const call = dash.indexOf("api.completeClickAd({");
    expect(guard).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(guard);
  });
});

describe("no withdraw button under top 100 2026-12-19", () => {
  test("Live Cashout tab has no Withdraw button below TopEarnersList", () => {
    // Owner 2026-12-19: a Withdraw button sat under Top 100 that he
    // never asked for. Withdraw stays in its own tab only.
    const tab = liveFeed.slice(liveFeed.indexOf("export function LiveCashoutTab"));
    expect(tab).not.toContain('t("Withdraw")');
    expect(tab).not.toContain("onWithdraw");
    expect(dash).toContain("<LiveCashoutTab />");
    expect(dash).not.toContain("LiveCashoutTab onWithdraw");
    // The real Withdraw tab/button elsewhere is untouched.
    expect(dash).toContain('{ id: "withdraw", label: "Withdraw"');
  });
});
