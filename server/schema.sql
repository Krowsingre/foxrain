-- Foxrain server database (Cloudflare D1). Holds only encrypted bank tokens.
CREATE TABLE IF NOT EXISTS items (
  item_id          TEXT PRIMARY KEY,
  institution_name TEXT,
  enc_access_token TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
