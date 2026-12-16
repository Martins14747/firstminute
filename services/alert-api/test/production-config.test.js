import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAlertApi } from '../src/server.js';

const valid = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://firstminute_test:test-only@localhost:5433/firstminute_test',
  DASHBOARD_SERVICE_KEY: 'dashboard-service-key-01234567890123456789',
  AGENCY_TOKEN_SECRET: 'agency-token-secret-0123456789012345678901',
  USER_WEB_PUBLIC_URL: 'https://sos.example.test',
  ALLOWED_ORIGINS: 'https://sos.example.test',
};

test('production alert-api rejects empty, short, and development-default secrets', () => {
  for (const [name, value] of [
    ['DASHBOARD_SERVICE_KEY', undefined],
    ['DASHBOARD_SERVICE_KEY', ''],
    ['DASHBOARD_SERVICE_KEY', 'too-short'],
    ['DASHBOARD_SERVICE_KEY', 'local-dashboard-key-change-me'],
    ['AGENCY_TOKEN_SECRET', 'short'],
    ['AGENCY_TOKEN_SECRET', 'local-agency-token-secret-change-before-deploy'],
  ]) {
    assert.throws(() => createAlertApi({ pool: {}, env: { ...valid, [name]: value } }), new RegExp(name));
  }
  assert.throws(() => createAlertApi({
    pool: {},
    env: { ...valid, DASHBOARD_SERVICE_KEY: valid.AGENCY_TOKEN_SECRET },
  }), /must be distinct/);
  assert.throws(() => createAlertApi({
    pool: {},
    env: { ...valid, ALLOWED_ORIGINS: 'http://sos.example.test' },
  }), /ALLOWED_ORIGINS/);
});

test('production alert-api accepts strong non-default service secrets', () => {
  const api = createAlertApi({ pool: {}, env: valid, logger: () => {} });
  assert.ok(api.server);
});
