// Show/Hide switches (owner order 2026-12-19): Admin → Site Controls
// mein har choti-bari cheez ka switch. Har cheez Gate (id/group/label props)
// mein lapeti hai; id/group/label hi registry hai
// (siteControlsRegistry.ts inhi se banta hai — naya Gate lagao to
// registry dobara banao, test pakad lega).
//
// Hide = sirf dikhna band. Peeche ka kaam, data, paisa, recording
// sab chalta rehta hai. Gate koi wrapper element nahi banata
// (fragment), is liye layout bilkul same rehta hai jab Show ho.
//
// Controls ek global store mein hain taake har component ko prop na
// dena pare: App (public-home), Dashboard (home) aur Admin
// (overview settings) jahan se mile wahan setVisibilityControls()
// kar dete hain. Aakhri config localStorage mein cache hoti hai taake
// agli visit par hidden cheez flash na ho.
import { useSyncExternalStore, type ReactNode } from "react";
import {
  defaultSiteControls,
  isShown,
  normalizeSiteControls,
  type SiteControls,
} from "./siteControls";

const CACHE_KEY = "tapone3.siteControls";

function loadCached(): SiteControls {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (raw) return normalizeSiteControls(JSON.parse(raw));
  } catch {
    /* storage unavailable / corrupt — everything visible */
  }
  return defaultSiteControls();
}

let current: SiteControls =
  typeof window !== "undefined" ? loadCached() : defaultSiteControls();
const listeners = new Set<() => void>();

export function setVisibilityControls(raw: unknown): void {
  if (raw === undefined || raw === null) return;
  const next = normalizeSiteControls(raw);
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(next));
  } catch {
    /* cache is best-effort */
  }
  for (const fn of listeners) fn();
}

export function useVisibilityControls(): SiteControls {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
    () => current,
  );
}

export function useShown(id: string): boolean {
  const c = useVisibilityControls();
  return isShown(c, id);
}

// group/label sirf registry ke liye hain (Admin list mein naam);
// render par koi asar nahi.
export function Gate({
  id,
  children,
}: {
  id: string;
  group: string;
  label: string;
  children: ReactNode;
}) {
  const shown = useShown(id);
  return shown ? <>{children}</> : null;
}
