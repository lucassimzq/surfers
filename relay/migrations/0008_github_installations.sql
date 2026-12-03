-- Pending 1-click GitHub App installation links (short-lived, 15 minutes).
CREATE TABLE github_install_flows (
  state TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX github_install_flows_account ON github_install_flows(account_id);

-- Linked GitHub App installations for instant E2E-sealed PR webhooks.
-- repos is "*" when installed on all repositories, or a JSON array of lowercase "owner/repo" strings.
CREATE TABLE github_installations (
  installation_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  account_login TEXT,
  repos TEXT NOT NULL DEFAULT '*',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (installation_id, account_id)
);
CREATE INDEX github_installations_account ON github_installations(account_id);
