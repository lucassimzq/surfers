-- Surfers accounts: several ways to sign in to one account, email codes, device approval and usage counts.

-- One row per way to sign in (Apple, Google, an email code). Ways that share a verified email share an account.
CREATE TABLE identities (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  email TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX identities_account ON identities(account_id);
CREATE INDEX identities_email ON identities(email);
-- Everyone who signed in before keeps their account.
INSERT INTO identities (provider, subject, account_id, email, created_at)
  SELECT provider, provider_user_id, id, lower(email), created_at FROM accounts;

-- Sign-in codes sent by email. One live code per address; only a hash is kept.
CREATE TABLE email_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Fixed-window counters for rate limits ("send:email:<address>", "send:ip:<ip>", ...).
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

-- Days an account used Surfers (UTC, YYYY-MM-DD). Counts only.
CREATE TABLE active_days (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  PRIMARY KEY (account_id, day)
);
CREATE INDEX active_days_day ON active_days(day);

-- What a device tells about itself, and the approval step.
ALTER TABLE devices ADD COLUMN model TEXT;
ALTER TABLE devices ADD COLUMN app_version TEXT;
ALTER TABLE devices ADD COLUMN os_version TEXT;
-- The AIs connected on this device, comma-separated names ("claude,codex").
ALTER TABLE devices ADD COLUMN ais TEXT;
-- Rough place it signed in from ("Singapore", "Austin, US"), shown when asking to allow it.
ALTER TABLE devices ADD COLUMN place TEXT;
ALTER TABLE devices ADD COLUMN denied_at INTEGER;
