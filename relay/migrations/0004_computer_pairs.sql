-- One-time pairing codes for connecting a remote computer (BYO VPS or Surfers Cloud) to an account.
CREATE TABLE computer_pairs (
  code_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX computer_pairs_account ON computer_pairs(account_id);
