-- Google sign-ins for the Gmail, Calendar and Drive connectors (src/google.ts). A row lives at most 10 minutes:
-- from the Mac's start until it collects Google's tokens, sealed to a key only that Mac has.
CREATE TABLE google_links (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  scopes TEXT NOT NULL,
  status TEXT NOT NULL,
  sealed TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX google_links_account ON google_links(account_id);
