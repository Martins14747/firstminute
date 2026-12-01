import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, seedTestAgency } from './helpers.js';
import { generateTotp, hashPassword, verifyAgencyToken } from '../src/agency-auth.js';

test('agency authentication requires password and single-use TOTP, then issues a scoped token', async () => {
  const now = 1_700_000_000_000;
  const context = await createTestContext({ now: () => now });
  try {
    await seedTestAgency(context.repository);
    await context.repository.createAgencyUser({
      id: 'dispatcher-test',
      agencyId: 'agency-police-1',
      username: 'dispatcher-test',
      passwordHash: hashPassword('correct-password'),
      totpSecret: 'JBSWY3DPEHPK3PXP',
      role: 'dispatcher',
    });

    const code = generateTotp('JBSWY3DPEHPK3PXP', now);
    const authenticated = await context.service.authenticateAgency(
      'dispatcher-test', 'correct-password', code,
    );
    assert.deepEqual(authenticated.principal, {
      userId: 'dispatcher-test',
      agencyId: 'agency-police-1',
      role: 'dispatcher',
    });
    assert.deepEqual(
      verifyAgencyToken(
        authenticated.token,
        'local-agency-token-secret-change-before-deploy',
        now,
      ),
      authenticated.principal,
    );
    assert.equal(
      await context.service.authenticateAgency('dispatcher-test', 'wrong-password', code),
      null,
    );
    assert.equal(
      await context.service.authenticateAgency('dispatcher-test', 'correct-password', code),
      null,
      'the same TOTP counter cannot be replayed',
    );
  } finally {
    await context.pool.end();
  }
});
