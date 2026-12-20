// Audit 2026-12-19 approved batch: 6-16, 22-24, 26, 28, 29, 31,
// 39, 40, 42 (5 aur 27 Ahmee ne nahi liye). Har number ka saboot.
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";
import { searchAdmin } from "../client/src/adminSearch";

process.env.ADMIN_PASSWORD = "AuditBatchAdminPass!";
process.env.TAPONE_SECRET_ENCRYPTION_KEY = "c".repeat(64);
delete process.env.RESEND_API_KEY;
delete process.env.TAPONE_BACKUP_MIRROR_DIR;
process.env.DATABASE_PATH = join(
  mkdtempSync(join(tmpdir(), "tapone-auditbatch-")),
  "t.db",
);
const A = await import("../server/src/actions");
const sqlite = new Database(":memory:");
for (const file of readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()) {
  for (const stmt of readFileSync(join("drizzle", file), "utf8").split("--> statement-breakpoint")) {
    const t = stmt.trim();
    if (!t) continue;
    try { sqlite.exec(t); } catch (e) {
      if (!/duplicate column name|already exists/i.test(String(e))) throw e;
    }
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
  (A.Actions as Record<string, { handler: (c: never, a: never) => Promise<any> }>)[action]!.handler(ctx, args as never);
const count = (sqlText: string): number =>
  Number((sqlite.query(sqlText).get() as { n: number }).n);
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const src = (p: string) => readFileSync(p, "utf8");

let ownerToken = "";
const NOW = Date.now();

beforeAll(async () => {
  const owner = await call("adminLogin", { username: "admin", password: "AuditBatchAdminPass!" });
  ownerToken = owner.token;
  // Referrer 1, invitee 2, helper ka apna account 3, aam user 4.
  sqlite.exec(
    `INSERT INTO users (id, user_code, name, email, referral_code, balance_cents, total_earned_cents, email_verified, face_verification_status, offer_token, last_seen_at, created_at) VALUES
     (1,'U-AB1','Referrer Full Name','ref@ab.example','REFAB1',0,9000,1,'verified','OT-REFAB12345',${NOW},${NOW}),
     (2,'U-AB2','Invitee Full Name','inv@ab.example','REFAB2',0,500,1,'verified','OT-INVAB12345',${NOW},${NOW}),
     (3,'U-AB3','Helper Own Account','helper@ab.example','REFAB3',0,700,1,'verified','OT-HLPAB12345',${NOW},${NOW}),
     (4,'U-AB4','محمد احمد خان','arab@ab.example','REFAB4',0,8000,1,'verified','OT-ARB1234567',${NOW},${NOW})`,
  );
  sqlite.exec(`UPDATE users SET referred_by_id = 1 WHERE id = 2`);
});

describe("audit 6+7: minimum $100 se upar nahi, settings version atomic", () => {
  test("minimum 200 dollar reject, setting nahi badli", async () => {
    await expect(call("adminUpdateSettings", { adminToken: ownerToken, minWithdrawCents: 20_000 }))
      .rejects.toThrow(/more than the \$100\.00 maximum/);
  });
  test("galat expected version: kuch save nahi hota, version bhi nahi badhta", async () => {
    const before = sqlite.query("SELECT value FROM settings WHERE key='admin_settings_version'").get() as { value: string } | null;
    const beforeVersion = before?.value ?? "0";
    await expect(call("adminUpdateSettings", {
      adminToken: ownerToken, showSignupCount24h: true, expectedSettingsVersion: 999_999,
    })).rejects.toThrow(/changed in another Admin tab/);
    const after = sqlite.query("SELECT value FROM settings WHERE key='admin_settings_version'").get() as { value: string } | null;
    expect(after?.value ?? "0").toBe(beforeVersion);
    const flag = sqlite.query("SELECT value FROM settings WHERE key='show_signup_count_24h'").get() as { value: string } | null;
    expect(flag?.value ?? "").not.toBe("1");
  });
  test("sahi version se save hota hai aur version ek badhta hai", async () => {
    const cur = sqlite.query("SELECT value FROM settings WHERE key='admin_settings_version'").get() as { value: string } | null;
    const v = Number.parseInt(cur?.value ?? "0", 10) || 0;
    const r = await call("adminUpdateSettings", {
      adminToken: ownerToken, minWithdrawCents: 500, expectedSettingsVersion: v,
    });
    expect(r.settingsVersion).toBe(v + 1);
  });
});

describe("audit 8: helper apna withdrawal/face nahi, link lazmi", () => {
  let helperToken = "";
  test("linked helper banta hai, email list mein dikhta hai", async () => {
    const made = await call("adminCreateHelper", {
      adminToken: ownerToken, username: "abhelper", password: "HelperPass123!",
      permissions: ["withdrawals_approve", "face_verify"], linkedUserEmail: "helper@ab.example",
    });
    expect(made.username).toBe("abhelper");
    const team = await call("adminListTeam", { adminToken: ownerToken });
    expect(team.helpers.find((h: any) => h.username === "abhelper")?.linkedUserEmail).toBe("helper@ab.example");
    const login = await call("adminLogin", { username: "abhelper", password: "HelperPass123!" });
    helperToken = login.token;
  });
  test("helper apne linked account ka withdrawal decide nahi kar sakta, doosray ka kar sakta hai", async () => {
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES
      (801,3,500,'paypal','{}','pending',${NOW}),(802,4,500,'paypal','{}','pending',${NOW})`);
    await expect(call("adminDecideWithdrawal", {
      adminToken: helperToken, withdrawalId: 801, decision: "approved", paymentReference: "AB-OWN-1",
    })).rejects.toThrow(/own withdrawal/);
    const ok = await call("adminDecideWithdrawal", {
      adminToken: helperToken, withdrawalId: 802, decision: "approved", paymentReference: "AB-OTHER-1",
    });
    expect(ok.ok).toBe(true);
  });
  test("bina link helper koi withdrawal decide nahi kar sakta", async () => {
    await call("adminCreateHelper", {
      adminToken: ownerToken, username: "abnolink", password: "HelperPass123!",
      permissions: ["withdrawals_approve"],
    });
    const login = await call("adminLogin", { username: "abnolink", password: "HelperPass123!" });
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES (803,4,500,'paypal','{}','pending',${NOW})`);
    await expect(call("adminDecideWithdrawal", {
      adminToken: login.token, withdrawalId: 803, decision: "approved", paymentReference: "AB-NOLINK-1",
    })).rejects.toThrow(/link your TapOne account/);
  });
  test("galat linked email reject", async () => {
    await expect(call("adminCreateHelper", {
      adminToken: ownerToken, username: "abbadlink", password: "HelperPass123!",
      permissions: [], linkedUserEmail: "nobody@ab.example",
    })).rejects.toThrow(/No TapOne account with that email/);
  });
});

describe("audit 9+10: permission table = handler, helper search filtered", () => {
  test("email deliveries owner-only table mein", () => {
    const perms = src("server/src/adminPermissions.ts");
    expect(perms).toContain('adminEmailDeliveries: null');
    expect(perms).toContain('adminResendEmail: null');
  });
  test("helper search owner-only naam nahi dikhata", () => {
    const allowed = new Set(["users", "withdrawals"]);
    for (const q of ["backup", "partner callback", "secret", "team", "redeem", "adjust balance"]) {
      const hits = searchAdmin(q, 8, allowed);
      for (const h of hits) {
        expect(h.ownerOnly ?? false).toBe(false);
        expect(allowed.has(h.tab)).toBe(true);
      }
    }
    // Owner ko wahi cheez milti hai.
    expect(searchAdmin("backup").length).toBeGreaterThan(0);
  });
});

describe("audit 11: partner ledger held alag, Click Ads estimate", () => {
  test("held raqam earned/remaining mein nahi", async () => {
    sqlite.exec(`INSERT INTO postbacks (network,txn_id,user_id,payout,credited_cents,status,created_at) VALUES
      ('AuditWall','ab-c1',1,2.00,100,'credited',${NOW}),
      ('AuditWall','ab-h1',1,3.00,0,'held',${NOW})`);
    const r = await call("adminPartnerLedger", { adminToken: ownerToken });
    const wall = r.partners.find((p: any) => p.partner === "AuditWall");
    expect(wall.earnedCents).toBe(200);
    expect(wall.heldCount).toBe(1);
    expect(wall.heldCents).toBe(300);
    expect(wall.remainingCents).toBe(200 - wall.receivedCents);
    expect(wall.earnedIsEstimate).toBe(false);
    const admin = src("client/src/Admin.tsx");
    expect(admin).toContain("estimate — confirm in the Adsterra panel");
    expect(admin).toContain("not counted in earned/remaining");
  });
});

describe("audit 12: bulk email + commission retry, dohra nahi", () => {
  test("bulk approve commission deta hai, email queue hoti hai", async () => {
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES (810,2,500,'paypal','{}','pending',${NOW})`);
    const r = await call("adminBulkApproveWithdrawals", {
      adminToken: ownerToken, ownerTick: true,
      items: [{ withdrawalId: 810, paymentReference: "AB-BULK-1" }],
    });
    expect(r.approved).toBe(1);
    expect(r.commissionPending).toEqual([]);
    // 8% of $5 first withdrawal = $0.40 referrer ko.
    expect(count("SELECT count(*) n FROM affiliate_withdrawal_commissions WHERE withdrawal_id = 810")).toBe(1);
    const bal = sqlite.query("SELECT balance_cents FROM users WHERE id = 1").get() as { balance_cents: number };
    expect(bal.balance_cents).toBeGreaterThanOrEqual(40);
    const actions = src("server/src/actions.ts");
    expect(actions).toContain("retryMissingWithdrawalCommissions");
    expect(actions).toContain('kind: "withdrawal_approved", to: u.email');
  });
  test("reh gaya commission agli bulk par retry, dohra paisa nahi", async () => {
    // Approved withdrawal bina marker (commission fail wala scene).
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at,decided_at) VALUES (811,2,500,'paypal','{}','approved',${NOW},${NOW + 1000})`);
    const before = (sqlite.query("SELECT balance_cents FROM users WHERE id = 1").get() as { balance_cents: number }).balance_cents;
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES (812,4,500,'paypal','{}','pending',${NOW})`);
    await call("adminBulkApproveWithdrawals", {
      adminToken: ownerToken, ownerTick: true,
      items: [{ withdrawalId: 812, paymentReference: "AB-BULK-2" }],
    });
    expect(count("SELECT count(*) n FROM affiliate_withdrawal_commissions WHERE withdrawal_id = 811")).toBe(1);
    const after = (sqlite.query("SELECT balance_cents FROM users WHERE id = 1").get() as { balance_cents: number }).balance_cents;
    expect(after).toBe(before + 25); // 5% of $5 doosri withdrawal
    // Dobara chalao — marker hai, paisa dobara nahi.
    sqlite.exec(`INSERT INTO withdrawals (id,user_id,amount_cents,method,details_json,status,created_at) VALUES (813,4,500,'paypal','{}','pending',${NOW})`);
    await call("adminBulkApproveWithdrawals", {
      adminToken: ownerToken, ownerTick: true,
      items: [{ withdrawalId: 813, paymentReference: "AB-BULK-3" }],
    });
    const again = (sqlite.query("SELECT balance_cents FROM users WHERE id = 1").get() as { balance_cents: number }).balance_cents;
    expect(again).toBe(after);
  });
});

describe("audit 13+14+15: announcements, dashboard count, lanes", () => {
  test("unread 100 se zyada ginna hai, mark-all ek query", async () => {
    const token = "ab-user-token-0123456789abcdef";
    sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',4,${NOW},${NOW})`);
    const values = Array.from({ length: 105 }, (_, i) =>
      `('announcement',NULL,'AB notice ${i}','body',NULL,${NOW + i},${NOW + i})`).join(",");
    sqlite.exec(`INSERT INTO announcements (kind,user_id,title,body,target,created_at,updated_at) VALUES ${values}`);
    const before = await call("getAnnouncements", { token });
    expect(before.unreadCount).toBeGreaterThanOrEqual(105);
    await call("markAnnouncementsRead", { token });
    const after = await call("getAnnouncements", { token });
    expect(after.unreadCount).toBe(0);
  });
  test("dashboard SQL count/sum, saaray invitee load nahi", () => {
    const actions = src("server/src/actions.ts");
    expect(actions).toContain("const [referralRow]");
    expect(actions).toContain("const [affiliateRow]");
  });
  test("google/light lane alag, queue cap par busy error", async () => {
    expect(A.actionLaneFor("signInWithGoogle")).toBe("google");
    expect(A.actionLaneFor("markAnnouncementsRead")).toBe("light");
    const lanes = A.createActionLaneRunner();
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const running = Array.from({ length: 51 }, () => lanes.run("admin", async () => { await gate; }));
    // admin lane: 1 chal raha + 50 queue = cap poora, agli reject.
    await expect(lanes.run("admin", async () => {})).rejects.toThrow(/busy right now/);
    release();
    await Promise.all(running);
  });
});

describe("audit 16: backup mirror copy + status sach", () => {
  test("mirror folder mein copy jati hai, status batata hai", async () => {
    const B = await import("../server/src/backup");
    const root = mkdtempSync(join(tmpdir(), "tapone-ab-mirror-"));
    const dbPath = join(root, "app.db");
    const fileDb = new Database(dbPath);
    fileDb.exec("CREATE TABLE t (id INTEGER)");
    fileDb.close();
    const backupDir = join(root, "backups");
    const mirrorDir = join(root, "mirror");
    const r = await B.runScheduledBackup({ dbPath, blobsDir: join(root, "blobs"), backupDir, mirrorDir });
    expect(r.status).toBe("created");
    if (r.status === "created") {
      expect(r.mirrored).toBe(true);
      const mirrored = readdirSync(mirrorDir).filter((f) => f.endsWith(".zip.enc"));
      expect(mirrored.length).toBe(1);
      expect(existsSync(join(mirrorDir, mirrored[0]!))).toBe(true);
    }
    process.env.TAPONE_BACKUP_MIRROR_DIR = mirrorDir;
    try {
      const status = B.getScheduledBackupStatus(dbPath);
      expect(status.mirrorConfigured).toBe(true);
      expect(status.mirrorCount).toBe(1);
      expect(status.mirrorLatestAt).not.toBeNull();
    } finally {
      delete process.env.TAPONE_BACKUP_MIRROR_DIR;
    }
    const admin = src("client/src/Admin.tsx");
    expect(admin).toContain("only truly offsite if that folder is on a separate volume");
  });
});

describe("audit 22+23+24: game card, history, poora naam achay size mein", () => {
  test("price hamesha 2 decimal, naam wrap, picture par game icon", () => {
    const app = src("client/src/App.tsx");
    expect(app).toContain("minimumFractionDigits: 2, maximumFractionDigits: 2");
    expect(app).not.toContain('replace(/\\.00$/, "")');
    expect(app).toContain("fallbackIcon");
    expect(app).toContain('min-h-[2.6em] break-words');
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).toContain('min-h-[2.5em] break-words font-display text-[15px]');
    const lib = src("client/src/lib.tsx");
    expect(lib).toContain("fallbackIcon ? Icons.game");
  });
  test("history note poora wrap, date mein saal", () => {
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).toContain('<p className="break-words text-sm font-semibold">{t.reasonCode ?');
    const lib = src("client/src/lib.tsx");
    expect(lib).toContain("urDate(d, true)");
    expect(lib).toContain('year: "numeric",\n    hour: "numeric"');
  });
  test("Top100/Live poora naam server se, client mein achha size wrap", async () => {
    const top = await call("getTopEarners", {});
    expect(top.items.some((i: any) => i.name === "Referrer Full Name")).toBe(true);
    expect(top.items.some((i: any) => i.name === "محمد احمد خان")).toBe(true);
    const live = src("client/src/LiveFeed.tsx");
    expect(live).toContain('break-words text-[15px] font-semibold leading-snug sm:text-base');
    expect(live).not.toContain("min-w-[56px]");
    expect(live).not.toContain("truncate text-sm font-semibold");
  });
});

describe("audit 26+28+29+31: globe band, Arabic order, bottom label, header", () => {
  test("globe menu bahar tap + Escape dono se band", () => {
    const app = src("client/src/App.tsx");
    expect(app).toContain('onClick={() => setLangMenuOpen(false)}');
    expect(app).toContain('e.key === "Escape"');
    const admin = src("client/src/Admin.tsx");
    expect(admin).toContain("useEscapeClose(open, () => setOpen(false))");
  });
  test("raqam isolate, +raqam ek unit, teer RTL ulta", () => {
    const lib = src("client/src/lib.tsx");
    expect(lib).toContain("export function fmtSigned");
    expect(lib).toContain('dir="ltr"');
    for (const f of ["client/src/Dashboard.tsx", "client/src/LiveFeed.tsx", "client/src/PromoterPanel.tsx"]) {
      expect(src(f)).not.toContain("+{fmt(");
      expect(src(f)).toContain("fmtSigned(");
    }
    expect(src("client/src/theme.css")).toContain('[dir="rtl"] .rtl-flip-arrow');
    expect(src("client/src/Dashboard.tsx")).toContain("rtl-flip-arrow");
  });
  test("bottom nav label cut nahi, wrap hota hai", () => {
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).toContain('line-clamp-2 w-full break-words text-center'); // Fix 24: 2 lines max
    expect(dash).not.toContain('w-full truncate text-center leading-4');
  });
  test("header button wrap, sign-in card mein Continue", () => {
    const app = src("client/src/App.tsx");
    expect(app).toContain('tp(lang, "Continue")');
    expect(app).not.toContain('<span className="min-w-0 truncate">{tp(lang, "Start earning")}');
    expect(app).toContain('<span className="min-w-0 break-words">{tp(lang, "Start earning")}');
  });
});

describe("audit 39+40+42: token auto, field error, support text", () => {
  test("help token account se khud, likhna nahi, server apna rakhta hai", async () => {
    const token = "ab-help-token-0123456789abcdef";
    sqlite.exec(`INSERT INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',4,${NOW},${NOW})`);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    await call("sendHelpMessage", {
      token, subject: "Other question", body: "AB help test",
      imageDataBase64: png, imageMimeType: "image/png",
    });
    const row = sqlite.query("SELECT offer_token FROM messages WHERE body = 'AB help test'").get() as { offer_token: string };
    expect(row.offer_token).toBe("OT-ARB1234567");
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).toContain("readOnly");
    expect(dash).toContain("filled in from your account");
    expect(dash).not.toContain("Please enter your Offer Token.");
  });
  test("galti usi field ke neechay laal, focus wahi", () => {
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).toContain("help-subject-error");
    expect(dash).toContain("help-body-error");
    expect(dash).toContain("help-image-error");
    expect(dash).toContain("document.getElementById(firstBad)?.focus()");
    const app = src("client/src/App.tsx");
    expect(app).toContain("support-country-error");
    expect(app).toContain("support-email-error");
    expect(app).toContain("support-message-error");
  });
  test("forum/testimonials/careers support rabta text, button nahi", () => {
    const content = src("server/src/staticContent.ts");
    expect(content.split('{ heading: "Contact us through Support"').length - 1).toBe(3);
    expect(content).toContain("partnership idea that matches our work");
    expect(content).toContain("job question");
  });
});

describe("audit 47: raqam na toote (300+ baray test), level ceiling", () => {
  test("har currency x bari raqam: number ek tukra, fit class milta hai", async () => {
    const { FALLBACK_RATES } = await import("../server/src/currencies");
    const { fmtIn, moneyFitClass } = await import("../client/src/lib");
    const codes = Object.keys(FALLBACK_RATES);
    expect(codes.length).toBeGreaterThanOrEqual(150);
    let combos = 0;
    for (const code of codes) {
      for (const cents of [11_793, 9_999_999]) {
        const text = fmtIn(cents, code, FALLBACK_RATES[code]!);
        const raw = text.replace(/[\u2066\u2069]/g, "");
        const cut = raw.lastIndexOf(" ");
        const numberPart = cut > 0 ? raw.slice(cut + 1) : raw;
        // Number ke andar space nahi — tootnay ki jagah hi nahi.
        expect(numberPart).not.toContain(" ");
        expect(numberPart.length).toBeGreaterThan(0);
        for (const size of ["4xl", "2xl", "xl", "lg", "base", "card", "checkin"] as const)
          expect(moneyFitClass(text, size).length).toBeGreaterThan(0);
        combos++;
      }
    }
    expect(combos).toBeGreaterThanOrEqual(300);
    const lib = src("client/src/lib.tsx");
    expect(lib).toContain('className="whitespace-nowrap">{raw.slice(cut + 1)}');
    expect(lib).not.toContain("break-words [unicode-bidi:isolate]");
  });
  test("level ceiling server se aata hai, UI mein kahin nahi dikhta (owner 2026-12-19)", async () => {
    const token = "ab-level-token-0123456789abcdef";
    sqlite.exec(`INSERT OR REPLACE INTO sessions (token,user_id,created_at,last_seen_at) VALUES ('${hash(token)}',1,${NOW},${NOW})`);
    const lvl = await call("getLevel", { token });
    expect(lvl.maxTitleLevel).toBeGreaterThan(0);
    expect(lvl.maxTitleLevel).toBe(Math.max(...lvl.titles.map((t: any) => t.level)));
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).not.toContain("maxTitleLevel");
  });
});

// Audit 49, 51, 59, 60, 61, 62, 81 + speed + i18n recursion guard
// (owner approved 2026-12-19).
describe("audit 49/51/59/60/61/62/81 + speed", () => {
  const src = (p: string) => readFileSync(p, "utf8");
  test("49: har jagah Privilege, Privileges nahi", () => {
    for (const p of ["client/src/Dashboard.tsx", "client/src/siteControls.ts"]) {
      expect(src(p)).not.toContain("Privileges");
      expect(src(p)).toContain("Privilege");
    }
  });
  test("51: History check-in calendar icon, 17 wala emoji nahi", () => {
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).not.toContain("📅");
    expect(dash).toContain('Icons.calendar("h-6 w-6")');
  });
  test("59: iPad/bari screen width, mobile same", () => {
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).toContain("md:max-w-3xl lg:max-w-5xl");
    expect(dash).toContain("2xl:max-w-6xl");
    expect(src("client/src/App.tsx")).toContain("md:max-w-3xl lg:max-w-6xl");
  });
  test("60: dark footer gehra band, chip safed", () => {
    expect(src("client/src/theme.css")).toContain("--ink-soft: #0f0b09;");
    expect(src("client/src/lib.tsx")).toContain("dark:bg-white/90");
  });
  test("61: Admin success green nahi, orange", () => {
    const panel = src("client/src/PromoterPanelsAdmin.tsx");
    expect(panel).not.toContain("emerald");
    expect(panel).not.toContain("turns green");
  });
  test("62: Level raqam user currency mein", () => {
    const dash = src("client/src/Dashboard.tsx");
    expect(dash).toContain('tf("Every {0} you earn raises you one level.');
    expect(dash).not.toContain("Every $1 you earn");
  });
  test("81: face photo auto-delete, hash rehta hai, pending safe", () => {
    const act = src("server/src/actions.ts");
    expect(act).toContain("TAPONE_FACE_PHOTO_RETENTION_DAYS");
    expect(act).toContain("status IN ('approved', 'rejected')");
    expect(act).toContain("UPDATE face_photo_hashes SET image_url = ''");
    expect(act).not.toContain("DELETE FROM face_photo_hashes");
  });
  test("speed: dashboard chunk preload + staleTime cache", () => {
    const app = src("client/src/App.tsx");
    expect(app).toContain("tapone3.session");
    expect(app).toContain("staleTime: 60_000");
    expect(src("client/src/Dashboard.tsx")).toContain("staleTime: 30_000");
  });
  test("i18n: {0} template pattern recursion nahi karta (300 baar)", async () => {
    const { t, tf } = await import("../client/src/i18n");
    for (let i = 0; i < 300; i++) {
      expect(tf("ar" as never, "Daily Contest prize — {0}", "PKR 100")).toContain("PKR 100");
      expect(t("ar" as never, "Daily Contest prize — {0}")).toBe("Daily Contest prize — {0}");
    }
  });
});
