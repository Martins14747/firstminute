CREATE TABLE IF NOT EXISTS security_reports (
  id text PRIMARY KEY,
  device_id text NOT NULL REFERENCES registered_devices(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  description text NOT NULL,
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  jurisdiction_state text NOT NULL,
  jurisdiction_lga text NOT NULL,
  consented_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  UNIQUE (device_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS security_reports_expiration_idx
  ON security_reports (expires_at);
CREATE INDEX IF NOT EXISTS security_reports_jurisdiction_idx
  ON security_reports (jurisdiction_state, jurisdiction_lga, created_at DESC);
