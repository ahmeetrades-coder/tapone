-- Proof screenshot duplicate warning (#30, owner order 2026-12-18):
-- exact SHA-256 + perceptual dHash per submission, Admin warning
-- only — owner decides, never auto-reject.
ALTER TABLE proof_submissions ADD COLUMN image_hash TEXT;
--> statement-breakpoint
ALTER TABLE proof_submissions ADD COLUMN perceptual_hash TEXT;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS proof_submissions_image_hash_idx ON proof_submissions (image_hash);
