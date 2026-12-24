-- 0021_auth_password: nullable password credentials for email+password auth.
-- Existing email-code users are not backfilled and keep password_hash NULL.
ALTER TABLE users
  ADD COLUMN password_hash text,
  ADD COLUMN password_updated_at timestamptz;