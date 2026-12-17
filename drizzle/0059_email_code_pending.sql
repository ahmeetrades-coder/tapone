ALTER TABLE email_verifications ADD COLUMN pending_password_hash TEXT;
--> statement-breakpoint
ALTER TABLE email_verifications ADD COLUMN pending_name TEXT;
