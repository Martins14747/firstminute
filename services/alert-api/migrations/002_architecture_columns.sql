ALTER TABLE agency_users
  ADD COLUMN IF NOT EXISTS totp_last_counter bigint NOT NULL DEFAULT -1;

ALTER TABLE device_setups
  ADD COLUMN IF NOT EXISTS jurisdiction_state text NOT NULL DEFAULT 'Lagos',
  ADD COLUMN IF NOT EXISTS jurisdiction_lga text NOT NULL DEFAULT 'Unknown';

ALTER TABLE delivery_outbox
  ADD COLUMN IF NOT EXISTS event_type text;
