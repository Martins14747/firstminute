CREATE TABLE IF NOT EXISTS agencies (
  id text PRIMARY KEY,
  name text NOT NULL,
  jurisdiction_state text NOT NULL,
  jurisdiction_lga text,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agency_routes (
  agency_id text NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  agency_role text NOT NULL,
  alert_type text NOT NULL CHECK (alert_type IN ('security', 'medical')),
  priority integer NOT NULL DEFAULT 100,
  PRIMARY KEY (agency_id, agency_role, alert_type)
);

CREATE TABLE IF NOT EXISTS agency_users (
  id text PRIMARY KEY,
  agency_id text NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  totp_secret text NOT NULL,
  totp_last_counter bigint NOT NULL DEFAULT -1,
  role text NOT NULL CHECK (role IN ('dispatcher', 'supervisor', 'admin')),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS registered_devices (
  id text PRIMARY KEY,
  public_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS device_setups (
  device_id text PRIMARY KEY REFERENCES registered_devices(id) ON DELETE CASCADE,
  consented_at timestamptz NOT NULL,
  cancel_pin_hash text NOT NULL,
  duress_pin_hash text NOT NULL,
  jurisdiction_state text NOT NULL,
  jurisdiction_lga text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS device_contacts (
  id text PRIMARY KEY,
  device_id text NOT NULL REFERENCES registered_devices(id) ON DELETE CASCADE,
  name text NOT NULL,
  phone text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (device_id, id)
);

CREATE TABLE IF NOT EXISTS alerts (
  id text PRIMARY KEY,
  device_id text NOT NULL REFERENCES registered_devices(id),
  idempotency_key text NOT NULL,
  alert_type text NOT NULL CHECK (alert_type IN ('security', 'medical')),
  status text NOT NULL CHECK (status IN ('active', 'closed')),
  lat double precision,
  lng double precision,
  jurisdiction_state text NOT NULL,
  jurisdiction_lga text NOT NULL,
  agency_id text REFERENCES agencies(id),
  route_candidates jsonb NOT NULL,
  route_index integer NOT NULL DEFAULT 0,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL,
  accept_by timestamptz NOT NULL,
  escalated boolean NOT NULL DEFAULT false,
  duress boolean NOT NULL DEFAULT false,
  UNIQUE (device_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS alerts_agency_active_idx
  ON alerts (agency_id, status, accepted_at, created_at);
CREATE INDEX IF NOT EXISTS alerts_escalation_idx
  ON alerts (accept_by) WHERE status = 'active' AND accepted_at IS NULL;

CREATE TABLE IF NOT EXISTS alert_contacts (
  alert_id text NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  contact_id text NOT NULL,
  name text NOT NULL,
  phone text NOT NULL,
  PRIMARY KEY (alert_id, contact_id)
);

CREATE TABLE IF NOT EXISTS alert_locations (
  alert_id text NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  recorded_at timestamptz NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  PRIMARY KEY (alert_id, recorded_at)
);

CREATE TABLE IF NOT EXISTS alert_audit (
  alert_id text PRIMARY KEY,
  alert_type text NOT NULL,
  created_at timestamptz NOT NULL,
  closed_at timestamptz NOT NULL,
  agency_id text,
  dispatcher_id text,
  outcome text NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatcher_actions (
  id text PRIMARY KEY,
  alert_id text NOT NULL,
  agency_id text NOT NULL,
  dispatcher_id text NOT NULL,
  dispatcher_role text NOT NULL,
  action text NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS dispatcher_actions_alert_idx
  ON dispatcher_actions (alert_id, created_at);

CREATE TABLE IF NOT EXISTS delivery_outbox (
  id text PRIMARY KEY,
  alert_id text,
  device_id text NOT NULL,
  contact_id text,
  agency_id text,
  kind text NOT NULL CHECK (kind IN ('sms-alert', 'sms-cancel', 'alert-push')),
  event_type text,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL,
  delivered_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS delivery_outbox_ready_idx
  ON delivery_outbox (next_attempt_at) WHERE delivered_at IS NULL;

CREATE TABLE IF NOT EXISTS device_nonces (
  device_id text NOT NULL REFERENCES registered_devices(id) ON DELETE CASCADE,
  nonce text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (device_id, nonce)
);
