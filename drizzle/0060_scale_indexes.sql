-- Scale leftovers (#28, owner order 2026-12-17): indexes behind the
-- SQL aggregates so crores of users never mean whole-table scans.
CREATE INDEX IF NOT EXISTS transactions_user_kind_created_idx ON transactions (user_id, kind, created_at);
CREATE INDEX IF NOT EXISTS withdrawals_status_user_idx ON withdrawals (status, user_id);
CREATE INDEX IF NOT EXISTS messages_user_sender_read_idx ON messages (user_id, sender, read_by_admin);
CREATE INDEX IF NOT EXISTS checkins_user_idx ON checkins (user_id);
CREATE INDEX IF NOT EXISTS admin_adjustments_user_kind_created_idx ON admin_adjustments (user_id, kind, created_at);
