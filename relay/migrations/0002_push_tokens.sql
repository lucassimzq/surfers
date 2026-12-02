-- iPhone notifications: each phone's APNs device token, set by the phone itself (PUT /v1/push).
-- push_env is 'sandbox' (development builds) or 'production'.
ALTER TABLE devices ADD COLUMN push_token TEXT;
ALTER TABLE devices ADD COLUMN push_env TEXT;
