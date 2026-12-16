-- Promoter panel emergency ON/OFF (owner fix #42, 2026-12-16):
-- suspended = 1 means the owner has switched that one panel OFF —
-- panel sign-in is refused and its live sessions are deleted.
-- Existing panels start ON (0), exactly as before.
ALTER TABLE promoter_panels ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0;
