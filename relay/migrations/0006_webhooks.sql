-- Personal webhook triggers for event-driven Routines (Loops).
-- The token itself is the capability secret; only its SHA-256 hash is stored here.
CREATE TABLE webhooks (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  routine_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX webhooks_account ON webhooks(account_id);
CREATE UNIQUE INDEX webhooks_account_routine ON webhooks(account_id, routine_id);
