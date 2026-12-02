-- Face verification at withdrawal (owner order 2026-12-02, scope
-- corrected the same day; DEFAULT changed 2026-12-02 ~01:45 PST:
-- the Admin toggle is ON when it goes live, and the owner turns it
-- OFF from Admin any time he wants): when ON, EVERY unverified user
-- — old or new, first withdrawal or any later one — must complete a
-- face scan before their withdrawal can go through. The scan is owed
-- exactly once per user: once the owner approves, face_verified = 1
-- and the gate never fires again.
--
-- The two user columns are the live state the dashboard reads:
-- face_verified = 1 once the owner approves, forever; and
-- face_verification_status = 'none' | 'required' | 'pending'
-- ('required' = the user clicked Continue on a withdrawal and still
-- owes the scan; 'pending' = scan submitted, waiting for the owner's
-- decision; 'none' = nothing owed right now).
--
-- face_verifications is one row per scan. image_hash is the SHA-256
-- of the uploaded picture bytes (owner order 2026-12-02 ~01:43 PST):
-- when a new scan's hash matches a scan from ANOTHER account, the new
-- submission is flagged in Admin with that account's name and email
-- and both pictures side by side. This catches the EXACT same picture
-- file sent again — it does NOT detect the same face in a different
-- photo; that stays the owner's visual check in Admin.
-- duplicate_of_* are filled at submit time from the earliest other
-- account's matching scan (NULL when there is none).
ALTER TABLE users ADD COLUMN face_verified INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE users ADD COLUMN face_verification_status TEXT NOT NULL DEFAULT 'none';
--> statement-breakpoint
CREATE TABLE face_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  withdrawal_id INTEGER,
  image_url TEXT NOT NULL,
  image_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  duplicate_of_user_id INTEGER,
  duplicate_of_username TEXT,
  duplicate_of_email TEXT,
  duplicate_of_image_url TEXT,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX face_verifications_user_idx ON face_verifications (user_id);
--> statement-breakpoint
CREATE INDEX face_verifications_status_idx ON face_verifications (status);
--> statement-breakpoint
CREATE INDEX face_verifications_hash_idx ON face_verifications (image_hash);
