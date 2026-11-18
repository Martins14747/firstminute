import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext } from './helpers.js';
import { verifyPassword } from '../src/agency-auth.js';
import { seedDemoData } from '../src/seed-demo.js';

test('demo seed creates tenant roles and refuses production mode', async () => {
  const context = await createTestContext();
  try {
    const env = {
      NODE_ENV: 'development',
      DEMO_PASSWORD: 'local-demo-password',
      DEMO_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
    };
    await seedDemoData(context.pool, env);
    assert.equal((await context.repository.getAgencyUser('demo-police')).role, 'dispatcher');
    assert.equal(
      verifyPassword('local-demo-password', (await context.repository.getAgencyUser('demo-hospital')).password_hash),
      true,
    );
    assert.equal((await context.repository.findEligibleAgencies('security', 'Lagos', 'Ikeja')).length, 1);
    assert.equal((await context.repository.findEligibleAgencies('medical', 'Lagos', 'Ikeja')).length, 2);
    await assert.rejects(seedDemoData(context.pool, { ...env, NODE_ENV: 'production' }), /production/);
  } finally {
    await context.pool.end();
  }
});
