-- Admin audit log (fix #40, owner order 2026-12-16): one row per
-- change made from the Admin panel — what changed, the Admin
-- username, the IP and the time. Shown in Admin → Audit Log with
-- search + pagination. Secrets are never stored (redacted before
-- insert in server/src/auditLog.ts).
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  admin_username TEXT NOT NULL DEFAULT '',
  ip TEXT,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS admin_audit_log_created_idx ON admin_audit_log (created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS admin_audit_log_action_idx ON admin_audit_log (action, id DESC);
