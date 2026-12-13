-- Usernames are ALWAYS lowercase (owner order 2026-12-13): existing
-- accounts stored with capital letters become small everywhere.
UPDATE users SET name = lower(name) WHERE name <> lower(name);
