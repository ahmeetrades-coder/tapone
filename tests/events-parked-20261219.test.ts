// Events parked (owner order, audit 2026-12-19): Admin shows only
// Announcements — no "Announcements & Events" heading, no Event type
// buttons (create or edit), no Event badge. The bell badge likewise
// shows Announcement for a legacy event-kind row. Server create/update
// accept only kind "announcement" so no new event can be made, while
// legacy event rows stay in the data: the read enums (getAnnouncements,
// adminListAnnouncements) and the schema enum still include "event".
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ADMIN_SEARCH_ENTRIES } from "../client/src/adminSearch";

process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "test-admin-password";
const { Actions } = await import("../server/src/actions");
type ActionDef = {
  request: { safeParse: (v: unknown) => { success: boolean } };
  response: { safeParse: (v: unknown) => { success: boolean } };
};
const def = (name: string) =>
  (Actions as Record<string, ActionDef>)[name]!;

const admin = readFileSync("client/src/Admin.tsx", "utf8");
const dash = readFileSync("client/src/Dashboard.tsx", "utf8");
const actions = readFileSync("server/src/actions.ts", "utf8");
const schema = readFileSync("server/src/schema.ts", "utf8");

function slice(src: string, from: string, to: string): string {
  const start = src.indexOf(from);
  const end = src.indexOf(to, start);
  expect(start, from).toBeGreaterThanOrEqual(0);
  expect(end, to).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe("events parked 2026-12-19", () => {
  test("Admin announcements tab has no Event type anywhere", () => {
    const tab = slice(
      admin,
      "function AnnouncementsTab",
      "// ------------------------------------------------------- partner callbacks",
    );
    expect(tab).toContain(
      '<h1 className="font-display text-2xl font-bold">Announcements</h1>',
    );
    expect(tab).not.toContain("Announcements &amp; Events");
    expect(tab).not.toContain("🎉 Event");
    expect(tab).not.toContain('"event"');
    expect(tab).not.toContain("setKind");
    expect(tab).not.toContain("setEditKind");
    expect(tab).not.toContain("AnnouncementKind");
    // Create and edit both always write an announcement.
    expect(tab.match(/kind: "announcement",/g)?.length).toBe(2);
  });

  test("bell badge shows Announcement for a legacy event row", () => {
    const bell = slice(dash, "function NotificationBell", "// ----------------------------------------------------------------- help tab");
    expect(bell).not.toContain('a.kind === "event"');
    expect(bell).not.toContain('? "Event"');
    // Event-kind falls through to the Announcement label + style;
    // only contest keeps the gold badge.
    expect(bell).toContain('a.kind === "contest"');
    expect(bell).toContain(': "Announcement",');
  });

  test("server create/update cannot make an event; old data stays readable", () => {
    const write = slice(actions, "adminCreateAnnouncement: defineAction", "adminDeleteAnnouncement: defineAction");
    expect(write.match(/kind: z\.enum\(\["announcement"\]\),/g)?.length).toBe(2);
    expect(write).not.toContain('z.enum(["announcement", "event"])');
    // Read paths + schema keep the legacy "event" kind (data safe).
    const reads = slice(actions, "getAnnouncements: defineAction", "adminCreateAnnouncement: defineAction");
    expect(
      reads.match(/"announcement", "event", "withdrawal", "contest", "help", "message", "face_verification"/g)?.length,
    ).toBe(2);
    expect(schema).toContain(
      'enum: ["announcement", "event", "withdrawal", "contest", "help", "message", "face_verification"]',
    );
  });

  test("request schemas reject kind event; read schemas accept legacy event rows", () => {
    // The server validates every call with def.request.safeParse
    // (server.ts dispatch), so this is the real "no new event" gate.
    const create = { adminToken: "x", title: "T", body: "B" };
    expect(def("adminCreateAnnouncement").request.safeParse({ ...create, kind: "event" }).success).toBe(false);
    expect(def("adminCreateAnnouncement").request.safeParse({ ...create, kind: "announcement" }).success).toBe(true);
    const update = { adminToken: "x", id: 1, title: "T", body: "B" };
    expect(def("adminUpdateAnnouncement").request.safeParse({ ...update, kind: "event" }).success).toBe(false);
    expect(def("adminUpdateAnnouncement").request.safeParse({ ...update, kind: "announcement" }).success).toBe(true);
    // Legacy event-kind rows still validate on the way out (data safe).
    expect(
      def("getAnnouncements").response.safeParse({
        announcements: [
          { id: 1, kind: "event", title: "Old", body: "B", target: null, createdAt: "2026-12-01T00:00:00.000Z", read: false },
        ],
        unreadCount: 1,
      }).success,
    ).toBe(true);
    expect(
      def("adminListAnnouncements").response.safeParse({
        total: 1,
        announcements: [
          { id: 1, kind: "event", title: "Old", body: "B", expiresAt: null, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
        ],
      }).success,
    ).toBe(true);
  });

  test("admin search has no Events wording", () => {
    for (const e of ADMIN_SEARCH_ENTRIES) {
      expect(`${e.label} ${e.keywords}`.toLowerCase(), e.label).not.toMatch(/\bevents?\b/);
    }
  });
});
