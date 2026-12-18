-- #69 partner receivable ledger
CREATE TABLE IF NOT EXISTS partner_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS partner_receipts_partner_idx ON partner_receipts(partner, created_at);
CREATE INDEX IF NOT EXISTS postbacks_network_status_idx ON postbacks(network, status);
