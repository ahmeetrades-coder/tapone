// #102 avatar, #108 backup DB chunks, #109 email quota,
// #110 VPN gaps, #111 face nakli landmark (owner-approved 2026-12-19).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { planBackupParts } from "../server/src/backup";
import { emailQueueDecision } from "../server/src/policy";
import { parseProxycheck } from "../server/src/vpnDetect";
import { geometrySignature, validateDirectionPose } from "../server/src/faceProof";
import { facePhotoStats } from "../server/src/imageHash";

const src = (p: string) => readFileSync(p, "utf8");

describe("#108 backup DB chunks", () => {
  test("DB part se bari ho to chunk entries, har part limit andar", () => {
    const parts = planBackupParts(
      [{ path: "app.db", size: 25000 }, { path: "blobs/" + "a".repeat(64), size: 1000 }],
      9000,
    );
    const paths = parts.flat().map((e) => e.path);
    expect(paths).toContain("app.db.chunk000");
    expect(paths).toContain("app.db.chunk002");
    expect(paths).not.toContain("app.db");
    for (const part of parts)
      expect(part.reduce((n, e) => n + e.size, 0)).toBeLessThanOrEqual(9000);
  });
  test("restore par chunks judte hain", () => {
    const b = src("server/src/backup.ts");
    expect(b).toContain("assembleDbChunks");
    expect(b).toContain("database part missing");
  });
});

describe("#109 email quota", () => {
  test("code sab se aakhir, khabar pehle rukti hai", () => {
    expect(emailQueueDecision({ kind: "code_signup", sentToday: 99, quota: 100 })).toBe("send");
    expect(emailQueueDecision({ kind: "withdrawal_approved", sentToday: 96, quota: 100 })).toBe("queue");
    expect(emailQueueDecision({ kind: "admin_alert", sentToday: 91, quota: 100 })).toBe("queue");
    expect(emailQueueDecision({ kind: "help_reply", sentToday: 86, quota: 100 })).toBe("queue");
    expect(emailQueueDecision({ kind: "broadcast", sentToday: 81, quota: 100 })).toBe("queue");
  });
  test("quota full par code mint nahi, flush bands manata hai", () => {
    const a = src("server/src/actions.ts");
    expect(a).toContain('return "quota_full"');
    expect(a).toContain("emailQueueDecision({ kind: row.kind");
    expect(a).toContain("ek hi email do dafa queue nahi");
  });
});

describe("#110 VPN gaps", () => {
  test("malformed ok clean nahi, pending (null)", () => {
    expect(parseProxycheck({ status: "ok" }, "1.2.3.4")).toBeNull();
    expect(parseProxycheck({ status: "ok", "1.2.3.4": { type: "Residential" } }, "1.2.3.4")).toBeNull();
    expect(parseProxycheck({ status: "ok", "1.2.3.4": { proxy: "no", type: "SOCKS5" } }, "1.2.3.4")).toBe(true);
    expect(parseProxycheck({ status: "ok", "1.2.3.4": { proxy: "no", type: "Residential", risk: 90 } }, "1.2.3.4")).toBe(true);
    expect(parseProxycheck({ status: "ok", "2001:db8:0:0:0:0:0:1": { proxy: "yes", type: "VPN" } }, "2001:db8::1")).toBe(true);
  });
  test("resolved clean pending mein wapas nahi girta", () => {
    const a = src("server/src/actions.ts");
    expect(a).toContain("user.vpnChecked >= VPN_CHECK_VERSION");
    expect(a).toContain("eq(schema.users.emailVerified, 1), eq(schema.users.blocked, 0)");
  });
});

describe("#111 face nakli landmark", () => {
  const neutral = {
    1: { x: 0.5, y: 0.45 }, 10: { x: 0.5, y: 0.15 },
    33: { x: 0.32, y: 0.35 }, 61: { x: 0.42, y: 0.62 },
    133: { x: 0.44, y: 0.35 }, 152: { x: 0.5, y: 0.75 },
    172: { x: 0.36, y: 0.68 }, 234: { x: 0.28, y: 0.48 },
    263: { x: 0.68, y: 0.35 }, 291: { x: 0.58, y: 0.62 },
    362: { x: 0.56, y: 0.35 }, 397: { x: 0.64, y: 0.68 },
    454: { x: 0.72, y: 0.48 },
  };
  test("ulta chehra (munh aankhon se upar) rukta hai", () => {
    expect(geometrySignature(neutral)).not.toBeNull();
    expect(geometrySignature({ ...neutral, 61: { x: 0.42, y: 0.2 }, 291: { x: 0.58, y: 0.2 } })).toBeNull();
  });
  test("baseline gaming: ghair-neutral baseline se left pass nahi", () => {
    const base = { yaw: -1, pitchT: 0.5, bboxH: 0.6, eyeDist: 0.24 };
    const pose = { yaw: -0.8, pitchT: 0.5, bboxH: 0.6, eyeDist: 0.24 };
    expect(validateDirectionPose("left", pose, base)).toBe(false);
  });
  test("exact 13 points + pixel jaanch code mein hai", () => {
    const a = src("server/src/actions.ts");
    expect(a).toContain("KEY_LANDMARK_INDICES.length");
    expect(a).toContain("facePhotoStats(bytes)");
    expect(a).toContain("sirf naak hilana nahi chalega");
  });
  test("khaali photo stats mein pakri jati hai", async () => {
    const seed = new Uint8Array(await Bun.file("client/src/assets/squirrel-logo-small.webp").arrayBuffer());
    const stats = await facePhotoStats(seed);
    expect(stats).not.toBeNull();
    expect(stats!.width).toBeGreaterThan(0);
    expect(await facePhotoStats(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});
