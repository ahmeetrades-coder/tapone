-- Per-user app language (owner order 2026-11-30 — reverses the
-- 2026-11-28 cancellation of the language option). Default 'en':
-- every account opens in English until the user picks their
-- country's main language from Profile. Only values with a client
-- dictionary (en, ur-Latn, hi, ne, bn — see
-- server/src/languages.ts) are ever honoured. See the setLanguage
-- action in server/src/actions.ts.
ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'en';
