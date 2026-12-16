import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext } from './helpers.js';
import {
  assertSafeTestDatabaseUrl, getAlertApiDirectDatabaseUrl,
  getPostgresSslOptions, normalizeDirectPostgresUrl, normalizePostgresPoolUrl, normalizePostgresUrl,
} from '../src/postgres-config.js';

test('real PostgreSQL test mode refuses malformed, non-test, and remote URLs without opt-in', async () => {
  assert.throws(() => assertSafeTestDatabaseUrl('http://localhost/firstminute_test'), /postgres or postgresql/);
  assert.throws(
    () => assertSafeTestDatabaseUrl('postgres://test:test@localhost:5433/firstminute'),
    /identify a test database or branch/,
  );
  assert.throws(
    () => assertSafeTestDatabaseUrl('postgres://test:test@db.example/firstminute_test'),
    /ALERT_API_TEST_ALLOW_REMOTE=true/,
  );
  assert.throws(
    () => assertSafeTestDatabaseUrl('postgres://test:test@localhost:5433/firstminute_test?sslmode=disable'),
    /sslmode=require/,
  );
  assert.throws(
    () => assertSafeTestDatabaseUrl('postgres://test:test@ep-example-pooler.region.aws.neon.tech/firstminute_test'),
    /direct, non-pooled endpoint/,
  );
});

test('remote PostgreSQL tests require explicit opt-in and a test marker', () => {
  const allowRemote = { ALERT_API_TEST_ALLOW_REMOTE: 'true' };
  assert.equal(
    new URL(assertSafeTestDatabaseUrl(
      'postgres://test:test@db.example/firstminute_test',
      allowRemote,
    )).searchParams.get('sslmode'),
    'require',
  );
  assert.equal(
    new URL(assertSafeTestDatabaseUrl(
      'postgres://test:test@ep-example.region.aws.neon.tech/neondb?branch=test',
      allowRemote,
    )).searchParams.get('sslmode'),
    'require',
  );
  assert.throws(
    () => assertSafeTestDatabaseUrl(
      'postgres://test:test@ep-prod.region.aws.neon.tech/firstminute_test',
      allowRemote,
    ),
    /production-looking/,
  );
  assert.throws(
    () => assertSafeTestDatabaseUrl(
      'postgres://test:test@db.example/neondb',
      allowRemote,
    ),
    /identify a test database or branch/,
  );
});

test('application URLs enable TLS while migration URLs reject pooled endpoints', () => {
  const pooledUrl = 'postgres://app:secret@ep-example-pooler.region.aws.neon.tech/neondb';
  assert.equal(new URL(normalizePostgresUrl(pooledUrl)).searchParams.get('sslmode'), 'require');
  assert.throws(() => normalizeDirectPostgresUrl(pooledUrl), /direct, non-pooled endpoint/);
});

test('migration URL selection prefers the direct Neon endpoint over the application pooler', () => {
  const directUrl = 'postgres://app:secret@ep-example.region.aws.neon.tech/neondb';
  const pooledUrl = 'postgres://app:secret@ep-example-pooler.region.aws.neon.tech/neondb';
  assert.equal(
    new URL(getAlertApiDirectDatabaseUrl({
      DATABASE_URL: pooledUrl,
      DATABASE_URL_UNPOOLED: directUrl,
    })).hostname,
    'ep-example.region.aws.neon.tech',
  );
});

test('Render staging can opt into encrypted TLS without validating its self-signed database certificate', () => {
  assert.deepEqual(getPostgresSslOptions({}), undefined);
  assert.deepEqual(getPostgresSslOptions({ ALERT_API_DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' }), {
    rejectUnauthorized: false,
  });
  const stagingUrl = normalizePostgresPoolUrl(
    'postgres://app:secret@db.example/neondb',
    { ALERT_API_DATABASE_SSL_REJECT_UNAUTHORIZED: 'false' },
  );
  assert.equal(new URL(stagingUrl).searchParams.has('sslmode'), false);
  assert.equal(new URL(normalizePostgresPoolUrl('postgres://app:secret@db.example/neondb', {})).searchParams.get('sslmode'), 'require');
});
