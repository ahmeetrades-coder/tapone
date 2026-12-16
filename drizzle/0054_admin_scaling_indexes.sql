-- Admin scaling (#37, owner order 2026-12-16): indexes for the
-- Overview aggregates and the big Admin/user lists, so thousands
-- (later lakhs) of users never mean whole-table scans in memory.
CREATE INDEX IF NOT EXISTS users_verified_blocked_idx ON users (email_verified, blocked);
CREATE INDEX IF NOT EXISTS users_referred_by_idx ON users (referred_by_id);
CREATE INDEX IF NOT EXISTS users_total_earned_idx ON users (total_earned_cents);
CREATE INDEX IF NOT EXISTS users_created_idx ON users (created_at);
CREATE INDEX IF NOT EXISTS transactions_user_created_idx ON transactions (user_id, created_at);
CREATE INDEX IF NOT EXISTS transactions_kind_created_idx ON transactions (kind, created_at);
CREATE INDEX IF NOT EXISTS withdrawals_status_created_idx ON withdrawals (status, created_at);
CREATE INDEX IF NOT EXISTS withdrawals_user_created_idx ON withdrawals (user_id, created_at);
CREATE INDEX IF NOT EXISTS messages_user_id_idx ON messages (user_id, id);
CREATE INDEX IF NOT EXISTS messages_sender_read_idx ON messages (sender, read_by_admin);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS postbacks_user_status_idx ON postbacks (user_id, status);
CREATE INDEX IF NOT EXISTS click_ad_clicks_status_user_idx ON click_ad_clicks (status, user_id);
CREATE INDEX IF NOT EXISTS admin_notifications_read_idx ON admin_notifications (read, id);
CREATE INDEX IF NOT EXISTS chat_messages_role_id_idx ON chat_messages (role, id);
CREATE INDEX IF NOT EXISTS face_verifications_status_id_idx ON face_verifications (status, id);
CREATE INDEX IF NOT EXISTS support_messages_read_idx ON support_messages (read_by_admin, id);
CREATE INDEX IF NOT EXISTS redeem_redemptions_user_idx ON redeem_redemptions (user_id);
CREATE INDEX IF NOT EXISTS affiliate_commissions_referrer_idx ON affiliate_withdrawal_commissions (referrer_id);
CREATE INDEX IF NOT EXISTS affiliate_commissions_invitee_idx ON affiliate_withdrawal_commissions (invitee_id);
