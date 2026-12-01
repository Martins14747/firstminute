import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext } from './helpers.js';

test('real PostgreSQL test mode refuses databases outside the isolated local test database', async () => {
  const original = process.env.ALERT_API_TEST_DATABASE_URL;
  process.env.ALERT_API_TEST_DATABASE_URL = 'postgres://test:test@localhost:5433/firstminute';
  try {
    await assert.rejects(createTestContext(), /isolated local firstminute_test database/);
    process.env.ALERT_API_TEST_DATABASE_URL = 'postgres://test:test@db.example/firstminute_test';
    await assert.rejects(createTestContext(), /isolated local firstminute_test database/);
    process.env.ALERT_API_TEST_DATABASE_URL = 'http://localhost/firstminute_test';
    await assert.rejects(createTestContext(), /isolated local firstminute_test database/);
  } finally {
    if (original === undefined) delete process.env.ALERT_API_TEST_DATABASE_URL;
    else process.env.ALERT_API_TEST_DATABASE_URL = original;
  }
});
