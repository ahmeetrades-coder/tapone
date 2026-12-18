CREATE TABLE IF NOT EXISTS admin_helpers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  permissions_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS admin_helpers_username_lower_idx ON admin_helpers (lower(username));
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN helper_id INTEGER;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sessions_helper_idx ON sessions (helper_id);
