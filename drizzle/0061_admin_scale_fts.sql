-- Admin scale search (#22, owner order 2026-12-17): substring
-- LIKE '%q%' cannot use a B-tree index, so Admin user/withdrawal
-- search scanned whole tables. FTS5 trigram indexes narrow a
-- 3+ character query to candidates first; the exact LIKE in the
-- action still decides, so search meaning is unchanged.
-- External-content tables + sync triggers keep the index current
-- on every insert/update/delete, including restored databases
-- (an old backup without this migration runs it on boot and the
-- rebuild backfills every existing row).
CREATE VIRTUAL TABLE IF NOT EXISTS users_fts USING fts5(
  name, email, user_code, offer_token, country_name, country_code,
  content='users', content_rowid='id', tokenize='trigram'
);
--> statement-breakpoint
CREATE VIRTUAL TABLE IF NOT EXISTS withdrawals_fts USING fts5(
  method, details_json, status,
  content='withdrawals', content_rowid='id', tokenize='trigram'
);
--> statement-breakpoint
INSERT INTO users_fts(users_fts) VALUES('rebuild');
--> statement-breakpoint
INSERT INTO withdrawals_fts(withdrawals_fts) VALUES('rebuild');
--> statement-breakpoint
DROP TRIGGER IF EXISTS users_fts_ai;
--> statement-breakpoint
CREATE TRIGGER users_fts_ai AFTER INSERT ON users BEGIN
  INSERT INTO users_fts(rowid, name, email, user_code, offer_token, country_name, country_code)
  VALUES (new.id, new.name, new.email, new.user_code, coalesce(new.offer_token, ''), coalesce(new.country_name, ''), coalesce(new.country_code, ''));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS users_fts_ad;
--> statement-breakpoint
CREATE TRIGGER users_fts_ad AFTER DELETE ON users BEGIN
  INSERT INTO users_fts(users_fts, rowid, name, email, user_code, offer_token, country_name, country_code)
  VALUES ('delete', old.id, old.name, old.email, old.user_code, coalesce(old.offer_token, ''), coalesce(old.country_name, ''), coalesce(old.country_code, ''));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS users_fts_au;
--> statement-breakpoint
CREATE TRIGGER users_fts_au AFTER UPDATE OF name, email, user_code, offer_token, country_name, country_code ON users BEGIN
  INSERT INTO users_fts(users_fts, rowid, name, email, user_code, offer_token, country_name, country_code)
  VALUES ('delete', old.id, old.name, old.email, old.user_code, coalesce(old.offer_token, ''), coalesce(old.country_name, ''), coalesce(old.country_code, ''));
  INSERT INTO users_fts(rowid, name, email, user_code, offer_token, country_name, country_code)
  VALUES (new.id, new.name, new.email, new.user_code, coalesce(new.offer_token, ''), coalesce(new.country_name, ''), coalesce(new.country_code, ''));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS withdrawals_fts_ai;
--> statement-breakpoint
CREATE TRIGGER withdrawals_fts_ai AFTER INSERT ON withdrawals BEGIN
  INSERT INTO withdrawals_fts(rowid, method, details_json, status)
  VALUES (new.id, new.method, new.details_json, new.status);
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS withdrawals_fts_ad;
--> statement-breakpoint
CREATE TRIGGER withdrawals_fts_ad AFTER DELETE ON withdrawals BEGIN
  INSERT INTO withdrawals_fts(withdrawals_fts, rowid, method, details_json, status)
  VALUES ('delete', old.id, old.method, old.details_json, old.status);
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS withdrawals_fts_au;
--> statement-breakpoint
CREATE TRIGGER withdrawals_fts_au AFTER UPDATE OF method, details_json, status ON withdrawals BEGIN
  INSERT INTO withdrawals_fts(withdrawals_fts, rowid, method, details_json, status)
  VALUES ('delete', old.id, old.method, old.details_json, old.status);
  INSERT INTO withdrawals_fts(rowid, method, details_json, status)
  VALUES (new.id, new.method, new.details_json, new.status);
END;
--> statement-breakpoint
-- Indexes behind the newly paged Admin lists (#21) and the
-- country aggregate, so paging/search never sorts whole tables.
CREATE INDEX IF NOT EXISTS content_items_kind_sort_idx ON content_items (kind, sort_order, id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS support_messages_id_idx ON support_messages (id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS partner_callbacks_name_idx ON partner_callbacks (name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS banned_countries_name_idx ON banned_countries (country_name);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS withdraw_methods_active_country_idx ON withdraw_methods (active, country_code, id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS promoter_panels_user_idx ON promoter_panels (user_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS users_verified_country_idx ON users (email_verified, country_code);
