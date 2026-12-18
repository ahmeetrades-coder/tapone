ALTER TABLE users ADD COLUMN subcent_paid_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE postbacks ADD COLUMN subcent_microcents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE redeem_codes ADD COLUMN expires_at INTEGER;
CREATE TABLE IF NOT EXISTS chat_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL,
  reporter_id INTEGER NOT NULL,
  reported_user_id INTEGER NOT NULL,
  body_snapshot TEXT NOT NULL DEFAULT '',
  sender_name_snapshot TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_reports_message_reporter_idx ON chat_reports (message_id, reporter_id);
CREATE INDEX IF NOT EXISTS chat_reports_created_idx ON chat_reports (created_at);
