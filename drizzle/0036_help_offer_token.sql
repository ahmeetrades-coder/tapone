-- Offer Token typed into the Help form (owner order 2026-11-30).
-- Stored per user appeal in messages.offer_token so the admin sees
-- the entered token in the Inbox thread next to the sender's details
-- (and can spot a token that does not match the sender's account).
-- NULL for appeals sent before this field existed and for admin
-- replies. See server/src/schema.ts (messages.offerToken) and
-- sendHelpMessage / adminGetThread in server/src/actions.ts.
ALTER TABLE messages ADD COLUMN offer_token TEXT;
