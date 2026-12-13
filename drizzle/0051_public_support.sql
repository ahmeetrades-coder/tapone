-- Public Support form (owner order 2026-12-13): footer Support opens
-- a form for everyone — no sign-up/log-in, no Offer Token, no image.
-- Fields: country, email, message. Messages land in Admin → Inbox
-- (Public Support) and are emailed to info@tapone.store.
CREATE TABLE support_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  country_code TEXT NOT NULL DEFAULT '',
  country_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  body TEXT NOT NULL,
  read_by_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
