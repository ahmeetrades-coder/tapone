// Click Ads arming/gate (extracted retest #20 so the homepage
// shell can preload the pop-under without bundling the whole
// Dashboard; behaviour unchanged).

// Ad code from Admin -> Click Ads (owner 2026-12-14): either a
// plain Smartlink URL (button opens it in a new tab) or a
// pop-under script tag (isolated in the sandboxed frame).
// Default is the owner's Adsterra Smartlink.
const CLICK_ADS_DEFAULT_CODE =
  "https://asiafilm.org/4/34578d425acf1f3da171957bc53362a7";
let clickAdsCode = CLICK_ADS_DEFAULT_CODE;
type ClickAdsConfig =
  | { kind: "link"; url: string }
  | { kind: "script"; src: string; attrs: Record<string, string> }
  | null;
function parseClickAdsCode(code: string): ClickAdsConfig {
  const trimmed = code.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.protocol === "http:" || url.protocol === "https:")
        return { kind: "link", url: url.href };
    } catch { return null; }
    return null;
  }
  const m = trimmed.match(/<script\b([^>]*)>/i);
  if (!m) return null;
  const attrs: Record<string, string> = {};
  for (const a of (m[1] ?? "").matchAll(/([\w-]+)\s*=\s*["']([^"']*)["']/g))
    if (a[1] && a[2] !== undefined) attrs[a[1].toLowerCase()] = a[2];
  if (!attrs.src) return null;
  try { new URL(attrs.src, location.href); } catch { return null; }
  return { kind: "script", src: attrs.src, attrs };
}
let clickAdsConfig: ClickAdsConfig = parseClickAdsCode(clickAdsCode);
const CLICK_ADS_SCRIPT_ID = "tapone-click-ads-popunder";
const CLICK_ADS_BUTTON_ATTR = "data-tapone-click-ads-button";

// Script isolation (fix #13): the pop-under script never runs in
// this page. It runs in a sandboxed frame (server /click-ads-frame,
// sandbox WITHOUT allow-same-origin = opaque origin), so it cannot
// read the user/admin tokens in localStorage or the session cookie
// mirror, nor touch this DOM. The frame is transparent and sized
// exactly over the Click Ad button while the section is clickable,
// so the tap lands inside the frame and the script's own handlers /
// overlay anchor receive the real trusted tap; the frame wrapper
// reports tap/pop/ready back via postMessage. Smartlink mode loads
// no frame and is unchanged.
let clickAdsFrameEl: HTMLIFrameElement | null = null;
let clickAdsFrameHoldUntilMs = 0;
let clickAdsMessageInstalled = false;

function removeClickAdsScript() {
  document.getElementById(CLICK_ADS_SCRIPT_ID)?.remove();
  clickAdsFrameEl = null;
  clickAdsFrameHoldUntilMs = 0;
}

function hideClickAdsFrame() {
  if (!clickAdsFrameEl) return;
  const el = clickAdsFrameEl.style;
  el.left = "0px";
  el.top = "0px";
  el.width = "1px";
  el.height = "1px";
  el.opacity = "0";
  el.pointerEvents = "none";
}

// Module-level pop-under controller (reliability fix 2026-12-12).
// The script is armed once when the signed-in dashboard mounts
// (preloaded long before the user reaches Click Ads), the guard
// stays installed for the whole signed-in session, and the Click
// Ads section only registers/unregisters its tap handler.
// After every finished click the script is re-injected fresh so
// the next tap always has a newly loaded script ready (a script
// that spent itself on the previous pop, or failed to load, used
// to leave later taps dead). A failed load retries on its own.
let clickAdsScriptStatus: "idle" | "loading" | "ready" | "failed" = "idle";
// True once a Click Ad tap has been let through to the current
// script load — that load may have spent itself on the pop.
let clickAdsScriptSpent = false;
let clickAdsRetryTimer: number | null = null;


let clickAdsPopSignalAtMs = 0;
// The frame wrapper reports the pop (window.open result, overlay
// anchor click, or Monetag's transient iframe) via postMessage.
export function noteClickAdsPopSignal() {
  clickAdsPopSignalAtMs = Date.now();
}

// Set by the Click Ads section while open: a tap reported by the
// isolated frame starts the same countdown/mint flow.
let clickAdsOverlayTapHandler: (() => boolean) | null = null;

export function hideClickAdsOverlay() {
  hideClickAdsFrame();
}

// Position the isolated ad frame exactly over the Click Ad button,
// or hide it. `wantVisible` is the section's clickable-state
// decision; a short hold after the tap keeps the frame in place
// until the full tap sequence (pointerdown -> click) has landed
// inside it, so the script/anchor can open the ad. In every other
// state the frame is 1x1 with pointer-events none and can neither
// intercept taps nor fire.
export function syncClickAdsOverlay(wantVisible: boolean) {
  const frame = clickAdsFrameEl;
  if (!frame || clickAdsConfig?.kind !== "script") return;
  const held = Date.now() < clickAdsFrameHoldUntilMs;
  const button = document.querySelector<HTMLElement>(
    `[${CLICK_ADS_BUTTON_ATTR}]`,
  );
  if ((!wantVisible && !held) || !button) {
    hideClickAdsFrame();
    return;
  }
  const rect = button.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) {
    hideClickAdsFrame();
    return;
  }
  const el = frame.style;
  el.position = "fixed";
  el.left = `${rect.left}px`;
  el.top = `${rect.top}px`;
  el.width = `${rect.width}px`;
  el.height = `${rect.height}px`;
  el.margin = "0";
  el.padding = "0";
  el.display = "block";
  el.visibility = "visible";
  el.opacity = "0";
  el.overflow = "hidden";
  el.border = "0";
  el.borderRadius = "9999px";
  el.pointerEvents = "auto";
  el.cursor = "pointer";
  el.background = "transparent";
  el.zIndex = "2147483647";
}


function installClickAdsGate() {
  // The script is isolated in the sandboxed frame (fix #13), so
  // there is no same-origin handler gating to do in this page any
  // more. All that crosses the boundary is the frame wrapper's
  // postMessage reports, accepted only from our own frame window.
  if (clickAdsMessageInstalled) return;
  clickAdsMessageInstalled = true;
  window.addEventListener("message", (event: MessageEvent) => {
    if (!clickAdsFrameEl || event.source !== clickAdsFrameEl.contentWindow)
      return;
    const data = event.data as
      | { taponeClickAds?: unknown; eventType?: unknown }
      | null;
    if (!data || typeof data !== "object") return;
    if (data.taponeClickAds === "tap") {
      // Keep the frame over the button until the tap sequence
      // finishes inside it, then start the same countdown/mint
      // flow the button tap used to start.
      clickAdsFrameHoldUntilMs = Date.now() + 1200;
      clickAdsOverlayTapHandler?.();
    } else if (data.taponeClickAds === "pop") {
      noteClickAdsPopSignal();
    } else if (data.taponeClickAds === "ready") {
      clickAdsScriptStatus = "ready";
    } else if (data.taponeClickAds === "failed") {
      clickAdsScriptStatus = "failed";
      if (clickAdsRetryTimer !== null)
        window.clearTimeout(clickAdsRetryTimer);
      clickAdsRetryTimer = window.setTimeout(() => {
        clickAdsRetryTimer = null;
        if (clickAdsFrameEl && clickAdsConfig?.kind === "script")
          injectClickAdsScript();
      }, 4000);
    }
  });
}

function injectClickAdsScript() {
  installClickAdsGate();
  removeClickAdsScript();
  if (clickAdsConfig?.kind !== "script") {
    clickAdsScriptStatus = "idle";
    return;
  }
  clickAdsScriptStatus = "loading";
  clickAdsScriptSpent = false;
  const frame = document.createElement("iframe");
  frame.id = CLICK_ADS_SCRIPT_ID;
  frame.title = "";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // No allow-same-origin: opaque origin, so the ad script cannot
  // read this page's localStorage/cookies/DOM (fix #13). Popups
  // are allowed so its tap can open the advertiser tab, escaping
  // the sandbox like a normal link target=_blank.
  frame.setAttribute(
    "sandbox",
    "allow-scripts allow-popups allow-popups-to-escape-sandbox",
  );
  frame.setAttribute("referrerpolicy", "origin");
  // Fresh load every arm/re-arm so a spent script is replaced;
  // the server reads the current Admin code for the frame.
  frame.src = `/click-ads-frame?r=${Date.now()}`;
  frame.style.cssText =
    "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;" +
    "border:0;pointer-events:none;background:transparent;z-index:2147483647";
  document.body.appendChild(frame);
  clickAdsFrameEl = frame;
}

export function ensureClickAdsArmed(code?: string) {
  installClickAdsGate();
  if (code !== undefined && code !== clickAdsCode) {
    clickAdsCode = code;
    clickAdsConfig = parseClickAdsCode(code);
    removeClickAdsScript();
    clickAdsScriptStatus = "idle";
    if (clickAdsConfig?.kind !== "script") {
      // Smartlink / empty code: no frame, nothing in the way of
      // ordinary click/scroll anywhere.
      return;
    }
    injectClickAdsScript();
    return;
  }
  if (clickAdsConfig?.kind !== "script") {
    return;
  }
  if (
    clickAdsScriptStatus === "idle" ||
    clickAdsScriptStatus === "failed" ||
    !document.getElementById(CLICK_ADS_SCRIPT_ID)
  )
    injectClickAdsScript();
}

// Fresh script for the next tap, injected right after a click
// finishes so it has the whole idle time to load.
export function rearmClickAdsScript() {
  if (clickAdsConfig?.kind === "script") injectClickAdsScript();
}

export function disarmClickAds() {
  // Removing the frame removes the script with it — nothing of
  // the ad network stays alive in this page.
  clickAdsOverlayTapHandler = null;
  if (clickAdsRetryTimer !== null) {
    window.clearTimeout(clickAdsRetryTimer);
    clickAdsRetryTimer = null;
  }
  removeClickAdsScript();
  clickAdsScriptStatus = "idle";
}


// Accessors for the Click Ads section (retest #20: this module is
// imported by the homepage shell for preload, Dashboard is lazy).
export function getClickAdsConfig(): ClickAdsConfig { return clickAdsConfig; }
export function getClickAdsPopSignalAtMs(): number { return clickAdsPopSignalAtMs; }
export function isClickAdsScriptSpent(): boolean { return clickAdsScriptSpent; }
export function markClickAdsScriptSpent(): void { clickAdsScriptSpent = true; }
export function getClickAdsScriptStatus(): string { return clickAdsScriptStatus; }
export function setClickAdsOverlayTapHandler(h: (() => boolean) | null): void { clickAdsOverlayTapHandler = h; }
