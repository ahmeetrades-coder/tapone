// Retest #70: external dependencies used to be hard-coded string
// literals scattered through actions.ts / vpnDetect.ts — the site
// URL, mail sender, partner API endpoints, geo/FX/icon services.
// If any of them moves (domain change, partner endpoint migration,
// provider swap), fixing it meant a code edit + redeploy hunt.
//
// Now every one of them lives here with an environment override.
// Defaults are EXACTLY the values that were hard-coded before, so
// with no env set, behaviour is unchanged. Overrides must be
// https URLs (a typo or an http downgrade falls back to the
// default with a boot warning instead of silently breaking mail,
// callbacks or credits). Set them on the host (FadeHost →
// environment variables), then redeploy/restart once.
//
//   TAPONE_SITE_URL            public site origin (email links,
//                              TheoremReach signed-host check)
//   TAPONE_EMAIL_LOGO_URL      logo shown in branded user email
//   TAPONE_MAIL_FROM_NAME      sender display name
//   TAPONE_MAIL_FROM_EMAIL     sender address (must be a verified
//                              Resend domain or mail is refused)
//   HELP_EMAIL                 business inbox for help/support
//   RESEND_API_URL             mail API endpoint
//   FX_RATES_URL               USD exchange-rate endpoint
//   GEO_IP_URL_BASE            IP geolocation base (ipwho.is shape:
//                              GET <base>/<ip>)
//   SOCIAL_ICON_CDN_BASE       default social icon CDN base
//   GEMIAD_OFFERS_URL          GemiAd static offers endpoint
//   PUBSCALE_OFFERS_URL        PubScale offers endpoint
//   THEOREMREACH_API_BASE      TheoremReach publisher API base
//   CPX_OFFERS_URL             CPX Research offers endpoint
//   PROXYCHECK_API_BASE        proxycheck.io API base
//
// Deliberately NOT here: protocol constants that cannot move
// without a protocol change (Google tokeninfo/iss, CSP-pinned
// MediaPipe/flag CDNs in the client) and Admin-editable content
// (wall URLs, ad code, social links already live in Admin).

function envHttpsUrl(name: string, fallback: string): string {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) {
      console.warn(
        `[tapone] ${name} is not a plain https URL — using the default instead.`,
      );
      return fallback;
    }
    // No trailing slash: callers append paths/query themselves.
    return raw.replace(/\/+$/, "");
  } catch {
    console.warn(
      `[tapone] ${name} is not a valid URL — using the default instead.`,
    );
    return fallback;
  }
}

function envEmail(name: string, fallback: string): string {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  if (!/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(raw)) {
    console.warn(
      `[tapone] ${name} is not a valid email address — using the default instead.`,
    );
    return fallback;
  }
  return raw;
}

export const SITE_URL = envHttpsUrl(
  "TAPONE_SITE_URL",
  "https://www.tapone.store",
);
export const EMAIL_LOGO_URL = envHttpsUrl(
  "TAPONE_EMAIL_LOGO_URL",
  "https://raw.githubusercontent.com/ahmeetrades-coder/tapone/main/client/src/assets/squirrel-logo-small.webp",
);
export const MAIL_FROM_NAME =
  process.env.TAPONE_MAIL_FROM_NAME?.trim().slice(0, 60) || "TapOne";
export const MAIL_FROM_EMAIL = envEmail(
  "TAPONE_MAIL_FROM_EMAIL",
  "info@tapone.store",
);
export const MAIL_FROM = `${MAIL_FROM_NAME} <${MAIL_FROM_EMAIL}>`;
export const HELP_EMAIL = envEmail("HELP_EMAIL", "info@tapone.store");

export const RESEND_API_URL = envHttpsUrl(
  "RESEND_API_URL",
  "https://api.resend.com/emails",
);
export const FX_RATES_URL = envHttpsUrl(
  "FX_RATES_URL",
  "https://open.er-api.com/v6/latest/USD",
);
export const GEO_IP_URL_BASE = envHttpsUrl(
  "GEO_IP_URL_BASE",
  "https://ipwho.is",
);
export const SOCIAL_ICON_CDN_BASE = envHttpsUrl(
  "SOCIAL_ICON_CDN_BASE",
  "https://cdn.simpleicons.org",
);
export const GEMIAD_OFFERS_URL = envHttpsUrl(
  "GEMIAD_OFFERS_URL",
  "https://api.gemiwall.com/api/offers/static",
);
export const PUBSCALE_OFFERS_URL = envHttpsUrl(
  "PUBSCALE_OFFERS_URL",
  "https://api-ow.pubscale.com/v1/offer/api",
);
export const THEOREMREACH_API_BASE = envHttpsUrl(
  "THEOREMREACH_API_BASE",
  "https://api.theoremreach.com/api/publishers/v1",
);
export const CPX_OFFERS_URL = envHttpsUrl(
  "CPX_OFFERS_URL",
  "https://offers.cpx-research.com/index.php",
);
export const PROXYCHECK_API_BASE = envHttpsUrl(
  "PROXYCHECK_API_BASE",
  "https://proxycheck.io/v2",
);

/**
 * Hosts a signed partner callback URL may legitimately carry:
 * the configured site host plus its www/root twin, so moving
 * TAPONE_SITE_URL moves the TheoremReach host check with it
 * instead of leaving the old domain baked into the verifier.
 */
export function allowedSiteHosts(): Set<string> {
  const host = new URL(SITE_URL).hostname.toLowerCase();
  const twin = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
  return new Set([host, twin]);
}

// Retest #71: retention windows (days) for housekeeping prunes.
// Env-tunable per rule with a sane floor, so a typo can never
// turn retention into "delete everything today".
export function retentionDays(
  name: string,
  fallbackDays: number,
  minDays: number,
): number {
  const raw = Number.parseInt(process.env[name]?.trim() ?? "", 10);
  if (!Number.isFinite(raw) || raw < minDays) return fallbackDays;
  return Math.min(raw, 3650);
}
