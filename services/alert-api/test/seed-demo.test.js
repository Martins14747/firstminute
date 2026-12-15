import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext } from './helpers.js';
import { verifyPassword } from '../src/agency-auth.js';
import { seedDemoData } from '../src/seed-demo.js';

test('demo seed creates eight separate role-scoped agency accounts and refuses production mode', async () => {
  const context = await createTestContext();
  try {
    const env = {
      NODE_ENV: 'development',
      DEMO_PASSWORD: 'local-demo-password',
      DEMO_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
    };
    await seedDemoData(context.pool, env);
    const accounts = await Promise.all([
      'demo-police', 'demo-lastma', 'demo-frsc', 'demo-civil-defence', 'demo-hotline',
      'demo-ambulance', 'demo-hospital', 'demo-fire-service',
    ].map((username) => context.repository.getAgencyUser(username)));
    assert.ok(accounts.every((account) => account?.role === 'dispatcher'));
    assert.equal(new Set(accounts.map((account) => account.agency_id)).size, 8);
    assert.ok(accounts.every((account) => verifyPassword('local-demo-password', account.password_hash)));
    const security = await context.repository.findEligibleAgencies('security', 'Lagos', 'Ikeja');
    const medical = await context.repository.findEligibleAgencies('medical', 'Lagos', 'Ikeja');
    assert.deepEqual(security.map((agency) => agency.role), [
      'police', 'LASTMA', 'FRSC', 'civil_defence', 'hotline',
    ]);
    assert.deepEqual(medical.map((agency) => agency.role), [
      'ambulance', 'hospital', 'hotline', 'fire_service',
    ]);
    await assert.rejects(seedDemoData(context.pool, { ...env, NODE_ENV: 'production' }), /production/);
  } finally {
    await context.pool.end();
  }
});
