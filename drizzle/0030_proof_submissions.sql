CREATE TABLE proof_submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  username TEXT,
  image_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  amount_cents INTEGER,
  decided_at INTEGER,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX proof_submissions_user_kind_idx ON proof_submissions (user_id, kind);
--> statement-breakpoint
CREATE INDEX proof_submissions_status_idx ON proof_submissions (status);
--> statement-breakpoint
CREATE INDEX proof_submissions_created_idx ON proof_submissions (created_at);
