import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createAlertApi } from '../src/server.js';
import { signDeviceRequest } from '../src/device-auth.js';
import { createTestContext, seedTestAgency } from './helpers.js';

test('HTTP API requires signed device requests and denies unauthenticated agency access', async () => {
  const context = await createTestContext();
  await seedTestAgency(context.repository);
  const { server } = createAlertApi({
    pool: context.pool,
    env: { ALLOWED_ORIGINS: 'http://localhost:3002' },
    logger: () => {},
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const denied = await fetch(`${base}/v1/agency/alerts`);
    assert.equal(denied.status, 401);
    assert.equal((await fetch(`${base}/health`)).status, 200);

    const { publicKey, privateKey } = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
    });
    const deviceId = randomUUID();
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
    const registered = await fetch(`${base}/v1/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: deviceId, publicKey: publicPem }),
    });
    assert.equal(registered.status, 201);

    async function signed(path, method, body, nonce) {
      const rawBody = body === null ? '' : JSON.stringify(body);
      const timestamp = Date.now();
      const request = { method, path, body: rawBody, timestamp, nonce };
      return fetch(`${base}${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-device-id': deviceId,
          'x-device-timestamp': String(timestamp),
          'x-device-nonce': nonce,
          'x-device-signature': signDeviceRequest(privateKey, request),
        },
        ...(body === null ? {} : { body: rawBody }),
      });
    }

    const setup = {
      consent: true,
      state: 'Lagos',
      lga: 'Ikeja',
      contacts: [],
      pin: '1234',
      duressPin: '9876',
    };
    const setupResponse = await signed('/v1/device/setup', 'POST', setup, randomUUID());
    assert.equal(setupResponse.status, 200);
    const setupNonce = randomUUID();
    const setupRead = await signed('/v1/device/setup', 'GET', null, setupNonce);
    assert.deepEqual(await setupRead.json(), {
      consented: true,
      state: 'Lagos',
      lga: 'Ikeja',
      contacts: [],
    });
    const replay = await signed('/v1/device/setup', 'GET', null, setupNonce);
    assert.equal(replay.status, 401);

    const body = {
      tapCount: 3,
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: randomUUID(),
    };
    const created = await signed('/v1/alerts', 'POST', body, randomUUID());
    assert.equal(created.status, 201);
    assert.equal((await created.json()).type, 'security');

    for (let attempt = 0; attempt < 120; attempt++) {
      const repeated = await signed('/v1/alerts', 'POST', body, randomUUID());
      assert.equal(repeated.status, 201, 'alert creation is not blocked by a request-rate quota');
    }
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await context.pool.end();
  }
});
