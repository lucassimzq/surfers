-- Linking another way in from Settings: a browser flow started by a signed-in device names the account it joins.
-- Null for a normal sign-in.
ALTER TABLE sign_ins ADD COLUMN link_account TEXT;
