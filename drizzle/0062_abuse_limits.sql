-- Persistent abuse limits (fresh audit #32, owner order 2026-12-17):
-- login lockouts, rate-limit buckets, support/email-check caps and
-- route-word misses used to live only in process memory, so every
-- restart/redeploy reset them and a brute-force run could simply
-- wait for (or ride) a redeploy. One row per limit key holds the
-- same small JSON payload the in-memory map holds (failure record
-- or hit timestamps); the server preloads live rows at boot and
-- writes every change through synchronously. Rows are pruned once
-- they are older than the longest window (24h) and the table is
-- capped, so rotating IPs cannot grow it without bound. This table
-- is deliberately NOT in backup.ts REQUIRED_TABLES: an older backup
-- without it must still restore, and boot recreates it empty
-- (limits reset only in that restore case, never on a redeploy).
CREATE TABLE IF NOT EXISTS abuse_limits (
  key TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS abuse_limits_updated_idx ON abuse_limits (updated_at);
