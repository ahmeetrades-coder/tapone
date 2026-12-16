-- Announcement expiry (owner order 2026-12-16): an owner broadcast
-- may carry an optional expiry in days, chosen in Admin. NULL =
-- shows forever, exactly as before; set = it leaves every user's
-- notification bell after that time.
ALTER TABLE announcements ADD COLUMN expires_at INTEGER;
