import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createAlertApi } from '../src/server.js';
import { signDeviceRequest } from '../src/device-auth.js';
import { issueAgencyToken } from '../src/agency-auth.js';
import { createTestContext, seedTestAgency } from './helpers.js';

test('staging mode blocks SOS creation, dispatch actions, and media routes', async () => {
  const context = await createTestContext();
  const { server } = createAlertApi({
    pool: context.pool,
    service: context.service,
    repository: context.repository,
    env: { SOS_DISPATCH_ENABLED: 'false' },
    logger: () => {},
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    for (const [method, path] of [
      ['POST', '/v1/alerts'],
      ['POST', '/v1/agency/alerts/test-alert/accept'],
      ['POST', '/v1/agency/alerts/test-alert/close'],
      ['GET', '/v1/agency/alerts/test-alert/media-request'],
      ['POST', '/v1/agency/alerts/test-alert/media-session'],
    ]) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      assert.equal(response.status, 503, `${method} ${path}`);
      assert.deepEqual(await response.json(), { error: 'sos_dispatch_disabled' });
    }
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await context.pool.end();
  }
});

test('agency audit endpoint is restricted to supervisors and administrators', async () => {
  const context = await createTestContext();
  await seedTestAgency(context.repository);
  const secret = 'agency-test-secret';
  const { server } = createAlertApi({
    pool: context.pool,
    service: context.service,
    repository: context.repository,
    env: { AGENCY_TOKEN_SECRET: secret },
    logger: () => {},
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const url = `${base}/v1/agency/audit?alertId=alert-audit`;
    const dispatcher = issueAgencyToken({
      userId: 'dispatcher-audit',
      agencyId: 'agency-police-1',
      role: 'dispatcher',
    }, secret);
    const denied = await fetch(url, { headers: { authorization: `Bearer ${dispatcher}` } });
    assert.equal(denied.status, 403);

    const supervisor = issueAgencyToken({
      userId: 'supervisor-audit',
      agencyId: 'agency-police-1',
      role: 'supervisor',
    }, secret);
    const allowed = await fetch(url, { headers: { authorization: `Bearer ${supervisor}` } });
    assert.equal(allowed.status, 200);
    assert.deepEqual(await allowed.json(), []);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await context.pool.end();
  }
});

test('HTTP API requires signed device requests and denies unauthenticated agency access', async () => {
  const context = await createTestContext();
  await seedTestAgency(context.repository);
  const { server } = createAlertApi({
    pool: context.pool,
    service: context.service,
    repository: context.repository,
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
    const alert = await created.json();
    assert.equal(alert.type, 'security');
    const mediaRequestPath = `/v1/device/alerts/${alert.id}/media-request`;
    const emptyMediaRequest = await signed(mediaRequestPath, 'GET', null, randomUUID());
    assert.deepEqual(await emptyMediaRequest.json(), { alertActive: true, request: null });

    const agencyToken = issueAgencyToken({
      userId: 'dispatcher-1', agencyId: 'agency-police-1', role: 'dispatcher',
    }, 'local-agency-token-secret-change-before-deploy');
    const agencyHeaders = {
      authorization: `Bearer ${agencyToken}`,
      'content-type': 'application/json',
    };
    const accepted = await fetch(`${base}/v1/agency/alerts/${alert.id}/accept`, {
      method: 'POST',
      headers: agencyHeaders,
      body: '{}',
    });
    assert.deepEqual(await accepted.json(), { accepted: true });
    const requested = await fetch(`${base}/v1/agency/alerts/${alert.id}/media-token`, {
      method: 'POST',
      headers: agencyHeaders,
      body: '{}',
    });
    const mediaRequest = await requested.json();
    assert.equal(requested.status, 200);

    const received = await signed(mediaRequestPath, 'GET', null, randomUUID());
    assert.equal(received.status, 200);
    const receivedRequest = (await received.json()).request;
    assert.equal(receivedRequest.requestId, mediaRequest.requestId);
    assert.equal(receivedRequest.status, 'pending');
    assert.ok(Date.parse(receivedRequest.requestedAt));
    assert.equal(new Date(receivedRequest.expiresAt).getTime(), mediaRequest.expiresAt);

    const responsePath = `${mediaRequestPath}/${mediaRequest.requestId}/respond`;
    const consent = await signed(responsePath, 'POST', { decision: 'accepted' }, randomUUID());
    assert.equal(consent.status, 200);
    const deviceSession = await consent.json();
    assert.equal(deviceSession.accepted, true);
    assert.equal(deviceSession.serverUrl, 'wss://test.livekit.invalid');
    assert.equal(deviceSession.token, 'test-device-token');

    const mediaStatus = await fetch(`${base}/v1/agency/alerts/${alert.id}/media-request`, {
      headers: agencyHeaders,
    });
    assert.equal((await mediaStatus.json()).request.status, 'accepted');
    const agencySession = await fetch(`${base}/v1/agency/alerts/${alert.id}/media-session`, {
      method: 'POST',
      headers: agencyHeaders,
      body: JSON.stringify({ requestId: mediaRequest.requestId }),
    });
    assert.deepEqual(await agencySession.json(), {
      serverUrl: 'wss://test.livekit.invalid',
      token: 'test-agency-token',
    });
    const stopped = await fetch(`${base}/v1/agency/alerts/${alert.id}/media-request/stop`, {
      method: 'POST',
      headers: agencyHeaders,
      body: JSON.stringify({ requestId: mediaRequest.requestId }),
    });
    assert.deepEqual(await stopped.json(), { stopped: true });
    const stoppedStatus = await signed(mediaRequestPath, 'GET', null, randomUUID());
    assert.equal((await stoppedStatus.json()).request.status, 'stopped');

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

test('a signed report without a matching agency returns unretained status and needs no SOS setup', async () => {
  const context = await createTestContext();
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const deviceId = randomUUID();
  await context.repository.registerDevice({
    id: deviceId,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
  });
  const { server } = createAlertApi({
    pool: context.pool,
    service: context.service,
    repository: context.repository,
    logger: () => {},
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const path = '/v1/reports';
    const body = JSON.stringify({
      consent: true,
      description: 'A suspicious person is checking parked cars.',
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: randomUUID(),
    });
    const timestamp = Date.now();
    const nonce = randomUUID();
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-device-id': deviceId,
        'x-device-timestamp': String(timestamp),
        'x-device-nonce': nonce,
        'x-device-signature': signDeviceRequest(privateKey, {
          method: 'POST', path, body, timestamp, nonce,
        }),
      },
      body,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { routed: false });
    assert.deepEqual((await context.pool.query('SELECT id FROM security_reports')).rows, []);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await context.pool.end();
  }
});
