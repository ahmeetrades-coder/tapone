ALTER TABLE users ADD COLUMN name_change_window_start integer;
--> statement-breakpoint
ALTER TABLE sessions ADD COLUMN last_seen_at integer;
--> statement-breakpoint
ALTER TABLE promoter_panel_sessions ADD COLUMN last_seen_at integer;
--> statement-breakpoint
ALTER TABLE click_ad_clicks ADD COLUMN away_started_at integer;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sessions_last_seen_idx ON sessions (last_seen_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS promoter_panel_sessions_last_seen_idx ON promoter_panel_sessions (last_seen_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS click_ad_clicks_user_status_credited_idx ON click_ad_clicks (user_id, status, credited_at);
