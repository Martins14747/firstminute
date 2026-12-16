ALTER TABLE alert_media_tokens
  ADD COLUMN IF NOT EXISTS device_response text NOT NULL DEFAULT 'pending'
    CHECK (device_response IN ('pending', 'accepted', 'declined', 'stopped')),
  ADD COLUMN IF NOT EXISTS device_responded_at timestamptz;
