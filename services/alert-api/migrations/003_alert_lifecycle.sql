ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS supervisor_flagged_at timestamptz;

CREATE TABLE IF NOT EXISTS alert_routes (
  alert_id text NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  agency_id text NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  route_index integer NOT NULL,
  agency_role text NOT NULL,
  priority integer NOT NULL,
  PRIMARY KEY (alert_id, agency_id),
  UNIQUE (alert_id, route_index)
);
CREATE INDEX IF NOT EXISTS alert_routes_agency_idx ON alert_routes (agency_id, alert_id);

CREATE TABLE IF NOT EXISTS alert_media_tokens (
  id text PRIMARY KEY,
  alert_id text NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  agency_id text NOT NULL REFERENCES agencies(id),
  dispatcher_id text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS alert_media_tokens_alert_idx ON alert_media_tokens (alert_id);
