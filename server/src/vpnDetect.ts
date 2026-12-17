import { safeFetch } from "./safeFetch";
import { PROXYCHECK_API_BASE } from "./siteConfig";

// VPN / proxy suspicion signals (owner order 2026-12-13).
//
// Scene (unchanged): VPN sign-up/login is ALLOWED, never blocked.
// This only decides the Admin display flag ("VPN used" vs "No VPN").
//
// Why more than org keywords: premium VPNs often exit through
// hosting companies whose org name contains no VPN word at all
// (e.g. Mullvad exits via "31173 Services AB"), so a keyword-only
// check showed "No VPN" for a real VPN account. Signals combined:
//   1. Org/ISP keyword match (VPN brands + hosting/datacenter words)
//   2. Known hosting/VPN ASN match
//   3. proxycheck.io free lookup (no key required; proxy=yes or
//      type VPN/Proxy/TOR/Hosting). Free quota is 100 queries/day
//      without a key, 1,000/day with a free key — an optional
//      PROXYCHECK_API_KEY env var is used if the owner ever adds
//      one, but nothing requires it. When the quota is exhausted
//      or the service is down, detection falls back to signals
//      1+2 and sign-up/login is never affected.
//
// ip-api.com was evaluated and deliberately NOT used: its free
// endpoint is HTTP-only and non-commercial-use-only, and TapOne
// is a commercial site. ipapi.is free tier strips its is_vpn /
// is_proxy fields (verified live 2026-12-13), and ipwho.is free
// responses carry no security fields (also verified live).

const VPN_KEYWORDS = [
  // generic
  "vpn",
  "proxy",
  "hosting",
  "data center",
  "datacenter",
  "colocation",
  "colo ",
  // VPN brands / operators
  "nordvpn",
  "nord vpn",
  "tefincom",
  "expressvpn",
  "surfshark",
  "mullvad",
  "31173 services",
  "proton",
  "cyberghost",
  "private internet",
  "hidemyass",
  "tunnelbear",
  "windscribe",
  "ivpn",
  "azirevpn",
  "ovpn",
  "cryptostorm",
  "perfect privacy",
  "airvpn",
  "torguard",
  "purevpn",
  "ipvanish",
  "strongvpn",
  "vypr",
  "golden frog",
  "hotspot shield",
  "anchorfree",
  "betternet",
  "zenmate",
  "atlas vpn",
  "fastvpn",
  "privax",
  "hola",
  "psiphon",
  "opera vpn",
  "kaspersky vpn",
  "bitdefender vpn",
  "avast vpn",
  "avg vpn",
  "norton vpn",
  "mcafee vpn",
  "totalvpn",
  "vpn unlimited",
  "keepsolid",
  "seed4.me",
  "hide.me",
  "evolo",
  "restoro",
  // hosting / datacenter operators VPNs commonly exit through
  "m247",
  "datacamp",
  "choopa",
  "vultr",
  "digitalocean",
  "linode",
  "akamai connected cloud",
  "hetzner",
  "ovh",
  "leaseweb",
  "worldstream",
  "contabo",
  "scaleway",
  "upcloud",
  "kamatera",
  "quadranet",
  "colocrossing",
  "psychz",
  "sharktech",
  "frantech",
  "buyvm",
  "ramnode",
  "fdcservers",
  "hostwinds",
  "servermania",
  "i3d.net",
  "clouvider",
  "netcup",
  "strato",
  "ionos",
  "godaddy",
  "namecheap",
  "hostinger",
  "bluehost",
  "dreamhost",
  "a2 hosting",
  "inmotion",
  "siteground",
  "liquid web",
  "knownhost",
  "interserver",
  "hostpapa",
  "hostgator",
  "amazon",
  "google llc",
  "google cloud",
  "microsoft",
  "azure",
  "oracle cloud",
  "alibaba",
  "tencent",
  "cloudflare",
];

// ASNs of hosting/VPN-heavy networks. A home/mobile ISP ASN is
// never in this list, so normal users do not flag from this.
const HOSTING_ASNS = new Set([
  39351, // 31173 Services AB (Mullvad)
  9009, // M247
  60068, // Datacamp
  20473, // Choopa / Vultr
  14061, // DigitalOcean
  63949, // Linode
  24940, // Hetzner
  16276, // OVH
  60781, // Leaseweb
  28753, // Leaseweb
  49544, // Worldstream
  51167, // Contabo
  12876, // Scaleway
  202053, // UpCloud
  8100, // QuadraNet
  36352, // ColoCrossing
  40676, // Psychz
  46844, // Sharktech
  53667, // Frantech / BuyVM
  3842, // RamNode
  30058, // FDCServers
  16509, // Amazon
  14618, // Amazon
  15169, // Google
  8075, // Microsoft
  13335, // Cloudflare
  45102, // Alibaba
  132203, // Tencent
  31898, // Oracle Cloud
]);

export function isVpnOrg(org: string, asn?: number | null): boolean {
  if (asn != null && HOSTING_ASNS.has(asn)) return true;
  const lower = ` ${org.toLowerCase()} `;
  return VPN_KEYWORDS.some((k) => lower.includes(k));
}

const PROXYCHECK_FLAG_TYPES = new Set([
  "vpn",
  "proxy",
  "tor",
  "hosting",
  "compromised server",
  "scraper",
]);

export function parseProxycheck(data: unknown, ip: string): boolean {
  if (!data || typeof data !== "object") return false;
  const root = data as Record<string, unknown>;
  if (root.status !== "ok" && root.status !== "warning") return false;
  const entry = root[ip];
  if (!entry || typeof entry !== "object") return false;
  const e = entry as Record<string, unknown>;
  if (e.proxy === "yes") return true;
  const type = typeof e.type === "string" ? e.type.toLowerCase() : "";
  return PROXYCHECK_FLAG_TYPES.has(type);
}

type FetchFn = typeof fetch;

// Retest #23: free quotas used to degrade silently — every lookup
// burned quota and, once exhausted, "No VPN" was answered with no
// signal anywhere. Now: successful answers cache per IP for 24h
// (an IP's VPN nature does not flip hourly), quota exhaustion
// opens a circuit breaker until UTC midnight so we stop hammering
// a dead quota, and the caller gets `degraded` so Admin is alerted
// once a day instead of never knowing.
export interface ProxycheckResult {
  suspected: boolean;
  degraded: boolean;
}
const pcCache = new Map<string, { at: number; suspected: boolean }>();
const PC_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PC_CACHE_MAX = 5000;
let pcBreakerUntil = 0;

export function __resetProxycheckStateForTests(): void {
  pcCache.clear();
  pcBreakerUntil = 0;
}

export async function checkProxycheckDetailed(
  ip: string,
  fetchFn?: FetchFn,
  resolveFn?: (hostname: string) => Promise<string[]>,
): Promise<ProxycheckResult> {
  const hit = pcCache.get(ip);
  if (hit && Date.now() - hit.at < PC_CACHE_TTL_MS)
    return { suspected: hit.suspected, degraded: false };
  if (Date.now() < pcBreakerUntil)
    return { suspected: false, degraded: true };
  try {
    const key = process.env.PROXYCHECK_API_KEY?.trim();
    const url =
      `${PROXYCHECK_API_BASE}/${encodeURIComponent(ip)}?vpn=1` +
      (key ? `&key=${encodeURIComponent(key)}` : "");
    const res = await safeFetch(
      url,
      { headers: { accept: "application/json" } },
      { timeoutMs: 3500, maxBytes: 64 * 1024, fetchFn, resolveFn },
    );
    const data = res.ok ? (res.json() as Record<string, unknown>) : null;
    const status = typeof data?.status === "string" ? data.status : "";
    const message = typeof data?.message === "string" ? data.message : "";
    const quota =
      res.status === 429 ||
      status === "denied" ||
      /quota|limit|exceeded/i.test(message);
    if (!res.ok || (status !== "ok" && status !== "warning")) {
      // Quota: breaker until UTC midnight (free quota resets daily).
      // Other failure: short 15-minute breaker, then retry.
      const now = new Date();
      pcBreakerUntil = quota
        ? Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
        : Date.now() + 15 * 60 * 1000;
      return { suspected: false, degraded: true };
    }
    const suspected = parseProxycheck(data, ip);
    pcCache.delete(ip);
    pcCache.set(ip, { at: Date.now(), suspected });
    while (pcCache.size > PC_CACHE_MAX) {
      const oldest = pcCache.keys().next().value;
      if (oldest === undefined) break;
      pcCache.delete(oldest);
    }
    return { suspected, degraded: false };
  } catch {
    pcBreakerUntil = Date.now() + 15 * 60 * 1000;
    return { suspected: false, degraded: true };
  }
}

export async function checkProxycheck(
  ip: string,
  fetchFn?: FetchFn,
): Promise<boolean> {
  return (await checkProxycheckDetailed(ip, fetchFn)).suspected;
}
