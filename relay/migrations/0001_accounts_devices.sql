-- Accounts: one per person, found by their sign-in (Google for now).
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  email TEXT,
  name TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (provider, provider_user_id)
);

-- Devices: a Mac, an iPhone... Each holds its own public key; the private half never leaves the device.
-- approved_at is null until an approved device of the same account allows it (the first device is approved at once).
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  public_key TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  approved_at INTEGER,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE INDEX devices_account ON devices(account_id);
CREATE INDEX devices_last_seen ON devices(last_seen_at);

-- Sign-ins in progress. Short-lived; rows are removed when used or expired.
CREATE TABLE sign_ins (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL,
  challenge TEXT NOT NULL,
  return_to TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_user_id TEXT,
  email TEXT,
  name TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
