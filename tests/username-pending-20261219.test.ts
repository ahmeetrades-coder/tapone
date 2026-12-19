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
  mkdtempSync(join(tmpdir(), "tapone-userpending-")),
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
const pw = "ProbePass123!";
// Local test mein Resend key nahi, is liye status email_unavailable
// aata hai — asal baat ye hai ke "username taken" error nahi aata
// aur code row ban jati hai, bilkul live jaisay code bheja gaya ho.
const ageCodes = () =>
  sqlite.exec(
    "UPDATE email_verifications SET created_at = created_at - 120000",
  );
const userRows = () =>
  sqlite
    .query("SELECT name,email,email_verified FROM users ORDER BY id")
    .all() as Array<{ name: string; email: string; email_verified: number }>;

describe("unverified signup username 2026-12-19", () => {
  test("wohi email + wohi username dobara: taken nahi aata", async () => {
    const first = await call("signUpWithEmail", {
      email: "ahmee@example.com",
      password: pw,
      name: "ahmeeking",
    });
    expect(first.status).toBe("email_unavailable");
    expect(userRows()).toEqual([
      { name: "ahmeeking", email: "ahmee@example.com", email_verified: 0 },
    ]);
    // Banda code verify kiye baghair wapis aaya, wohi sab dobara.
    ageCodes();
    const again = await call("signUpWithEmail", {
      email: "ahmee@example.com",
      password: pw,
      name: "ahmeeking",
    });
    expect(again.status).toBe("email_unavailable");
    // Baray haroof mein bhi wohi username usi ka hai.
    ageCodes();
    const cased = await call("signUpWithEmail", {
      email: "AHMEE@example.com",
      password: pw,
      name: "AhmeeKing",
    });
    expect(cased.status).toBe("email_unavailable");
    expect(userRows().length).toBe(1);
    // Email-first check usay signup par hi bhejta hai, login par nahi.
    const next = await call("checkEmailAccount", {
      email: "ahmee@example.com",
    });
    expect(next.next).toBe("signup");
  });

  test("doosra banda wohi username nahi le sakta", async () => {
    await expect(
      call("signUpWithEmail", {
        email: "doosra@example.com",
        password: pw,
        name: "ahmeeking",
      }),
    ).rejects.toThrow("already taken");
    expect(userRows().length).toBe(1);
  });

  test("re-signup ka naya (pending) username bhi doosra nahi le sakta", async () => {
    ageCodes();
    const renamed = await call("signUpWithEmail", {
      email: "ahmee@example.com",
      password: pw,
      name: "newking",
    });
    expect(renamed.status).toBe("email_unavailable");
    const pending = sqlite
      .query("SELECT pending_name FROM email_verifications")
      .all() as Array<{ pending_name: string }>;
    expect(pending).toEqual([{ pending_name: "newking" }]);
    // Doosra banda pending naam le nahi sakta.
    await expect(
      call("signUpWithEmail", {
        email: "teesra@example.com",
        password: pw,
        name: "newking",
      }),
    ).rejects.toThrow("already taken");
    // Asal banda wohi email + pending naam dobara bhi de sakta hai.
    ageCodes();
    const again = await call("signUpWithEmail", {
      email: "ahmee@example.com",
      password: pw,
      name: "newking",
    });
    expect(again.status).toBe("email_unavailable");
    expect(userRows().length).toBe(1);
  });

  test("7 din muddat khatam: pending naam azad ho jata hai", async () => {
    sqlite.exec(
      "UPDATE email_verifications SET created_at = created_at - 8 * 24 * 60 * 60 * 1000",
    );
    const freed = await call("signUpWithEmail", {
      email: "teesra@example.com",
      password: pw,
      name: "newking",
    });
    expect(freed.status).toBe("email_unavailable");
    expect(userRows().length).toBe(2);
  });
});
