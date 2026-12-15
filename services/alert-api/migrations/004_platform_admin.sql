CREATE TABLE IF NOT EXISTS auth_usernames (
  username text PRIMARY KEY
);

INSERT INTO auth_usernames (username)
SELECT username FROM agency_users
ON CONFLICT (username) DO NOTHING;

CREATE TABLE IF NOT EXISTS platform_users (
  id text PRIMARY KEY,
  username text NOT NULL UNIQUE REFERENCES auth_usernames(username),
  password_hash text NOT NULL,
  totp_secret text NOT NULL,
  totp_last_counter bigint NOT NULL DEFAULT -1,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
