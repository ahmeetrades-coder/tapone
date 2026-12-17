// Safe outbound fetch (fresh audit #30, 2026-12-17).
//
// Every server-side request to an outside service goes through here
// so a slow, huge, or hostile endpoint can never hang a request,
// exhaust memory, or turn the server into an SSRF proxy:
//
//   - https only (one explicit exact-host http exception is possible
//     for a partner API that only documents http — see GemiAd), no
//     URL credentials, default ports only;
//   - the host must be a public name: localhost / *.local /
//     *.internal / single-label names are refused, IP literals in
//     private/reserved ranges are refused, and a DNS answer that
//     contains ANY private/reserved address is refused (a public
//     name pointing at 127.0.0.1 or the cloud metadata address is
//     the classic SSRF shape);
//   - redirects are followed manually (max 3), every hop is
//     re-validated the same way, and Authorization/Cookie headers
//     are dropped when a redirect crosses to another host;
//   - one total deadline covers DNS, every hop, and reading the
//     body — a drip-feed response cannot hold the request open;
//   - the body is read as a stream and cut off at a byte cap, so a
//     multi-GB "JSON" answer is rejected instead of buffered.
//
// Honest limit: DNS is checked, then the fetch resolves the name
// again, so a name whose answer flips between the two lookups
// (DNS rebinding with a near-zero TTL) keeps a narrow window. The
// check still stops the practical cases: Admin-saved feed URLs and
// redirects pointing at private/metadata addresses.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export interface SafeFetchOptions {
  /** Total deadline (DNS + hops + body), ms. Default 8000. */
  timeoutMs?: number;
  /** Response body cap in bytes. Default 1 MiB. */
  maxBytes?: number;
  /** Exact hostnames allowed over plain http (default port only). */
  allowHttpHosts?: string[];
  /** Injectable for tests. */
  fetchFn?: typeof fetch;
  /** Injectable for tests: resolve a hostname to address strings. */
  resolveFn?: (hostname: string) => Promise<string[]>;
}

export interface SafeFetchResult {
  status: number;
  ok: boolean;
  text: string;
  json(): unknown;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;

/** True for private, loopback, link-local, CGNAT, documentation,
 *  multicast, and otherwise non-public IPv4/IPv6 addresses. */
export function isPrivateIp(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const p = ip.split(".").map((n) => Number.parseInt(n, 10));
    const [a, b, c] = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 0];
    if (a === 0 || a === 10 || a === 127) return true; // this-net, private, loopback
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
    if (a === 169 && b === 254) return true; // link-local (cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // private 172.16/12
    if (a === 192 && b === 168) return true; // private
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0/24, TEST-NET-1
    if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay (deprecated)
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18/15
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast + reserved + broadcast
    return false;
  }
  if (kind === 6) {
    const lower = ip.toLowerCase();
    // IPv4-mapped / compatible forms: judge by the embedded IPv4.
    const mapped = lower.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped?.[1]) return isPrivateIp(mapped[1]);
    const mappedHex = lower.match(/::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex?.[1] && mappedHex[2]) {
      const hi = Number.parseInt(mappedHex[1], 16);
      const lo = Number.parseInt(mappedHex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    if (lower === "::" || lower === "::1") return true; // unspecified, loopback
    const first = Number.parseInt(lower.split(":")[0] || "0", 16);
    if ((first & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
    if ((first & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
    if ((first & 0xff00) === 0xff00) return true; // multicast ff00::/8
    if (lower.startsWith("2001:db8:") || lower === "2001:db8::") return true; // documentation
    if (lower.startsWith("64:ff9b:")) return true; // NAT64 well-known prefix
    if (lower.startsWith("100::")) return true; // discard-only 100::/64
    return false;
  }
  return true; // not an IP at all — never treat as public
}

/** Syntax/host-shape validation only (no DNS). Throws with a plain
 *  reason; returns the parsed URL. Used at Admin-save time for feed
 *  URLs and again inside safeFetch before every hop. */
export function assertPublicUrl(
  raw: string,
  opts?: { allowHttpHosts?: string[] },
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("URL is not valid.");
  }
  if (url.username || url.password)
    throw new Error("URL must not contain a username or password.");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const httpAllowed =
    url.protocol === "http:" &&
    (opts?.allowHttpHosts ?? []).some((h) => h.toLowerCase() === host);
  if (url.protocol !== "https:" && !httpAllowed)
    throw new Error("URL must start with https://");
  if (url.port && url.port !== (httpAllowed ? "80" : "443"))
    throw new Error("URL must use the standard port.");
  if (!host) throw new Error("URL has no host.");
  if (isIP(host)) {
    if (isPrivateIp(host))
      throw new Error("URL host is a private address.");
    return url;
  }
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    !host.includes(".")
  )
    throw new Error("URL host is not a public website.");
  return url;
}

async function assertHostResolvesPublic(
  url: URL,
  resolveFn: (hostname: string) => Promise<string[]>,
  deadline: number,
): Promise<void> {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(host)) return; // literal already range-checked
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("request timed out");
  const addresses = await Promise.race([
    resolveFn(host),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("request timed out")), remaining),
    ),
  ]);
  if (addresses.length === 0)
    throw new Error("host did not resolve");
  for (const address of addresses) {
    if (isPrivateIp(address))
      throw new Error("host resolves to a private address");
  }
}

async function defaultResolve(hostname: string): Promise<string[]> {
  const rows = await lookup(hostname, { all: true, verbatim: true });
  return rows.map((r) => r.address);
}

/** Read a response body with a hard byte cap. Throws past the cap. */
async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const declared = Number.parseInt(res.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    try {
      await res.body?.cancel();
    } catch {
      /* already gone */
    }
    throw new Error(`response larger than ${maxBytes} bytes`);
  }
  if (!res.body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).length > maxBytes)
      throw new Error(`response larger than ${maxBytes} bytes`);
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        /* already gone */
      }
      throw new Error(`response larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(buf);
}

export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  opts: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const fetchFn = opts.fetchFn ?? fetch;
  const resolveFn = opts.resolveFn ?? defaultResolve;
  const deadline = Date.now() + timeoutMs;

  let url = assertPublicUrl(rawUrl, opts);
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  const headers = new Headers(init.headers);

  for (let hop = 0; ; hop++) {
    await assertHostResolvesPublic(url, resolveFn, deadline);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("request timed out");
    const res = await fetchFn(url.toString(), {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : body,
      redirect: "manual",
      signal: AbortSignal.timeout(remaining),
    });
    const location = res.headers.get("location");
    if (
      location &&
      [301, 302, 303, 307, 308].includes(res.status) &&
      hop < MAX_REDIRECTS
    ) {
      try {
        await res.body?.cancel();
      } catch {
        /* already gone */
      }
      const next = assertPublicUrl(new URL(location, url).toString(), opts);
      if (next.host !== url.host) {
        // Never carry credentials to a different host.
        headers.delete("authorization");
        headers.delete("cookie");
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
        headers.delete("content-type");
        headers.delete("content-length");
      }
      url = next;
      continue;
    }
    const text = await readCapped(res, maxBytes);
    return {
      status: res.status,
      ok: res.ok,
      text,
      json: () => JSON.parse(text) as unknown,
    };
  }
}
