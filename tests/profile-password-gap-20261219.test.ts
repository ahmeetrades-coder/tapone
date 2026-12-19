// Owner 2026-12-19 username scene, asal sequence chala kar:
// banda signup karta hai, code verify nahi karta, wapis wohi
// email + wohi username se account banata hai — "username taken"
// nahi aana chahiye. Doosra banda (doosri email) wohi username
// nahi le sakta jab tak asal wala mukammal na kare ya 7 din ki
// muddat khatam na ho. Aur re-signup par chuna gaya NAYA username
// (pending, code row par) bhi doosra banda nahi le sakta — pehle
// ye khula tha, doosra le jata tha aur asal bande ko verify par
// purana naam hi milta tha.
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as schema from "../server/src/schema";

process.env.ADMIN_PASSWORD = "test-owner-password-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
delete process.env.RESEND_API_KEY;
process.env.DATABASE_PATH = join(
  mkdtempSync(join(tmpdir(), "tapone-profilepw-")),
  "t.db",
);
const A = await import("../server/src/actions");
const sqlite = new Database(":memory:");
for (const file of readdirSync("drizzle")
  .filter((f) => f.endsWith(".sql"))
  .sort()) {
  for (const stmt of readFileSync(join("drizzle", file), "utf8").split(
    "--> statement-breakpoint",
  )) {
    const t = stmt.trim();
    if (!t) continue;
    try {
      sqlite.exec(t);
    } catch (e) {
      if (!/duplicate column name|already exists/i.test(String(e))) throw e;
    }
  }
}
const rawDb = drizzle(sqlite, { schema });
const db = Object.assign(rawDb, {
  batch: async (statements: unknown[]) => {
    const execOne = (stmt: unknown): unknown => {
      const q = stmt as {
        sync?: () => unknown;
        all?: () => unknown;
        run?: () => unknown;
        config?: { returning?: unknown; fields?: unknown };
      };
      if (typeof q.sync === "function") return q.sync();
      if ((q.config?.returning || q.config?.fields) && q.all) return q.all();
      if (q.run) return q.run();
      if (q.all) return q.all();
      return stmt;
    };
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      const out = statements.map(execOne);
      sqlite.exec("COMMIT");
      return out;
    } catch (e) {
      sqlite.exec("ROLLBACK");
      throw e;
    }
  },
});
const ctx = {
  db: () => db,
  clientIp: "127.0.0.1",
  invalidateQueries: () => {},
  blobs: {
    put: async () => {},
    getUrl: async (k: string) => `blob://${k}`,
    delete: async () => {},
  },
} as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (
    A.Actions as Record<
      string,
      { handler: (c: never, a: never) => Promise<any> }
    >
  )[action]!.handler(ctx, args as never);

import { readFileSync } from "node:fs";
describe("profile password row + username gap 2026-12-19", () => {
  test("row sirf email login ko dikhta hai, gap compact hai", () => {
    const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
    expect(dash).toContain("{isEmailLogin && (");
    expect(dash).toContain("🔒");
    expect(dash).toContain('bg-[#ff8d32] px-4 py-1.5');
    expect(dash).toContain("px-4 pb-3 pt-4");
    expect(dash).toContain("mt-2 rounded-2xl bg-[rgba(255,255,255,0.75)] px-4 pb-4 pt-3");
  });
  test("Google account password set/change nahi kar sakta (email-only)", async () => {
    const now = Date.now();
    sqlite.exec(`INSERT INTO users (user_code,name,email,password_hash,email_verified,login_method,country_code,country_name,balance_cents,total_earned_cents,level,referral_code,offer_token,welcome_bonus_pending,welcome_bonus_claimed,last_seen_at,created_at) VALUES ('G001','nexon','owner@example.com',NULL,1,'google','PK','Pakistan',0,0,0,'GREF0001','OT-G001',0,1,${now},${now})`);
    const u = sqlite.query("SELECT id FROM users WHERE email='owner@example.com'").get() as {id:number};
    sqlite.exec(`INSERT INTO sessions (token,user_id,created_at) VALUES ('google-session-token',${u.id},${now})`);
    await expect(call("changePassword", { token: "google-session-token", currentPassword: "", newPassword: "NewPass123!" })).rejects.toThrow("only for email");
    const row = sqlite.query("SELECT login_method,password_hash FROM users WHERE id="+u.id).get() as any;
    expect(row.login_method).toBe("google");
    expect(row.password_hash).toBeFalsy();
  });
});

import { FALLBACK_RATES } from "../server/src/currencies";
import { fmtIn, moneyFitClass } from "../client/src/lib";
describe("har currency balance fit 2026-12-19", () => {
  test("158 currencies, $117.93 hero+performance fit", () => {
    const px = (cls: string) => cls.includes("text-4xl") ? 36 : cls.includes("28px") ? 28 : cls.includes("text-2xl") ? 24 : cls.includes("text-xl") ? 20 : cls.includes("text-lg") ? 18 : cls.includes("text-base") ? 16 : cls.includes("text-sm") ? 14 : 12;
    let count = 0;
    for (const [code, rate] of Object.entries(FALLBACK_RATES)) {
      count++;
      const s = fmtIn(11793, code, rate).replace(/[\u2066\u2069]/g, ""); // bidi nishan zero-width
      // hero: coins samet 414px screen mein jagah ~300px
      expect(s.length * px(moneyFitClass(s, "4xl")) * 0.58).toBeLessThan(300);
      // performance row box ~126px, space par wrap ho sakta hai
      const longest = Math.max(...s.split(" ").map(w => w.length));
      expect(longest * px(moneyFitClass(s, "2xl")) * 0.62).toBeLessThan(140);
    }
    expect(count).toBeGreaterThan(150);
    expect(moneyFitClass("PKR 32,644.09", "4xl")).toContain("text-2xl");
    expect(moneyFitClass("$117.93", "4xl")).toContain("text-4xl");
  });
});

import { fmt, setDisplayLocale, setDisplayMoney } from "../client/src/lib";
describe("US$ kabhi nahi 2026-12-19", () => {
  test("har language mein $ hi dikhta hai", () => {
    setDisplayMoney("USD", 1);
    for (const lang of ["en", "ur-Latn", "hi", "bn", "de", "ar", "fr", "es"]) {
      setDisplayLocale(lang);
      const s = fmt(11793);
      expect(s).toContain("$");
      expect(s).not.toContain("US$");
      expect(s).not.toContain("USD");
    }
    setDisplayLocale("ur-Latn");
    expect(fmt(11793).replace(/[\u2066\u2069]/g, "")).toBe("$117.93");
    setDisplayLocale("en");
  });
});
