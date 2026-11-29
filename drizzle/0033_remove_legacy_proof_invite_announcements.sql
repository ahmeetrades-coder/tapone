-- Fix round 2 (2026-11-29): remove the v1 proof-invite announcements.
-- Owner order: the OLD long proof-invite notification must not show to
-- ANYONE; only the new title-only v2 notification is the real one.
-- The v1 rows were sent in two windows with two titles ("Two quick
-- tasks — earn rewards" before fix round 1, "Two quick tasks — earn
-- $0.20" after it), but every v1 row has the same long body, so the
-- body prefix is the stable discriminator. The title is deliberately
-- NOT part of the match.
-- Stays untouched: v2 title-only invites (empty body), proof-approval
-- notices ("Proof reward approved", different body), withdrawal
-- notices (target "withdraw"), broadcasts (target NULL), and every
-- other announcement. DELETE is idempotent: a second run deletes
-- zero rows.
DELETE FROM announcement_reads
WHERE announcement_id IN (
  SELECT id FROM announcements
  WHERE kind = 'announcement'
    AND target = 'contact'
    AND body LIKE 'Complete two quick tasks and earn %'
);
--> statement-breakpoint
DELETE FROM announcements
WHERE kind = 'announcement'
  AND target = 'contact'
  AND body LIKE 'Complete two quick tasks and earn %';
