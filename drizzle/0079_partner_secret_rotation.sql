ALTER TABLE partner_callbacks ADD COLUMN prev_secret TEXT NOT NULL DEFAULT '';
ALTER TABLE partner_callbacks ADD COLUMN prev_secret_until INTEGER NOT NULL DEFAULT 0;
