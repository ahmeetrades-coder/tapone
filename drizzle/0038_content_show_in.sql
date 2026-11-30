-- Per-wall "Show in" choice (owner order 2026-11-30): each partner
-- wall's card shows in the Offerwalls tab, the Survey Partners tab,
-- or both — the owner picks per wall in Admin → Content. Numbered
-- 0038 because 0037_user_language.sql already exists in the pending
-- merged set; migrations apply in filename order, so this runs after
-- 0037 when the sets merge.
ALTER TABLE content_items ADD COLUMN show_in TEXT NOT NULL DEFAULT 'offerwalls';
-- Backfill from kind so every existing row keeps today's placement:
-- offerwall rows stay in Offerwalls, survey rows stay in Survey
-- Partners, game rows stay in Games. (The Offerwall.GG survey feed
-- row backfills to 'partners', but it never renders as a card anyway:
-- listContent drops survey/game rows with an Items feed URL.)
UPDATE content_items SET show_in = CASE kind WHEN 'offerwall' THEN 'offerwalls' WHEN 'survey' THEN 'partners' WHEN 'game' THEN 'games' ELSE 'offerwalls' END;
