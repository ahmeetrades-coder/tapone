CREATE TABLE proof_notification_sends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX proof_notification_sends_user_version_idx ON proof_notification_sends (user_id, version);
--> statement-breakpoint
CREATE INDEX proof_notification_sends_user_idx ON proof_notification_sends (user_id);
