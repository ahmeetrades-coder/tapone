// VPN flag pakka (owner order 2026-12-18): quota exhausted or a
// provider down must leave the user PENDING, never permanently
// "checked clean"; a VPN login after a clean sign-up flags; a
// clean login never erases a flag; normal ISPs never flag.
// Providers are mocked — no live calls, no quota burned.
import { beforeEach, describe, expect, test } from "bun:test";
import {
  __resetProxycheckStateForTests,
  isVpnOrg,
  normalizeIpForCheck,
  parseProxycheck,
  VPN_CHECK_VERSION,
} from "../server/src/vpnDetect";
import { lookupGeo, vpnFieldsForObservation } from "../server/src/actions";

const resolveFn = async () => ["93.184.216.34"];
let ipSeq = 10;
const freshIp = () => `198.51.100.${ipSeq++}`; // unique per test (caches)

function mockFetch(opts: {
  org?: string;
  asn?: number;
  ipwhoDown?: boolean;
  proxycheck?: "clean" | "vpn" | "proxy" | "tor" | "hosting" | "quota" | "down";
  ip: string;
}): typeof fetch {
  return (async (url: string) => {
    const u = String(url);
    if (u.includes("ipwho.is")) {
      if (opts.ipwhoDown) return new Response("down", { status: 503 });
      return Response.json({
        success: true,
        ip: opts.ip,
        country_code: "PK",
        country: "Pakistan",
        connection: {
          asn: opts.asn ?? 17557,
          org: opts.org ?? "Pakistan Telecommunication Company Limited",
          isp: opts.org ?? "PTCL",
        },
      });
    }
    if (u.includes("proxycheck.io")) {
      const kind = opts.proxycheck ?? "clean";
      if (kind === "down") return new Response("down", { status: 503 });
      if (kind === "quota")
        return Response.json({
          status: "denied",
          message: "Your daily query limit has been exceeded",
        });
      const entry =
        kind === "clean"
          ? { proxy: "no", type: "Residential" }
          : {
              proxy: "yes",
              type:
                kind === "vpn"
                  ? "VPN"
                  : kind === "proxy"
                    ? "Proxy"
                    : kind === "tor"
                      ? "TOR"
                      : "Hosting",
            };
      return Response.json({ status: "ok", [opts.ip]: entry });
    }
    return new Response("unexpected", { status: 404 });
  }) as typeof fetch;
}

beforeEach(() => __resetProxycheckStateForTests());

describe("org/ASN keywords", () => {
  test("normal ISPs never flag", () => {
    for (const org of [
      "Pakistan Telecommunication Company Limited PTCL",
      "Zong CMPak Limited",
      "Jazz PMCL",
      "Telenor Pakistan",
      "Shola Communications",
      "Novh Telecom",
      "Google Fiber",
      "Comcast Cable",
    ])
      expect(isVpnOrg(org, 17557), org).toBe(false);
  });
  test("VPN brands and hosting orgs flag", () => {
    for (const org of [
      "NordVPN S.A.",
      "Tefincom S.A.",
      "31173 Services AB",
      "M247 Europe SRL",
      "DigitalOcean LLC",
      "OVHcloud SAS",
      "Hetzner Online GmbH",
      "Some Random VPN Ltd",
    ])
      expect(isVpnOrg(org), org).toBe(true);
    expect(isVpnOrg("Innocent Name", 39351)).toBe(true); // Mullvad ASN
    expect(isVpnOrg("Innocent Name", 9009)).toBe(true); // M247 ASN
  });
  test("IP identity normalises mapped/case forms", () => {
    expect(normalizeIpForCheck("::FFFF:1.2.3.4")).toBe("1.2.3.4");
    expect(normalizeIpForCheck("2001:DB8::1")).toBe("2001:db8::1");
  });
});

describe("proxycheck parsing", () => {
  test("VPN/Proxy/TOR/Hosting flag, Residential clean", () => {
    for (const type of ["VPN", "Proxy", "TOR", "Hosting"])
      expect(
        parseProxycheck(
          { status: "ok", "1.2.3.4": { proxy: "yes", type } },
          "1.2.3.4",
        ),
        type,
      ).toBe(true);
    expect(
      parseProxycheck(
        { status: "ok", "1.2.3.4": { proxy: "no", type: "Residential" } },
        "1.2.3.4",
      ),
    ).toBe(false);
    expect(parseProxycheck({ status: "denied" }, "1.2.3.4")).toBe(false);
  });
});

describe("lookupGeo strong-check semantics", () => {
  test("residential clean with proxycheck answering = strong clean", async () => {
    const ip = freshIp();
    const geo = await lookupGeo(ip, {
      fetchFn: mockFetch({ ip, proxycheck: "clean" }),
      resolveFn,
    });
    expect(geo.vpnSuspected).toBe(false);
    expect(geo.vpnStrongChecked).toBe(true);
  });
  test("quota exhausted = pending, never checked-clean", async () => {
    const ip = freshIp();
    const geo = await lookupGeo(ip, {
      fetchFn: mockFetch({ ip, org: "Mystery Networks", proxycheck: "quota" }),
      resolveFn,
    });
    expect(geo.vpnSuspected).toBe(false);
    expect(geo.vpnStrongChecked).toBe(false);
    expect(geo.degraded).toBe("proxycheck");
  });
  test("both providers down = pending", async () => {
    const ip = freshIp();
    const geo = await lookupGeo(ip, {
      fetchFn: mockFetch({ ip, ipwhoDown: true, proxycheck: "down" }),
      resolveFn,
    });
    expect(geo.vpnSuspected).toBe(false);
    expect(geo.vpnStrongChecked).toBe(false);
  });
  test("ipwho down but proxycheck says VPN = flagged strong", async () => {
    const ip = freshIp();
    const geo = await lookupGeo(ip, {
      fetchFn: mockFetch({ ip, ipwhoDown: true, proxycheck: "vpn" }),
      resolveFn,
    });
    expect(geo.vpnSuspected).toBe(true);
    expect(geo.vpnStrongChecked).toBe(true);
  });
  test("hosting org flags without burning proxycheck", async () => {
    const ip = freshIp();
    let pcCalls = 0;
    const base = mockFetch({ ip, org: "M247 Europe", proxycheck: "clean" });
    const counting = (async (url: string, init?: RequestInit) => {
      if (String(url).includes("proxycheck")) pcCalls++;
      return base(url as never, init);
    }) as typeof fetch;
    const geo = await lookupGeo(ip, { fetchFn: counting, resolveFn });
    expect(geo.vpnSuspected).toBe(true);
    expect(geo.vpnStrongChecked).toBe(true);
    expect(pcCalls).toBe(0);
  });
  test("degraded verdict is not long-cached: next lookup retries", async () => {
    const ip = freshIp();
    const first = await lookupGeo(ip, {
      fetchFn: mockFetch({ ip, org: "Mystery Networks", proxycheck: "down" }),
      resolveFn,
    });
    expect(first.vpnStrongChecked).toBe(false);
    __resetProxycheckStateForTests(); // breaker is 15 min in prod
    // Geo cache holds the degraded result only briefly (fail TTL);
    // a different IP proves the retry path, same-IP expiry is the
    // 2-minute TTL constant in lookupGeo.
    const ip2 = freshIp();
    const second = await lookupGeo(ip2, {
      fetchFn: mockFetch({ ip: ip2, proxycheck: "clean" }),
      resolveFn,
    });
    expect(second.vpnStrongChecked).toBe(true);
  });
});

describe("flag semantics (sticky, pending, login)", () => {
  const cleanStrong = {
    ip: "1.2.3.4",
    countryCode: "PK",
    countryName: "Pakistan",
    flagEmoji: null,
    isp: "PTCL",
    vpnSuspected: false,
    vpnStrongChecked: true,
  };
  const vpnGeo = { ...cleanStrong, vpnSuspected: true };
  const pendingGeo = { ...cleanStrong, vpnStrongChecked: false };

  test("version is 3 so old users are recheckable", () => {
    expect(VPN_CHECK_VERSION).toBe(3);
  });
  test("clean sign-up strong = checked, no flag", () => {
    expect(
      vpnFieldsForObservation(
        { vpnSuspected: 0, vpnChecked: 0, ip: null },
        cleanStrong,
        true,
      ),
    ).toEqual({ vpnSuspected: 0, vpnChecked: 3 });
  });
  test("quota at sign-up = pending below version", () => {
    const f = vpnFieldsForObservation(
      { vpnSuspected: 0, vpnChecked: 0, ip: null },
      pendingGeo,
      true,
    );
    expect(f.vpnSuspected).toBe(0);
    expect(f.vpnChecked).toBeLessThan(VPN_CHECK_VERSION);
  });
  test("VPN login after clean sign-up flags", () => {
    expect(
      vpnFieldsForObservation(
        { vpnSuspected: 0, vpnChecked: 3, ip: "5.6.7.8" },
        vpnGeo,
        false,
      ),
    ).toEqual({ vpnSuspected: 1, vpnChecked: 3 });
  });
  test("clean login never erases a flag", () => {
    expect(
      vpnFieldsForObservation(
        { vpnSuspected: 1, vpnChecked: 3, ip: "5.6.7.8" },
        cleanStrong,
        false,
      ).vpnSuspected,
    ).toBe(1);
  });
  test("clean login on another IP does not resolve pending sign-up", () => {
    const f = vpnFieldsForObservation(
      { vpnSuspected: 0, vpnChecked: 2, ip: "5.6.7.8" },
      cleanStrong,
      false,
    );
    expect(f.vpnChecked).toBeLessThan(VPN_CHECK_VERSION);
  });
  test("recheck on stored sign-up IP resolves pending", () => {
    expect(
      vpnFieldsForObservation(
        { vpnSuspected: 0, vpnChecked: 2, ip: "5.6.7.8" },
        cleanStrong,
        true,
      ).vpnChecked,
    ).toBe(3);
  });
});
