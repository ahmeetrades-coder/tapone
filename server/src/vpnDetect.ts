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
// Checked-version (owner order 2026-12-18, "VPN scene pakka"):
// vpnChecked=3 means the verdict is KNOWN — either the user was
// flagged on some connection (the flag is sticky: "VPN used" ever,
// a later clean login never erases it), or the sign-up IP passed
// the strong check clean (org/ASN keywords + proxycheck answered).
// Anything below 3 is PENDING, never "No VPN": when the free
// proxycheck quota (100/day, no key) is exhausted or a provider is
// down, the user stays pending and Admin → Recheck VPN flags (or
// their next sign-in) picks them up. Bumping this version after a
// detection improvement makes every old user recheckable to 0 left.
export const VPN_CHECK_VERSION = 3;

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
  "ovhcloud",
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
  // residential-proxy sellers (exit IPs sold as "home-like")
  "iproyal",
  "bright data",
  "oxylabs",
  "smartproxy",
  "webshare",
  "dataimpulse",
  "netnut",
  "soax",
  "infatica",
  "luminati",
  "geonode",
  // more hosting operators VPNs exit through
  "serverion",
  "hostkey",
  "aeza",
  "gcore",
  "zomro",
  "racknerd",
  "virmach",
  "hosthatch",
  "greencloud",
  "terrahost",
  "novogara",
  "snel",
  "hivelocity",
  "dacentec",
  "tzulo",
  "nordsec",
  "privatevpn",
  "hide my ass",
  "vyprvpn",
  "hotspotshield",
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
  199524, // Gcore
]);

export function isVpnOrg(org: string, asn?: number | null): boolean {
  if (asn != null && HOSTING_ASNS.has(asn)) return true;
  const lower = org.toLowerCase();
  if (!lower.trim()) return false;
  // Token-boundary matching: a short brand must not fire inside an
  // unrelated ISP word ("hola" in "Shola", "ovh" in "Novh..."),
  // while real org names ("NordVPN S.A.", "M247 Europe") still hit.
  // Any token containing "vpn"/"proxy" flags — no home ISP brands
  // itself that way.
  const tokens = lower.split(/[^a-z0-9.]+/).filter(Boolean);
  if (tokens.some((t) => t.includes("vpn") || t.includes("proxy")))
    return true;
  return VPN_KEYWORDS.some((k) => {
    if (k.includes(" ") || k.includes(".")) return lower.includes(k);
    return tokens.some(
      (t) => t === k || (k.length >= 5 && t.startsWith(k)),
    );
  });
}

/** One cache/check identity per address: IPv6 case and the
 *  IPv4-mapped form of the same address must not double-burn the
 *  free proxycheck quota or split the cache. */
export function normalizeIpForCheck(ip: string): string {
  const lower = ip.trim().toLowerCase().replace(/%.*$/, "");
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return mapped?.[1] ?? lower;
}

const PROXYCHECK_FLAG_TYPES = new Set([
  "vpn",
  "proxy",
  "tor",
  "hosting",
  "compromised server",
  "scraper",
  "anonymous",
  // #110: baaki proxy qisam bhi flag hain (proxy:"no" par bhi).
  "socks", "socks4", "socks4a", "socks5", "socks5h", "shadowsocks",
  "http", "https", "inference engine", "openvpn",
]);

/** #110: null = jawab samajh nahi aaya (entry gayab / proxy field
 *  ajnabi) — ye "clean" NAHI hai, pending rahega. Pehle aisi
 *  malformed "ok" strong-clean ban jati thi. */
export function parseProxycheck(data: unknown, ip: string): boolean | null {
  if (!data || typeof data !== "object") return null;
  const root = data as Record<string, unknown>;
  if (root.status !== "ok" && root.status !== "warning") return null;
  let entry = root[ip];
  if (!entry || typeof entry !== "object") {
    // IPv6 likhne ka andaaz mukhtalif ho sakta hai: ek hi entry ho
    // to wohi is IP ki hai.
    const entries = Object.entries(root).filter(
      ([k, v]) => k !== "status" && k !== "message" && v && typeof v === "object",
    );
    if (entries.length !== 1) return null;
    entry = entries[0]![1];
  }
  const e = entry as Record<string, unknown>;
  if (e.proxy === "yes") return true;
  const type = typeof e.type === "string" ? e.type.toLowerCase() : "";
  if (PROXYCHECK_FLAG_TYPES.has(type)) return true;
  if (e.proxy !== "no") return null;
  // #110 asn/risk extra signal (usi ek query mein): provider/
  // hostname VPN org ho ya risk bohat zyada ho to suspected.
  const provider = typeof e.provider === "string" ? e.provider : "";
  const hostname = typeof e.hostname === "string" ? e.hostname : "";
  if ((provider && isVpnOrg(provider)) || (hostname && isVpnOrg(hostname)))
    return true;
  const risk = typeof e.risk === "number" ? e.risk : Number(e.risk);
  if (Number.isFinite(risk) && risk >= 74) return true;
  return false;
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
// #110: IP haath badalti rehti hai — suspected 15min, clean 1h
// cache (pehle dono 24h thay, purana verdict naye banday ko lagta tha).
const PC_CACHE_TTL_SUSPECTED_MS = 15 * 60 * 1000;
const PC_CACHE_TTL_CLEAN_MS = 60 * 60 * 1000;
const PC_CACHE_MAX = 5000;
let pcBreakerUntil = 0;
// #61 quota hisaab: free 100/day (1,000 free key ke saath).
let pcCallsDay = "";
let pcCallsToday = 0;
export function proxycheckQuotaLimit(): number {
  return process.env.PROXYCHECK_API_KEY?.trim() ? 1000 : 100;
}
export function proxycheckUsageToday(): { used: number; limit: number; near: boolean } {
  const day = new Date().toISOString().slice(0, 10);
  const used = pcCallsDay === day ? pcCallsToday : 0;
  const limit = proxycheckQuotaLimit();
  return { used, limit, near: used >= Math.floor(limit * 0.8) };
}
const KNOWN_ISP_WORDS = ["telecom","mobile","broadband","communications","communication","internet service","fiber","fibre","cable","wireless","ptcl","jazz","zong","telenor","ufone","comcast","verizon","at&t","vodafone","airtel","jio","spectrum","charter","cox communications","bt ","orange","o2 ","ee limited","sky broadband","virgin media","rogers","bell canada","telus","etisalat","du ","stc","mobily","zain","ooredoo","mtn","safaricom","telkom","vodacom","claro","movistar","telmex","netflix isp"];
/** #61: quota sirf shak walay par — known home/mobile ISP keyword-clean
 * ho to proxycheck nahi jata. Unknown org / hosting-ish / ASN missing
 * = shak, quota wahan lagta hai. */
export function vpnProxycheckNeeded(org: string, asn?: number | null): boolean {
  if (isVpnOrg(org, asn)) return false;
  const lower = ` ${org.toLowerCase()} `;
  if (!org.trim() || asn == null) return true;
  if (KNOWN_ISP_WORDS.some((w) => lower.includes(w))) return false;
  return true;
}

export function __resetProxycheckStateForTests(): void {
  pcCache.clear();
  pcBreakerUntil = 0;
  pcCallsDay = "";
  pcCallsToday = 0;
}

export async function checkProxycheckDetailed(
  rawIp: string,
  fetchFn?: FetchFn,
  resolveFn?: (hostname: string) => Promise<string[]>,
): Promise<ProxycheckResult> {
  const ip = normalizeIpForCheck(rawIp);
  const hit = pcCache.get(ip);
  if (hit && Date.now() - hit.at < (hit.suspected ? PC_CACHE_TTL_SUSPECTED_MS : PC_CACHE_TTL_CLEAN_MS))
    return { suspected: hit.suspected, degraded: false };
  if (Date.now() < pcBreakerUntil)
    return { suspected: false, degraded: true };
  const usage = proxycheckUsageToday();
  if (usage.used >= usage.limit)
    return { suspected: false, degraded: true };
  pcCallsDay = new Date().toISOString().slice(0, 10);
  pcCallsToday = usage.used + 1;
  try {
    const key = process.env.PROXYCHECK_API_KEY?.trim();
    const url =
      `${PROXYCHECK_API_BASE}/${encodeURIComponent(ip)}?vpn=1&asn=1&risk=1` +
      (key ? `&key=${encodeURIComponent(key)}` : "");
    const res = await safeFetch(
      url,
      { headers: { accept: "application/json" } },
      { timeoutMs: 3500, maxBytes: 64 * 1024, fetchFn, resolveFn },
    );
    const data = res.ok ? (res.json() as Record<string, unknown>) : null;
    const status = typeof data?.status === "string" ? data.status : "";
    const message = typeof data?.message === "string" ? data.message : "";
    // #110: har "denied" roz ki quota khatam nahi hoti — per-second
    // ya key wali denial par sirf 15min breaker, poora din nahi.
    const quota =
      /quota|queries exhausted|daily limit|exceeded.*(day|daily)/i.test(message) ||
      (res.status === 429 && /quota|exhausted/i.test(message));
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
    if (suspected === null) {
      // Malformed ok = pending, cache nahi, chhota breaker.
      pcBreakerUntil = Date.now() + 15 * 60 * 1000;
      return { suspected: false, degraded: true };
    }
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
