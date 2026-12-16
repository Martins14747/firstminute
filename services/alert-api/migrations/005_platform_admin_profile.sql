ALTER TABLE platform_users
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS display_name text;

CREATE UNIQUE INDEX IF NOT EXISTS platform_users_email_unique
  ON platform_users (lower(email))
  WHERE email IS NOT NULL;
