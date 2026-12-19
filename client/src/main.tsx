import { spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initTheme } from "./lib";
import "./theme.css";

initTheme();

// Speed (owner 2026-12-19): tabs foran khulain. Default React Query
// staleTime 0 + gcTime 5min tha: har tab dobara kholnay par refetch,
// 5 minute baad cache gayab = phir loading spinner. Ab data 30s fresh,
// cache 30 minute rehta hai — tab click par purana data foran dikhta
// hai, peechay fresh aa jata hai. Jin queries ko hamesha fresh chahiye
// (withdraw-info, site-version, live chat) un par apna override hai.
spaceQueryClient.setDefaultOptions({
  queries: {
    staleTime: 30_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  },
});

// #27: after a redeploy, an old open tab can ask for an Admin/Promoter
// chunk that no longer exists (404) and React would leave a white
// screen. Catch it: chunk-load failures reload once (fresh index =
// fresh chunk names; a 60s guard stops any reload loop), anything
// else shows a plain reload card instead of a blank page.
const CHUNK_RELOAD_KEY = "tapone-chunk-reload-at";

function isChunkLoadError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /chunk|dynamically imported module|importing a module script failed|failed to fetch/i.test(msg);
}

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(error: unknown) {
    if (!isChunkLoadError(error)) return;
    try {
      const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) ?? 0);
      if (Date.now() - last < 60_000) return;
      sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    } catch { return; }
    window.location.reload();
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div style={{ minHeight: "100dvh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, background: "var(--bg, #fff8f1)", fontFamily: "system-ui, sans-serif" }}>
        <div style={{ textAlign: "center", maxWidth: 360 }}>
          <p style={{ fontSize: 20, fontWeight: 700, color: "var(--text, #333)" }}>TapOne updated</p>
          <p style={{ marginTop: 8, fontSize: 14, color: "var(--dim, #666)" }}>This page is from an older version. Reload to get the latest one — your account and balance are safe.</p>
          <button type="button" onClick={() => window.location.reload()} style={{ marginTop: 16, padding: "12px 28px", borderRadius: 999, border: "none", background: "#f77419", color: "#fff", fontSize: 15, fontWeight: 700, cursor: "pointer" }}>Reload</button>
        </div>
      </div>
    );
  }
}

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// If you edit this file: keep `<QueryClientProvider client={spaceQueryClient}>`
// wrapping the app (every space shares the SDK's QueryClient), and keep
// BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div. The SDK styles select on
// `.hatch-space-root[data-hatch-space-root]` to apply mobile safe-area
// insets (notches, gesture bars, etc.), correct viewport sizing, and the
// hosting header/chrome offsets — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
