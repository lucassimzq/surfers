-- A browser step (signing in, linking a way in, a Google connector, the GitHub App) ends with a one-time code sent to
-- the app on the same device (src/same-device.ts). return_to is that app's address; return_hash is the code's hash.
-- sign_ins already has return_to: "page" and "app" there are apps from before the code.
ALTER TABLE sign_ins ADD COLUMN return_hash TEXT;
ALTER TABLE google_links ADD COLUMN return_to TEXT;
ALTER TABLE google_links ADD COLUMN return_hash TEXT;
ALTER TABLE github_install_flows ADD COLUMN return_to TEXT;
ALTER TABLE github_install_flows ADD COLUMN return_hash TEXT;

-- Linking a GitHub App install asks GitHub what the person can see of it (src/github-app.ts). installation_id and
-- verifier hold the trip to GitHub; found is GitHub's answer (JSON) and error why there is none.
ALTER TABLE github_install_flows ADD COLUMN installation_id TEXT;
ALTER TABLE github_install_flows ADD COLUMN verifier TEXT;
ALTER TABLE github_install_flows ADD COLUMN found TEXT;
ALTER TABLE github_install_flows ADD COLUMN error TEXT;
-- The GitHub user id that confirmed the link; repos is what that person can see. Null: linked before the check.
ALTER TABLE github_installations ADD COLUMN github_user TEXT;

-- Where an email code was asked for from (a salted hash), so tries from anywhere else can't use it up (src/email.ts).
ALTER TABLE email_codes ADD COLUMN asked_from TEXT;
