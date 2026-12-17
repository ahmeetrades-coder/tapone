-- Retest #32: store Google's stable subject id so an email change
-- on the Google account still signs into the same TapOne account.
ALTER TABLE users ADD COLUMN google_sub TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_idx ON users (google_sub) WHERE google_sub IS NOT NULL;
