// Fix19 problems 7-9 (owner order 2026-12-18):
// 7) helper taqat tick jitni (chat filter, announcements caps,
//    catalogue view-only, users_view block nahi, apni face/
//    withdrawal nahi, withdrawal reject roz had + amount cap)
// 8) TOTP guess race: concurrent try par bhi 5 galat = 15min lock,
//    helper par bhi lock + owner alert, code band/reset = login band
// 9) backup/CSV download stepup poora session, fail-open band
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import * as schema from "../server/src/schema";
import {
  adminDownloadStepUpOk,
  helperMayRunAction,
} from "../server/src/adminPermissions";

process.env.ADMIN_PASSWORD = "OwnerPass123!";
const { Actions, clearSettingsCacheForTests } = await import(
  "../server/src/actions"
);

const sqlite = new Database(":memory:");
for (const file of readdirSync("drizzle")
  .filter((f) => f.endsWith(".sql"))
  .sort()) {
  const text = readFileSync(join("drizzle", file), "utf8");
  for (const stmt of text.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim();
    if (!trimmed) continue;
    try {
      sqlite.exec(trimmed);
    } catch (err) {
      if (!/duplicate column name|already exists/i.test(String(err)))
        throw err;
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
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  },
});
const call = async (
  action: string,
  args: Record<string, unknown>,
  ip = "127.0.0.1",
) =>
  (Actions as Record<string, { handler: (c: never, a: never) => Promise<never> }>)[
    action
  ]!.handler(
    { db: () => db, clientIp: ip, invalidateQueries: () => {} } as never,
    args as never,
  );

// --- TOTP code banana (test ke liye, server wala hi hisaab) ---
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function totpAt(secret: string, step: number): string {
  let bits = 0, value = 0;
  const bytes: number[] = [];
  for (const ch of secret.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(msg).digest();
  const off = (digest[19] ?? 0) & 15;
  const code =
    (((digest[off] ?? 0) & 127) << 24) |
    ((digest[off + 1] ?? 0) << 16) |
    ((digest[off + 2] ?? 0) << 8) |
    (digest[off + 3] ?? 0);
  return String(code % 1_000_000).padStart(6, "0");
}
const totpNow = (secret: string) =>
  totpAt(secret, Math.floor(Date.now() / 30_000));
function wrongTotp(secret: string): string {
  const now = Math.floor(Date.now() / 30_000);
  const valid = new Set([now - 1, now, now + 1].map((s) => totpAt(secret, s)));
  for (const c of ["000000", "111111", "222222", "333333", "444444"])
    if (!valid.has(c)) return c;
  throw new Error("no wrong code");
}

let ownerToken = "";
const tokens: Record<string, string> = {};
const helperIds: Record<string, number> = {};

async function makeHelper(
  username: string,
  permissions: string[],
): Promise<string> {
  const created = (await call("adminCreateHelper", {
    adminToken: ownerToken,
    username,
    // Audit #8: ali.helper ka doosra account user 1 hai.
    ...(username === "ali.helper" ? { linkedUserEmail: "alihelper@example.com" } : {}),
    password: "HelperPass123!",
    permissions,
  })) as { id: number };
  helperIds[username] = created.id;
  const login = (await call("adminLogin", {
    username,
    password: "HelperPass123!",
  })) as { token: string };
  tokens[username] = login.token;
  return login.token;
}
const setting = (key: string): string | null =>
  (sqlite.query("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | null)?.value ?? null;
const count = (sqlText: string): number =>
  Number(
    (sqlite.query(sqlText).get() as { n: number }).n,
  );

beforeAll(async () => {
  const owner = (await call("adminLogin", {
    username: "admin",
    password: "OwnerPass123!",
  })) as { token: string; role: string };
  expect(owner.role).toBe("owner");
  ownerToken = owner.token;
  const now = Date.now();
  // User 1 = money helper ki doosri pehchan; user 2 = aam user.
  sqlite.exec(
    `INSERT INTO users (id, user_code, name, email, referral_code, balance_cents, total_earned_cents, last_seen_at, created_at)
     VALUES (1, 'U-ALI1', 'Ali Helper', 'alihelper@example.com', 'REFALI1', 0, 5000, ${now}, ${now}),
            (2, 'U-OTHER', 'Other User', 'other@example.com', 'REFOTHER', 0, 5000, ${now}, ${now})`,
  );
  sqlite.exec(
    `INSERT INTO content_items (id, kind, title, provider, reward_cents, active, created_at)
     VALUES (1, 'game', 'Live Game', 'Partner', 500, 1, ${now})`,
  );
});

describe("7 helper taqat tick jitni", () => {
  test("live chat: helper link/phone/@ nahi, owner par bandish nahi, official delete nahi", async () => {
    const token = await makeHelper("chat-helper", [
      "live_chat", "announcements", "catalogue", "users_view",
    ]);
    for (const body of [
      "visit www.example.com now",
      "call me 0300 1234567",
      "message @somehandle please",
    ])
      await expect(
        call("adminSendChatMessage", { adminToken: token, body }),
      ).rejects.toThrow(/not allowed in Live Chat/);
    const ok = (await call("adminSendChatMessage", {
      adminToken: token,
      body: "Assalamualaikum, kaise madad karun?",
    })) as { id: number };
    expect(ok.id).toBeGreaterThan(0);
    // Owner ka scene same: link bhej sakta hai.
    const ownerMsg = (await call("adminSendChatMessage", {
      adminToken: ownerToken,
      body: "Official update: www.tapone.store",
    })) as { id: number };
    await expect(
      call("adminDeleteChatMessage", {
        adminToken: token,
        messageId: ownerMsg.id,
      }),
    ).rejects.toThrow(/cannot delete Official/);
    expect(count(`SELECT count(*) n FROM chat_messages WHERE id = ${ownerMsg.id}`)).toBe(1);
    // User message helper ura sakta hai (moderate tick).
    sqlite.exec(
      `INSERT INTO chat_messages (id, user_id, role, body, created_at) VALUES (900, 2, 'user', 'spam', ${Date.now()})`,
    );
    await call("adminDeleteChatMessage", { adminToken: token, messageId: 900 });
    expect(count("SELECT count(*) n FROM chat_messages WHERE id = 900")).toBe(0);
    // Helper ke parhne se owner ka unread marker nahi hilta.
    await call("adminMarkLiveChatRead", { adminToken: token });
    expect(setting("admin_livechat_last_read_id")).toBeNull();
    await call("adminMarkLiveChatRead", { adminToken: ownerToken });
    expect(setting("admin_livechat_last_read_id")).not.toBeNull();
  });

  test("announcements: helper no link, expiry <=30d; edit/delete owner-only", async () => {
    const token = tokens["chat-helper"]!;
    const base = { adminToken: token, title: "Update", body: "Site update hai." };
    // Events parked (2026-12-19): kind "event" ab enum mein hi nahi —
    // helper ho ya owner, naya event ban hi nahi sakta. Uska proof
    // tests/events-parked-20261219.test.ts mein hai (request schema).
    await expect(
      call("adminCreateAnnouncement", {
        ...base, kind: "announcement", body: "go www.example.com", expiresInDays: 7,
      }),
    ).rejects.toThrow(/not allowed in a helper announcement/);
    await expect(
      call("adminCreateAnnouncement", { ...base, kind: "announcement", expiresInDays: null }),
    ).rejects.toThrow(/expire within 30 days/);
    await expect(
      call("adminCreateAnnouncement", { ...base, kind: "announcement", expiresInDays: 90 }),
    ).rejects.toThrow(/expire within 30 days/);
    const made = (await call("adminCreateAnnouncement", {
      ...base, kind: "announcement", expiresInDays: 7,
    })) as { id: number };
    expect(made.id).toBeGreaterThan(0);
    await expect(
      call("adminUpdateAnnouncement", {
        adminToken: token, id: made.id, kind: "announcement",
        title: "Badla", body: "Badla hua",
      }),
    ).rejects.toThrow(/Only the owner/);
    await expect(
      call("adminDeleteAnnouncement", { adminToken: token, id: made.id }),
    ).rejects.toThrow(/Only the owner/);
    expect(helperMayRunAction(["announcements"], "adminUpdateAnnouncement")).toBe(false);
    expect(helperMayRunAction(["announcements"], "adminDeleteAnnouncement")).toBe(false);
    // Owner: link + no expiry, sab same (kind sirf announcement).
    const ownerMade = (await call("adminCreateAnnouncement", {
      adminToken: ownerToken, kind: "announcement", title: "Update",
      body: "Dekho www.tapone.store", expiresInDays: null,
    })) as { id: number };
    expect(ownerMade.id).toBeGreaterThan(0);
  });

  test("catalogue: helper sirf dekhe, live game hide/change owner-only", async () => {
    const token = tokens["chat-helper"]!;
    const list = (await call("adminListContent", {
      adminToken: token, limit: 10, offset: 0, search: "", kind: "all",
    })) as { total: number };
    expect(list.total).toBeGreaterThan(0);
    const upsert = {
      adminToken: token, id: 1, kind: "game", title: "Chhupaya Hua",
      provider: "Partner", description: "", rewardCents: 500, url: "",
      feedUrl: null, feedAuthKind: "none", feedCategory: "",
      feedCategoryMode: "include", imageUrl: null, badge: null,
      platform: "android", milestones: [], countries: "XX",
      featured: false, active: false, sortOrder: 0,
    };
    await expect(call("adminUpsertContent", upsert)).rejects.toThrow(/Only the owner/);
    await expect(
      call("adminSetContentActive", { adminToken: token, id: 1, active: false }),
    ).rejects.toThrow(/Only the owner/);
    await expect(
      call("adminDeleteContent", { adminToken: token, id: 1 }),
    ).rejects.toThrow();
    expect(helperMayRunAction(["catalogue"], "adminUpsertContent")).toBe(false);
    expect(helperMayRunAction(["catalogue"], "adminSetContentActive")).toBe(false);
    const row = sqlite
      .query("SELECT title, active FROM content_items WHERE id = 1")
      .get() as { title: string; active: number };
    expect(row).toEqual({ title: "Live Game", active: 1 });
  });

  test("users_view helper block nahi kar sakta, users_manage wala kar sakta hai", async () => {
    const viewToken = tokens["chat-helper"]!;
    await expect(
      call("adminSetUserBlocked", { adminToken: viewToken, userId: 2, blocked: true }),
    ).rejects.toThrow(/permission/);
    expect(helperMayRunAction(["users_view"], "adminSetUserBlocked")).toBe(false);
    expect(helperMayRunAction(["users_manage"], "adminSetUserBlocked")).toBe(true);
    const manageToken = await makeHelper("manage-helper", ["users_manage"]);
    await call("adminSetUserBlocked", { adminToken: manageToken, userId: 2, blocked: true });
    expect(count("SELECT blocked n FROM users WHERE id = 2")).toBe(1);
    await call("adminSetUserBlocked", { adminToken: manageToken, userId: 2, blocked: false });
    expect(count("SELECT blocked n FROM users WHERE id = 2")).toBe(0);
  });

  test("apni doosri pehchan ki face/withdrawal nahi; reject amount + roz had", async () => {
    const token = await makeHelper("ali.helper", [
      "withdrawals_approve", "face_verify",
    ]);
    const now = Date.now();
    // Apni withdrawal ($5) approve/reject dono mana (email/name match).
    sqlite.exec(
      `INSERT INTO withdrawals (id, user_id, amount_cents, method, details_json, status, created_at)
       VALUES (101, 1, 500, 'paypal', '{}', 'pending', ${now})`,
    );
    await expect(
      call("adminDecideWithdrawal", {
        adminToken: token, withdrawalId: 101, decision: "approved",
        note: "", paymentReference: "REF1",
      }),
    ).rejects.toThrow(/your own withdrawal/);
    await expect(
      call("adminDecideWithdrawal", {
        adminToken: token, withdrawalId: 101, decision: "rejected",
        note: "", paymentReference: "",
      }),
    ).rejects.toThrow(/your own withdrawal/);
    // Apni face approve mana.
    sqlite.exec(
      `INSERT INTO face_verifications (id, user_id, withdrawal_id, status, image_url, created_at)
       VALUES (201, 1, NULL, 'pending', 'blob://x', ${now})`,
    );
    await expect(
      call("adminDecideFaceVerification", {
        adminToken: token, id: 201, decision: "approved",
      }),
    ).rejects.toThrow(/your own face/);
    // Doosray ki $11 reject: amount cap.
    sqlite.exec(
      `INSERT INTO withdrawals (id, user_id, amount_cents, method, details_json, status, created_at)
       VALUES (102, 2, 1100, 'paypal', '{}', 'pending', ${now})`,
    );
    await expect(
      call("adminDecideWithdrawal", {
        adminToken: token, withdrawalId: 102, decision: "rejected",
        note: "", paymentReference: "",
      }),
    ).rejects.toThrow(/above \$10 is owner-only/);
    // Roz reject had: 20 reject ok, 21st mana.
    for (let i = 0; i < 21; i++)
      sqlite.exec(
        `INSERT INTO withdrawals (id, user_id, amount_cents, method, details_json, status, created_at)
         VALUES (${200 + i}, 2, 500, 'paypal', '{}', 'pending', ${now})`,
      );
    for (let i = 0; i < 20; i++)
      await call("adminDecideWithdrawal", {
        adminToken: token, withdrawalId: 200 + i, decision: "rejected",
        note: "", paymentReference: "",
      });
    await expect(
      call("adminDecideWithdrawal", {
        adminToken: token, withdrawalId: 220, decision: "rejected",
        note: "", paymentReference: "",
      }),
    ).rejects.toThrow(/Daily helper rejection limit/);
    expect(
      count("SELECT count(*) n FROM withdrawals WHERE id BETWEEN 200 AND 219 AND status = 'rejected'"),
    ).toBe(20);
  }, 30000);
});

describe("8 TOTP guess race + helper lock/alert + band/reset login band", () => {
  test("helper code on/off/reset: khula login band, replay mana", async () => {
    const tokenA = await makeHelper("totp-helper", ["overview"]);
    const id = helperIds["totp-helper"]!;
    const on = (await call("adminSetHelperTotp", {
      adminToken: ownerToken, helperId: id, enabled: true,
    })) as { secret: string };
    expect(on.secret).toBeTruthy();
    // Code on hotay hi purana khula login band.
    await expect(call("adminGetMe", { adminToken: tokenA })).rejects.toThrow();
    // Bina code: prompt, token nahi.
    const prompt = (await call("adminLogin", {
      username: "totp-helper", password: "HelperPass123!",
    })) as { token: string | null; totpRequired: boolean };
    expect(prompt.token).toBeNull();
    expect(prompt.totpRequired).toBe(true);
    const code = totpNow(on.secret);
    const loginB = (await call("adminLogin", {
      username: "totp-helper", password: "HelperPass123!", totpCode: code,
    })) as { token: string };
    expect(loginB.token).toBeTruthy();
    // Wohi code dobara (replay) mana.
    await expect(
      call("adminLogin", {
        username: "totp-helper", password: "HelperPass123!", totpCode: code,
      }, "10.0.0.99"),
    ).rejects.toThrow(/Wrong authenticator code/);
    // Code band: khula login band, phir password-only login chale.
    await call("adminSetHelperTotp", {
      adminToken: ownerToken, helperId: id, enabled: false,
    });
    await expect(
      call("adminGetMe", { adminToken: loginB.token }),
    ).rejects.toThrow();
    const loginC = (await call("adminLogin", {
      username: "totp-helper", password: "HelperPass123!",
    })) as { token: string };
    expect(loginC.token).toBeTruthy();
    // Reset (naya secret): khula login phir band.
    const reset = (await call("adminSetHelperTotp", {
      adminToken: ownerToken, helperId: id, enabled: true,
    })) as { secret: string };
    expect(reset.secret).not.toBe(on.secret);
    await expect(
      call("adminGetMe", { adminToken: loginC.token }),
    ).rejects.toThrow();
    tokens["totp-secret"] = reset.secret;
  }, 30000);

  test("helper concurrent 12 galat code: 5 par lock, alert, sahi code bhi mana", async () => {
    const secret = tokens["totp-secret"]!;
    const id = helperIds["totp-helper"]!;
    const wrong = wrongTotp(secret);
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, i) =>
        call(
          "adminLogin",
          {
            username: "totp-helper",
            password: "HelperPass123!",
            totpCode: wrong,
          },
          `10.1.0.${i + 1}`,
        ),
      ),
    );
    expect(results.every((r) => r.status === "rejected")).toBe(true);
    const lockedUntil = Number(setting(`helper_totp_locked_until_${id}`) ?? 0);
    expect(lockedUntil).toBeGreaterThan(Date.now());
    expect(lockedUntil).toBeLessThanOrEqual(Date.now() + 15 * 60 * 1000);
    expect(setting(`helper_totp_fail_count_${id}`)).toBe("0");
    // Owner ko alert (bell + business email route) gaya.
    expect(
      count(
        "SELECT count(*) n FROM admin_notifications WHERE user_name LIKE '%totp-helper%'",
      ),
    ).toBeGreaterThan(0);
    // Sahi code bhi lock mein mana (nayi IP, login-lock alag hai).
    await expect(
      call(
        "adminLogin",
        {
          username: "totp-helper",
          password: "HelperPass123!",
          totpCode: totpNow(secret),
        },
        "10.2.0.1",
      ),
    ).rejects.toThrow(/locked for 15 minutes/);
    // Owner code band karay to lock saaf + login phir chale.
    await call("adminSetHelperTotp", {
      adminToken: ownerToken, helperId: id, enabled: false,
    });
    expect(setting(`helper_totp_locked_until_${id}`)).toBeNull();
    const login = (await call("adminLogin", {
      username: "totp-helper", password: "HelperPass123!",
    })) as { token: string };
    expect(login.token).toBeTruthy();
  }, 60000);

  test("owner concurrent 12 galat stepup code: theek 5 wrong, baaki locked", async () => {
    const secret = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    sqlite.exec(
      `INSERT INTO settings (key, value) VALUES ('admin_totp_secret', '${secret}')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
    clearSettingsCacheForTests();
    const wrong = wrongTotp(secret);
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        call("adminStepUpVerify", { adminToken: ownerToken, code: wrong }),
      ),
    );
    const messages = results.map((r) =>
      r.status === "rejected" ? String((r.reason as Error).message) : "ok",
    );
    expect(messages.filter((m) => /Wrong authenticator/.test(m)).length).toBe(5);
    expect(messages.filter((m) => /locked for 15 minutes/.test(m)).length).toBe(7);
    expect(Number(setting("admin_totp_locked_until") ?? 0)).toBeGreaterThan(Date.now());
    // Sahi code bhi lock mein mana.
    await expect(
      call("adminStepUpVerify", { adminToken: ownerToken, code: totpNow(secret) }),
    ).rejects.toThrow(/locked for 15 minutes/);
    // Cleanup: 2FA + lock saaf.
    sqlite.exec(
      "DELETE FROM settings WHERE key IN ('admin_totp_secret','admin_totp_fail_count','admin_totp_locked_until')",
    );
    clearSettingsCacheForTests();
  }, 60000);
});

describe("9 download stepup poora session, fail-open band", () => {
  test("pure decision: purana mark chale, garbage/future/no-mark mana", () => {
    const now = 1_800_000_000_000;
    expect(adminDownloadStepUpOk("", null, now)).toBe(true); // 2FA off
    expect(adminDownloadStepUpOk(null, null, now)).toBe(true);
    // 10 minute se purana, 2 ghantay / 23 ghantay purana mark: chale.
    expect(adminDownloadStepUpOk("secret", String(now - 11 * 60_000), now)).toBe(true);
    expect(adminDownloadStepUpOk("secret", String(now - 2 * 3_600_000), now)).toBe(true);
    expect(adminDownloadStepUpOk("secret", String(now - 23 * 3_600_000), now)).toBe(true);
    expect(adminDownloadStepUpOk("secret", null, now)).toBe(false);
    expect(adminDownloadStepUpOk("secret", "0", now)).toBe(false);
    expect(adminDownloadStepUpOk("secret", "garbage", now)).toBe(false);
    expect(adminDownloadStepUpOk("secret", String(now + 3_600_000), now)).toBe(false);
  });
  test("server.ts download check fail-closed hai, 10min wala scene gaya", () => {
    const src = readFileSync("server/src/server.ts", "utf8");
    const at = src.indexOf("const adminStepUpOk");
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 900);
    expect(block).toContain("adminDownloadStepUpOk");
    expect(block).toContain("catch { return false; }");
    expect(block).not.toContain("10*60*1000");
    expect(block).not.toContain("return true");
  });
});
