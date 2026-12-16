ALTER TABLE security_reports
  ADD COLUMN IF NOT EXISTS accuracy_meters double precision;
