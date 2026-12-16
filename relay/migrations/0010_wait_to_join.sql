-- Getting in without your other device: a waiting device starts a 24-hour wait, every device already in is told, and
-- if none of them says no it is in. wait_until is when that is; let_in_at is set on a device that got in this way, so
-- the others can show it and offer to remove it.
ALTER TABLE devices ADD COLUMN wait_until INTEGER;
ALTER TABLE devices ADD COLUMN let_in_at INTEGER;
