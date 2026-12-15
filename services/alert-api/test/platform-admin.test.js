import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateTotp, hashPassword, verifyAgencyToken, verifyPlatformToken,
} from '../src/agency-auth.js';
import { bootstrapPlatformSuperadmin } from '../src/platform-admin-bootstrap.js';
import { createAlertApi } from '../src/server.js';
import { createTestContext, seedTestAgency } from './helpers.js';

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

test('superadmin bootstrap is optional, complete, and idempotent', async () => {
  const context = await createTestContext();
  try {
    await seedTestAgency(context.repository);
    assert.equal(await bootstrapPlatformSuperadmin(context.repository, {}), false);
    await assert.rejects(
      bootstrapPlatformSuperadmin(context.repository, {
        PLATFORM_SUPERADMIN_USERNAME: 'root-admin',
      }),
      /password, and TOTP secret together/,
    );
    const config = {
      PLATFORM_SUPERADMIN_USERNAME: 'Root-Admin',
      PLATFORM_SUPERADMIN_PASSWORD: 'Strong admin password 2026!',
      PLATFORM_SUPERADMIN_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
    };
    assert.equal(await bootstrapPlatformSuperadmin(context.repository, config), true);
    assert.equal(await bootstrapPlatformSuperadmin(context.repository, {
      ...config,
      PLATFORM_SUPERADMIN_PASSWORD: 'a different password',
    }), false);
    assert.equal(await context.service.authenticatePlatform(
      'root-admin', config.PLATFORM_SUPERADMIN_PASSWORD,
      generateTotp(config.PLATFORM_SUPERADMIN_TOTP_SECRET),
    ) !== null, true);
  } finally {
    await context.pool.end();
  }
});

test('email superadmin profile requires a strong password and authenticates case-insensitively', async () => {
  const context = await createTestContext();
  const config = {
    PLATFORM_SUPERADMIN_EMAIL: 'Martins.Me1@proton.me',
    PLATFORM_SUPERADMIN_NAME: 'HIM',
    PLATFORM_SUPERADMIN_PASSWORD: 'mart1234',
    PLATFORM_SUPERADMIN_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
  };
  try {
    await assert.rejects(
      bootstrapPlatformSuperadmin(context.repository, config),
      /between 12 and 256 characters/,
    );
    const acceptedConfig = {
      ...config,
      PLATFORM_SUPERADMIN_PASSWORD: 'A unique secure password 2026!',
    };
    assert.equal(await bootstrapPlatformSuperadmin(context.repository, acceptedConfig), true);
    const user = await context.repository.getPlatformUser('martins.me1@proton.me');
    assert.equal(user.email, 'martins.me1@proton.me');
    assert.equal(user.display_name, 'HIM');
    const authenticated = await context.service.authenticatePlatform(
      'MARTINS.ME1@PROTON.ME',
      acceptedConfig.PLATFORM_SUPERADMIN_PASSWORD,
      generateTotp(acceptedConfig.PLATFORM_SUPERADMIN_TOTP_SECRET),
    );
    assert.deepEqual(authenticated.principal, {
      userId: user.id,
      role: 'superadmin',
      email: 'martins.me1@proton.me',
      displayName: 'HIM',
    });
  } finally {
    await context.pool.end();
  }
});

test('superadmin can provision and list agency users without cross-tenant credentials', async () => {
  const now = 1_700_000_000_000;
  const context = await createTestContext({ now: () => now });
  const secret = 'JBSWY3DPEHPK3PXP';
  await seedTestAgency(context.repository);
  await context.repository.createPlatformUser({
    id: 'platform-root',
    username: 'root-admin',
    passwordHash: hashPassword('Strong admin password 2026!'),
    totpSecret: secret,
  });
  const events = [];
  const api = createAlertApi({
    pool: context.pool,
    service: context.service,
    repository: context.repository,
    pubsub: context.pubsub,
    env: { DASHBOARD_SERVICE_KEY: 'test-dashboard-key' },
    logger: (entry) => events.push(entry),
    now: () => now,
  });
  const origin = await listen(api.server);
  try {
    const login = await fetch(`${origin}/internal/agency/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-service-key': 'test-dashboard-key',
      },
      body: JSON.stringify({
        username: 'root-admin',
        password: 'Strong admin password 2026!',
        totp: generateTotp(secret, now),
      }),
    });
    assert.equal(login.status, 200);
    const authenticated = await login.json();
    assert.deepEqual(authenticated.principal, {
      userId: 'platform-root',
      role: 'superadmin',
    });
    assert.deepEqual(
      verifyPlatformToken(authenticated.token, 'local-agency-token-secret-change-before-deploy', now),
      authenticated.principal,
    );
    assert.equal(
      verifyAgencyToken(authenticated.token, 'local-agency-token-secret-change-before-deploy', now),
      null,
    );

    const platformHeaders = { authorization: `Bearer ${authenticated.token}` };
    const agencies = await fetch(`${origin}/v1/platform/agencies`, { headers: platformHeaders });
    assert.equal(agencies.status, 200);
    assert.deepEqual((await agencies.json()).map(({ id }) => id), ['agency-police-1']);

    const create = await fetch(`${origin}/v1/platform/agency-users`, {
      method: 'POST',
      headers: { ...platformHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        agencyId: 'agency-police-1',
        username: 'New.Dispatcher',
        password: 'Dispatcher password 2026!',
        role: 'dispatcher',
      }),
    });
    assert.equal(create.status, 201);
    const created = await create.json();
    assert.equal(created.username, 'new.dispatcher');
    assert.equal(created.agencyName, 'Demo Police');
    assert.match(created.totpSecret, /^[A-Z2-7]{32}$/);
    assert.match(created.otpauthUri, /^otpauth:\/\/totp\/FirstMinute%3Anew\.dispatcher\?/);

    const users = await fetch(`${origin}/v1/platform/agency-users`, { headers: platformHeaders });
    assert.equal(users.status, 200);
    const listedUsers = await users.json();
    assert.equal(listedUsers.length, 1);
    assert.deepEqual(
      Object.keys(listedUsers[0]).sort(),
      ['agencyEnabled', 'agencyId', 'agencyName', 'createdAt', 'enabled', 'id', 'role', 'username'].sort(),
    );
    assert.doesNotMatch(JSON.stringify(listedUsers), /password|totp|secret/i);

    const agencyLogin = await fetch(`${origin}/internal/agency/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-service-key': 'test-dashboard-key',
      },
      body: JSON.stringify({
        username: created.username,
        password: 'Dispatcher password 2026!',
        totp: generateTotp(created.totpSecret, now),
      }),
    });
    assert.equal(agencyLogin.status, 200);
    assert.equal((await agencyLogin.json()).principal.role, 'dispatcher');

    const agencySession = await context.service.authenticateAgency(
      created.username,
      'Dispatcher password 2026!',
      generateTotp(created.totpSecret, now + 30_000),
    );
    assert.ok(agencySession);
    const forbidden = await fetch(`${origin}/v1/platform/agency-users`, {
      headers: { authorization: `Bearer ${agencySession.token}` },
    });
    assert.equal(forbidden.status, 403);

    const duplicate = await fetch(`${origin}/v1/platform/agency-users`, {
      method: 'POST',
      headers: { ...platformHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        agencyId: 'agency-police-1',
        username: 'new.dispatcher',
        password: 'Another password 2026!',
        role: 'dispatcher',
      }),
    });
    assert.equal(duplicate.status, 409);

    const invalidRole = await fetch(`${origin}/v1/platform/agency-users`, {
      method: 'POST',
      headers: { ...platformHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        agencyId: 'agency-police-1',
        username: 'another.user',
        password: 'Another password 2026!',
        role: 'superadmin',
      }),
    });
    assert.equal(invalidRole.status, 400);

    assert.equal(events.some((entry) => entry.event === 'platform_agency_user_created'), true);
    assert.equal(events.some((entry) => JSON.stringify(entry).includes(created.totpSecret)), false);
  } finally {
    await close(api.server);
    await context.pool.end();
  }
});
