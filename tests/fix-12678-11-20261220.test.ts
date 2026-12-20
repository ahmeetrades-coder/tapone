// Owner approved 2026-12-20: audit 1, 2, 6, 7, 8, 11 solve —
// kuch aur nahi chhua.
// 1  instant prerender scripts CSP hash se blocked thay
// 2  Admin search owner ko backup/settings/site controls nahi deta tha
// 6  TheoremReach held paisa unblock par khud nahi aata tha
// 7  Site Controls hidden Admin tab helper ko dikhta tha
// 8  Dashboard History naam kat jata tha
// 11 signup khulte hi password error laal dikhta tha
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as schema from "../server/src/schema";
import { searchAdmin } from "../client/src/adminSearch";

process.env.ADMIN_PASSWORD = "test-admin-pass-123";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "a".repeat(64);
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), "tapone-f12678-")), "t.db");
const A = await import("../server/src/actions");
const { Actions } = A;

const sqlite = new Database(":memory:");
for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()) {
  for (const stmt of readFileSync(join("drizzle", file), "utf8").split("--> statement-breakpoint")) {
    const t = stmt.trim();
    if (!t) continue;
    try { sqlite.exec(t); } catch (e) { if (!/duplicate column name|already exists/i.test(String(e))) throw e; }
  }
}
const rawDb = drizzle(sqlite, { schema });
const db = Object.assign(rawDb, {
  batch: async (statements: unknown[]) => {
    const execOne = (stmt: unknown): unknown => {
      const q = stmt as { sync?: () => unknown; all?: () => unknown; run?: () => unknown; config?: { returning?: unknown; fields?: unknown } };
      if (typeof q.sync === "function") return q.sync();
      if ((q.config?.returning || q.config?.fields) && q.all) return q.all();
      if (q.run) return q.run();
      if (q.all) return q.all();
      return stmt;
    };
    sqlite.exec("BEGIN IMMEDIATE");
    try { const out = statements.map(execOne); sqlite.exec("COMMIT"); return out; }
    catch (e) { sqlite.exec("ROLLBACK"); throw e; }
  },
});
const ctx = { db: () => db, clientIp: "127.0.0.1", invalidateQueries: () => {} } as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (Actions as Record<string, { handler: (c: never, a: never) => Promise<any> }>)[action]!.handler(ctx, args as never);
const src = (p: string) => readFileSync(p, "utf8");

let ownerToken = "";
const now = Date.now();

beforeAll(async () => {
  A.clearSettingsCacheForTests();
  const owner = (await call("adminLogin", { username: "admin", password: "test-admin-pass-123" })) as { token: string };
  ownerToken = owner.token;
  sqlite.exec(`INSERT INTO users (id,user_code,name,email,referral_code,offer_token,balance_cents,total_earned_cents,email_verified,blocked,country_code,last_seen_at,created_at)
    VALUES (1,'U-1','blockeduser','b@example.com','REF1','OT-1',0,0,1,1,'PK',${now},${now})`);
  // TheoremReach $1.00 blocked ki wajah se held (nishan wala) +
  // ek aur held bina nishan ke (wall OFF jaisa — Admin wala).
  sqlite.exec(`INSERT INTO postbacks (txn_id,network,user_id,payout,credited_cents,subcent_microcents,status,raw_json,kind,created_at) VALUES
    ('theoremreach:tx1','TheoremReach',1,1.0,0,0,'held','{"held_blocked_or_unverified_user":true}','survey',${now}),
    ('theoremreach:tx2','TheoremReach',1,1.0,0,0,'held','{"held_offerwall_off":true}','survey',${now})`);
});

describe("1 — prerender scripts CSP mein allowlisted hain", () => {
  test("index.html ke har inline script ka hash CSP mein hai", () => {
    const h = src("client/index.html");
    const csp = src("server/src/server.ts");
    const scripts = [...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    expect(scripts.length).toBeGreaterThanOrEqual(3);
    for (const s of scripts) {
      const hash = createHash("sha256").update(s).digest("base64");
      expect(csp, `script hash ${hash}`).toContain(`'sha256-${hash}'`);
    }
    expect(csp).not.toContain("'unsafe-inline' https://accounts.google.com https://cdn.jsdelivr.net");
  });
});

describe("2 — Admin search owner ko sab milta hai, helper ko nahi", () => {
  const allTabs = new Set(["overview", "settings", "sitecontrols", "inbox", "users"]);
  test("owner: backup / settings / site controls milte hain", () => {
    expect(searchAdmin("backup", 8, allTabs, true).length).toBeGreaterThan(0);
    expect(searchAdmin("settings", 8, allTabs, true).some((e) => e.tab === "settings")).toBe(true);
    expect(searchAdmin("site controls", 8, allTabs, true).some((e) => e.tab === "sitecontrols")).toBe(true);
  });
  test("helper: owner-only entries nahi milti", () => {
    expect(searchAdmin("backup", 8, allTabs, false).length).toBe(0);
    expect(searchAdmin("settings", 8, allTabs, false).length).toBe(0);
  });
  test("Admin.tsx owner flag bhejta hai", () => {
    expect(src("client/src/Admin.tsx")).toContain('isOwner={actor.role === "owner"}');
  });
});

describe("6 — held partner paisa unblock par khud milta hai", () => {
  test("unblock: nishan wala credited, bina nishan wala held hi", async () => {
    await call("adminSetUserBlocked", { adminToken: ownerToken, userId: 1, blocked: false });
    const user = sqlite.query("SELECT balance_cents, total_earned_cents FROM users WHERE id=1").get() as any;
    // $1.00 payout, default 70% share = 70 cents.
    expect(user.balance_cents).toBe(70);
    expect(user.total_earned_cents).toBe(70);
    const rows = sqlite.query("SELECT txn_id, status, credited_cents FROM postbacks ORDER BY id").all() as any[];
    expect(rows[0]).toMatchObject({ status: "credited", credited_cents: 70 });
    expect(rows[1]).toMatchObject({ status: "held", credited_cents: 0 });
    const hist = sqlite.query("SELECT note, amount_cents FROM transactions WHERE user_id=1 AND kind='offer_credit'").all() as any[];
    expect(hist).toEqual([{ note: "TheoremReach survey completed", amount_cents: 70 }]);
  });
  test("dobara unblock par dohra paisa nahi", async () => {
    await call("adminSetUserBlocked", { adminToken: ownerToken, userId: 1, blocked: false });
    const user = sqlite.query("SELECT balance_cents FROM users WHERE id=1").get() as any;
    expect(user.balance_cents).toBe(70);
  });
});

describe("7 — Site Controls helper tak pohanchta hai", () => {
  test("adminGetMe siteControls deta hai", async () => {
    const me = (await call("adminGetMe", { adminToken: ownerToken })) as any;
    expect(me.siteControls).toBeDefined();
    expect(Array.isArray(me.siteControls.hidden)).toBe(true);
  });
  test("Admin.tsx controls adminGetMe se bhi set karta hai", () => {
    expect(src("client/src/Admin.tsx")).toContain("setVisibilityControls(me.data?.siteControls)");
  });
});

describe("8 — Dashboard History naam poora dikhta hai", () => {
  test("home history title truncate nahi, break-words hai", () => {
    const d = src("client/src/Dashboard.tsx");
    const i = d.indexOf('dash.home.history-row-title');
    expect(d.slice(i, i + 220)).toContain("break-words");
    expect(d.slice(i, i + 220)).not.toContain("truncate");
  });
});

describe("11 — signup password line khaali par laal nahi", () => {
  test("khaali = dim hint, likha chota = laal, 8+ = orange", () => {
    const a = src("client/src/App.tsx");
    expect(a).toContain('emailPass.length > 0 ? "text-red-600');
    expect(a).toContain('newPass.length > 0 ? "text-red-600');
    expect(a).toContain('"text-[var(--dim)]"');
  });
});
