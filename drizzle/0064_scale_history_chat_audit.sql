-- Retest #62/#63 (owner order 2026-12-17): history/contest scans
-- and chat/audit growth.
-- History keyset paging (user, newest first, covering kind/amount)
-- and contest period aggregates (kind + day window, covering
-- user/amount) never walk the whole ledger.
CREATE INDEX IF NOT EXISTS transactions_history_idx ON transactions (user_id, created_at DESC, id DESC, kind, amount_cents);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS transactions_kind_created_user_amount_idx ON transactions (kind, created_at, user_id, amount_cents);
--> statement-breakpoint
-- Active chat blocks are filtered in SQL on every chat load.
CREATE INDEX IF NOT EXISTS chat_blocks_expires_idx ON chat_blocks (expires_at);
--> statement-breakpoint
-- Admin login-failure coalescing window lookup.
CREATE INDEX IF NOT EXISTS admin_audit_log_action_created_idx ON admin_audit_log (action, created_at DESC, id DESC);
--> statement-breakpoint
-- Audit search: substring LIKE '%q%' scanned the whole (ever
-- growing) log. FTS5 trigram narrows 3+ character queries first;
-- the exact LIKE in listAdminAudit still decides.
CREATE VIRTUAL TABLE IF NOT EXISTS admin_audit_log_fts USING fts5(
  action, summary, detail_json, admin_username, ip,
  content='admin_audit_log', content_rowid='id', tokenize='trigram'
);
--> statement-breakpoint
INSERT INTO admin_audit_log_fts(admin_audit_log_fts) VALUES('rebuild');
--> statement-breakpoint
DROP TRIGGER IF EXISTS admin_audit_log_fts_ai;
--> statement-breakpoint
CREATE TRIGGER admin_audit_log_fts_ai AFTER INSERT ON admin_audit_log BEGIN
  INSERT INTO admin_audit_log_fts(rowid, action, summary, detail_json, admin_username, ip)
  VALUES (new.id, new.action, new.summary, new.detail_json, new.admin_username, coalesce(new.ip, ''));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS admin_audit_log_fts_ad;
--> statement-breakpoint
CREATE TRIGGER admin_audit_log_fts_ad AFTER DELETE ON admin_audit_log BEGIN
  INSERT INTO admin_audit_log_fts(admin_audit_log_fts, rowid, action, summary, detail_json, admin_username, ip)
  VALUES ('delete', old.id, old.action, old.summary, old.detail_json, old.admin_username, coalesce(old.ip, ''));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS admin_audit_log_fts_au;
--> statement-breakpoint
CREATE TRIGGER admin_audit_log_fts_au AFTER UPDATE OF action, summary, detail_json, admin_username, ip ON admin_audit_log BEGIN
  INSERT INTO admin_audit_log_fts(admin_audit_log_fts, rowid, action, summary, detail_json, admin_username, ip)
  VALUES ('delete', old.id, old.action, old.summary, old.detail_json, old.admin_username, coalesce(old.ip, ''));
  INSERT INTO admin_audit_log_fts(rowid, action, summary, detail_json, admin_username, ip)
  VALUES (new.id, new.action, new.summary, new.detail_json, new.admin_username, coalesce(new.ip, ''));
END;
