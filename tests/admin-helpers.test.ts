// Admin helper roles (retest #24, owner order 2026-12-18).
// Integration test against a real migrated SQLite DB and the real
// action handlers: owner full access, helper tick enforcement
// server-side, session death on disable/reset/delete, permission
// removal biting immediately, username collisions refused.
import { beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import * as schema from "../server/src/schema";
import {
  ADMIN_ACTION_PERMISSIONS,
  ADMIN_PERMISSIONS,
  helperMayRunAction,
  parseAdminPermissions,
  serializeAdminPermissions,
} from "../server/src/adminPermissions";

process.env.ADMIN_PASSWORD = "OwnerPass123!";
// Imported after env is set (owner login reads it per attempt).
const { Actions, clearSettingsCacheForTests } = await import("../server/src/actions");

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
// Same batch shim shape as server.ts (sync driver, one transaction).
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
const ctx = {
  db: () => db,
  clientIp: "127.0.0.1",
  invalidateQueries: () => {},
} as never;
const call = async (action: string, args: Record<string, unknown>) =>
  (Actions as Record<string, { handler: (c: never, a: never) => Promise<never> }>)[
    action
  ]!.handler(ctx, args as never);

let ownerToken = "";
let helperId = 0;
let helperToken = "";

beforeAll(async () => {
  process.env.ADMIN_PASSWORD = "OwnerPass123!";
  const owner = (await call("adminLogin", {
    username: "admin",
    password: "OwnerPass123!",
  })) as { token: string; role: string };
  expect(owner.role).toBe("owner");
  ownerToken = owner.token;
  // Seed one user + one pending withdrawal for the approve test.
  sqlite.exec(
    `INSERT INTO users (user_code, name, email, referral_code, balance_cents, total_earned_cents, last_seen_at, created_at)
     VALUES ('U-TEST1', 'testuser', 'test@example.com', 'REFTEST1', 0, 1000, ${Date.now()}, ${Date.now()})`,
  );
  sqlite.exec(
    `INSERT INTO withdrawals (user_id, amount_cents, method, details_json, status, created_at)
     VALUES (1, 500, 'paypal', '{"email":"test@example.com"}', 'pending', ${Date.now()})`,
  );
});

describe("classification completeness (#24)", () => {
  test("every admin action is classified exactly once", () => {
    const adminActions = Object.keys(Actions).filter((a) =>
      a.startsWith("admin"),
    );
    for (const action of adminActions)
      expect(
        Object.prototype.hasOwnProperty.call(ADMIN_ACTION_PERMISSIONS, action),
        `${action} missing from ADMIN_ACTION_PERMISSIONS`,
      ).toBe(true);
    for (const action of Object.keys(ADMIN_ACTION_PERMISSIONS))
      expect(adminActions, `${action} classified but does not exist`).toContain(
        action,
      );
  });
  test("unmapped and owner-only actions refuse helpers", () => {
    expect(helperMayRunAction(["inbox"], "adminUpdateSettings")).toBe(false);
    expect(helperMayRunAction(["inbox"], "adminFutureThing")).toBe(false);
    expect(helperMayRunAction(["inbox"], "adminReply")).toBe(true);
    expect(helperMayRunAction(["users_manage"], "adminListUsers")).toBe(true);
    expect(helperMayRunAction(["withdrawals_approve"], "adminListWithdrawals")).toBe(true);
  });
});

describe("helper lifecycle (#24)", () => {
  test("owner creates inbox-only helper; collisions refused", async () => {
    const created = (await call("adminCreateHelper", {
      adminToken: ownerToken,
      username: "Ali-Helper",
      password: "HelperPass123!",
      permissions: ["inbox"],
    })) as { id: number; username: string };
    helperId = created.id;
    expect(created.username).toBe("ali-helper");
    // Same username again, owner's username, reserved name, weak pw.
    await expect(
      call("adminCreateHelper", {
        adminToken: ownerToken,
        username: "ali-helper",
        password: "HelperPass123!",
        permissions: [],
      }),
    ).rejects.toThrow(/already exists/);
    await expect(
      call("adminCreateHelper", {
        adminToken: ownerToken,
        username: "admin",
        password: "HelperPass123!",
        permissions: [],
      }),
    ).rejects.toThrow(/reserved|owner/);
    await expect(
      call("adminCreateHelper", {
        adminToken: ownerToken,
        username: "support",
        password: "HelperPass123!",
        permissions: [],
      }),
    ).rejects.toThrow(/reserved/);
    await expect(
      call("adminCreateHelper", {
        adminToken: ownerToken,
        username: "weak-helper",
        password: "password123",
        permissions: [],
      }),
    ).rejects.toThrow(/common|8 characters/);
  });

  test("helper signs in at same link; inbox works, owner sections refused", async () => {
    const login = (await call("adminLogin", {
      username: "ali-helper",
      password: "HelperPass123!",
    })) as { token: string; role: string; permissions: string[] };
    expect(login.role).toBe("helper");
    expect(login.permissions).toEqual(["inbox"]);
    helperToken = login.token;
    const me = (await call("adminGetMe", { adminToken: helperToken })) as {
      role: string;
      username: string;
    };
    expect(me).toMatchObject({ role: "helper", username: "ali-helper" });
    // Inbox tick: allowed.
    const threads = (await call("adminListThreads", {
      adminToken: helperToken,
      limit: 50,
      offset: 0,
      search: "",
    })) as { total: number };
    expect(threads.total).toBe(0);
    // Split ticks: inbox alone does not open Live Chat.
    await expect(
      call("adminGetLiveChat", { adminToken: helperToken }),
    ).rejects.toThrow(/permission/);
    // Owner-only: settings, balance, team, withdrawal approve.
    await expect(
      call("adminUpdateSettings", { adminToken: helperToken, minWithdrawCents: 500 }),
    ).rejects.toThrow(/owner/);
    await expect(
      call("adminAdjustBalance", {
        adminToken: helperToken,
        userId: 1,
        amountCents: 100,
        note: "x",
        countsIn: "none",
      }),
    ).rejects.toThrow(/owner/);
    await expect(
      call("adminCreateHelper", {
        adminToken: helperToken,
        username: "second-helper",
        password: "HelperPass123!",
        permissions: ["inbox"],
      }),
    ).rejects.toThrow(/owner/);
    await expect(
      call("adminDecideWithdrawal", {
        adminToken: helperToken,
        withdrawalId: 1,
        decision: "approved",
        note: "",
        paymentReference: "REF-1",
      }),
    ).rejects.toThrow(/permission/);
    await expect(
      call("adminListTeam", { adminToken: helperToken }),
    ).rejects.toThrow(/owner/);
  });

  test("withdrawals_approve tick lets helper approve; untick bites at once", async () => {
    // Audit #8: helper ka apna TapOne account linked ho tabhi faisla.
    sqlite.exec(`INSERT OR IGNORE INTO users (id, user_code, name, email, referral_code, balance_cents, total_earned_cents, last_seen_at, created_at)
     VALUES (2, 'U-TEST2', 'helperuser', 'helper@example.com', 'REFTEST2', 0, 0, ${Date.now()}, ${Date.now()})`);
    sqlite.exec(`UPDATE admin_helpers SET linked_user_id = 2 WHERE id = ${helperId}`);
    await call("adminUpdateHelper", {
      adminToken: ownerToken,
      helperId,
      permissions: ["inbox", "withdrawals_approve"],
      active: true,
    });
    const ok = (await call("adminDecideWithdrawal", {
      adminToken: helperToken,
      withdrawalId: 1,
      decision: "approved",
      note: "",
      paymentReference: "REF-HELPER-1",
    })) as { ok: boolean };
    expect(ok.ok).toBe(true);
    // Remove the tick: same live session is refused immediately.
    await call("adminUpdateHelper", {
      adminToken: ownerToken,
      helperId,
      permissions: ["inbox"],
      active: true,
    });
    await expect(
      call("adminListWithdrawals", {
        adminToken: helperToken,
        status: "all",
        limit: 50,
        offset: 0,
        search: "",
      }),
    ).rejects.toThrow(/permission/);
  });

  test("disable kills session + login; reset kills session; delete kills all", async () => {
    await call("adminUpdateHelper", {
      adminToken: ownerToken,
      helperId,
      permissions: ["inbox"],
      active: false,
    });
    await expect(call("adminGetMe", { adminToken: helperToken })).rejects.toThrow(
      /sign-in required/,
    );
    await expect(
      call("adminLogin", { username: "ali-helper", password: "HelperPass123!" }),
    ).rejects.toThrow(/Wrong username or password/);
    // Back on, sign in, then password reset kills that session.
    await call("adminUpdateHelper", {
      adminToken: ownerToken,
      helperId,
      permissions: ["inbox"],
      active: true,
    });
    const login2 = (await call("adminLogin", {
      username: "ali-helper",
      password: "HelperPass123!",
    })) as { token: string };
    await call("adminResetHelperPassword", {
      adminToken: ownerToken,
      helperId,
      password: "NewHelperPass123!",
    });
    await expect(
      call("adminGetMe", { adminToken: login2.token }),
    ).rejects.toThrow(/sign-in required/);
    await expect(
      call("adminLogin", { username: "ali-helper", password: "HelperPass123!" }),
    ).rejects.toThrow(/Wrong username or password/);
    const login3 = (await call("adminLogin", {
      username: "ali-helper",
      password: "NewHelperPass123!",
    })) as { token: string };
    await call("adminDeleteHelper", { adminToken: ownerToken, helperId });
    await expect(
      call("adminGetMe", { adminToken: login3.token }),
    ).rejects.toThrow(/sign-in required/);
    await expect(
      call("adminLogin", {
        username: "ali-helper",
        password: "NewHelperPass123!",
      }),
    ).rejects.toThrow(/Wrong username or password/);
  });

  test("owner still has full access after all of it", async () => {
    const me = (await call("adminGetMe", { adminToken: ownerToken })) as {
      role: string;
      permissions: string[];
    };
    expect(me.role).toBe("owner");
    expect(me.permissions.length).toBe(14);
    const team = (await call("adminListTeam", {
      adminToken: ownerToken,
    })) as { helpers: unknown[] };
    expect(team.helpers.length).toBe(0);
    const overview = (await call("adminGetOverview", {
      adminToken: ownerToken,
    })) as { stats: { users: number } };
    expect(overview.stats.users).toBe(2); // audit #8 linked helper user samet
  });
});

describe("split ticks (owner order 2026-12-18)", () => {
  test("14 individual ticks, each section enforced on its own", () => {
    expect(ADMIN_PERMISSIONS.length).toBe(14);
    // Overview only: no postbacks/contests/click-ads/content/inbox.
    expect(helperMayRunAction(["overview"], "adminGetOverview")).toBe(true);
    for (const action of [
      "adminListPostbacks",
      "adminGetDailyContest",
      "adminGetAffiliateContest",
      "adminListClickAds",
      "adminListContent",
      "adminListAnnouncements",
      "adminListNotifications",
      "adminListThreads",
      "adminGetLiveChat",
    ])
      expect(helperMayRunAction(["overview"], action), action).toBe(false);
    // Inbox and Live Chat are separate both ways.
    expect(helperMayRunAction(["inbox"], "adminReply")).toBe(true);
    expect(helperMayRunAction(["inbox"], "adminSendChatMessage")).toBe(false);
    expect(helperMayRunAction(["live_chat"], "adminSendChatMessage")).toBe(true);
    expect(helperMayRunAction(["live_chat"], "adminReply")).toBe(false);
    // Announcements / notifications / catalogue are separate.
    expect(helperMayRunAction(["announcements"], "adminCreateAnnouncement")).toBe(true);
    expect(helperMayRunAction(["announcements"], "adminListNotifications")).toBe(false);
    expect(helperMayRunAction(["announcements"], "adminListContent")).toBe(false);
    expect(helperMayRunAction(["notifications"], "adminMarkNotificationsRead")).toBe(true);
    expect(helperMayRunAction(["notifications"], "adminListAnnouncements")).toBe(false);
    expect(helperMayRunAction(["catalogue"], "adminListContent")).toBe(true);
    expect(helperMayRunAction(["catalogue"], "adminListInventory")).toBe(true);
    expect(helperMayRunAction(["catalogue"], "adminCreateAnnouncement")).toBe(false);
    // Contests / postbacks / Click Ads are separate.
    expect(helperMayRunAction(["contests"], "adminGetDailyContest")).toBe(true);
    expect(helperMayRunAction(["contests"], "adminGetOverview")).toBe(false);
    expect(helperMayRunAction(["postbacks"], "adminListPostbacks")).toBe(true);
    expect(helperMayRunAction(["postbacks"], "adminListClickAds")).toBe(false);
    expect(helperMayRunAction(["click_ads"], "adminListClickAds")).toBe(true);
    expect(helperMayRunAction(["click_ads"], "adminListPostbacks")).toBe(false);
  });

  test("old bundled keys expand; new saves stay literal", () => {
    expect(parseAdminPermissions('["inbox","content","reports"]')).toEqual([
      "inbox",
      "live_chat",
      "announcements",
      "notifications",
      "catalogue",
      "overview",
      "contests",
      "postbacks",
      "click_ads",
    ]);
    // A new inbox-only save must NOT expand into Live Chat.
    expect(parseAdminPermissions(serializeAdminPermissions(["inbox"]))).toEqual([
      "inbox",
    ]);
    expect(parseAdminPermissions(serializeAdminPermissions([]))).toEqual([]);
    expect(parseAdminPermissions('["bogus"]')).toEqual([]);
  });

  test("legacy helper row keeps access after split; re-save stores new keys", async () => {
    const created = (await call("adminCreateHelper", {
      adminToken: ownerToken,
      username: "legacy-helper",
      password: "LegacyPass123!",
      permissions: ["overview"],
    })) as { id: number };
    // Simulate a pre-split row with bundled keys.
    sqlite.exec(
      `UPDATE admin_helpers SET permissions_json = '["inbox","reports"]' WHERE id = ${created.id}`,
    );
    const login = (await call("adminLogin", {
      username: "legacy-helper",
      password: "LegacyPass123!",
    })) as { token: string; permissions: string[] };
    expect(login.permissions).toEqual([
      "inbox",
      "live_chat",
      "overview",
      "contests",
      "postbacks",
      "click_ads",
    ]);
    const postbacks = (await call("adminListPostbacks", {
      adminToken: login.token,
      status: "all",
      limit: 10,
      offset: 0,
      search: "",
    })) as { total: number };
    expect(postbacks.total).toBe(0);
    // Owner re-saves with individual ticks only: access narrows.
    await call("adminUpdateHelper", {
      adminToken: ownerToken,
      helperId: created.id,
      permissions: ["overview"],
      active: true,
    });
    await expect(
      call("adminListPostbacks", {
        adminToken: login.token,
        status: "all",
        limit: 10,
        offset: 0,
        search: "",
      }),
    ).rejects.toThrow(/permission/);
    const overview = (await call("adminGetOverview", {
      adminToken: login.token,
    })) as { stats: { users: number } };
    expect(overview.stats.users).toBe(2); // audit #8 linked helper user samet
    await call("adminDeleteHelper", {
      adminToken: ownerToken,
      helperId: created.id,
    });
  });
});

describe("step-up lasts the sign-in session (owner order 2026-12-18)", () => {
  test("mark older than 10 minutes passes; no mark refused", async () => {
    const stepUpKey =
      "admin_stepup_" +
      createHash("sha256").update(ownerToken).digest("hex").slice(0, 24);
    const setSetting = (key: string, value: string) =>
      sqlite.exec(
        `INSERT INTO settings (key, value) VALUES ('${key}', '${value}')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      );
    // 2FA on + step-up marked 2 hours ago (same live session).
    setSetting("admin_totp_secret", "JBSWY3DPEHPK3PXP");
    // Audit #3: proof secret se bandhi hoti hai ("<time>:<secret hash>").
    setSetting(stepUpKey, `${Date.now() - 2 * 60 * 60 * 1000}:${createHash("sha256").update("JBSWY3DPEHPK3PXP").digest("hex").slice(0, 24)}`);
    clearSettingsCacheForTests(); // Fix1031 #20: TTL 30s, sleep nahi
    const created = (await call("adminCreateHelper", {
      adminToken: ownerToken,
      username: "stepup-helper",
      password: "StepupPass123!",
      permissions: ["overview"],
    })) as { id: number };
    expect(created.id).toBeGreaterThan(0);
    // No mark at all: sensitive action refused.
    sqlite.exec(`DELETE FROM settings WHERE key = '${stepUpKey}'`);
    clearSettingsCacheForTests();
    await expect(
      call("adminCreateHelper", {
        adminToken: ownerToken,
        username: "stepup-helper-2",
        password: "StepupPass123!",
        permissions: [],
      }),
    ).rejects.toThrow(/Step-up verification required/);
    // Cleanup: 2FA off again, remove the helper.
    sqlite.exec(`DELETE FROM settings WHERE key = 'admin_totp_secret'`);
    clearSettingsCacheForTests();
    await call("adminDeleteHelper", {
      adminToken: ownerToken,
      helperId: created.id,
    });
  }, 20000);
});
