-- Promoter Panels (owner order 2026-12-12): the owner can create a
-- separate statistics panel for any existing user who brings many
-- invites. The owner sets the panel login ID and password himself in
-- Admin; the promoter opens the one shared /#/panel link, enters that
-- ID + password, and sees only his own invite tree (direct invites
-- with the valid / not-valid scene, plus their invites shown but never
-- counted). One panel per user, one unique login ID across panels.
-- password_hash is a scrypt hash, never the plain password.
CREATE TABLE promoter_panels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL UNIQUE,
  login_id TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX promoter_panels_login_id_lower_idx
  ON promoter_panels (lower(login_id));
--> statement-breakpoint
-- Panel sign-in sessions (separate from user sessions on purpose: a
-- panel token must never work as a TapOne user session). Deleting a
-- panel or changing its password deletes its sessions.
CREATE TABLE promoter_panel_sessions (
  token TEXT PRIMARY KEY,
  panel_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX promoter_panel_sessions_panel_idx
  ON promoter_panel_sessions (panel_id);
