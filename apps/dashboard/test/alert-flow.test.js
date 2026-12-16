import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createAlertApi } from '../../../services/alert-api/src/server.js';
import {
  generateTotp, hashPassword,
} from '../../../services/alert-api/src/agency-auth.js';
import { signDeviceRequest } from '../../../services/alert-api/src/device-auth.js';
import { createDashboardServer } from '../src/server.js';
import { createTestContext, seedTestAgency } from '../../../services/alert-api/test/helpers.js';

test('a signed SOS alert is persisted by alert-api and appears in its tenant dashboard', async () => {
  const context = await createTestContext();
  const secret = 'JBSWY3DPEHPK3PXP';
  const serviceKey = 'dashboard-local-key';
  const agencySecret = 'local-agency-token-secret-change-before-deploy';
  const deviceKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const deviceId = randomUUID();
  await seedTestAgency(context.repository);
  await context.repository.createAgencyUser({
    id: 'dispatcher-live-demo',
    agencyId: 'agency-police-1',
    username: 'dispatcher-live-demo',
    passwordHash: hashPassword('test-password'),
    totpSecret: secret,
    role: 'dispatcher',
  });
  await context.repository.registerDevice({
    id: deviceId,
    publicKey: deviceKeys.publicKey.export({ type: 'spki', format: 'pem' }),
  });
  await context.service.saveDeviceSetup({
    deviceId,
    consent: true,
    state: 'Lagos',
    lga: 'Ikeja',
    contacts: [],
    pin: '1234',
    duressPin: '9876',
  });

  const api = createAlertApi({
    pool: context.pool,
    service: context.service,
    repository: context.repository,
    pubsub: context.pubsub,
    env: {
      ALLOWED_ORIGINS: 'http://localhost:3002',
      DASHBOARD_SERVICE_KEY: serviceKey,
      AGENCY_TOKEN_SECRET: agencySecret,
    },
    logger: () => {},
  });
  await new Promise((resolve) => api.server.listen(0, '127.0.0.1', resolve));
  const apiUrl = `http://127.0.0.1:${api.server.address().port}`;
  const dashboard = createDashboardServer({
    env: {
      NODE_ENV: 'development',
      ALERT_API_URL: apiUrl,
      DASHBOARD_SERVICE_KEY: serviceKey,
    },
  });
  await new Promise((resolve) => dashboard.listen(0, '127.0.0.1', resolve));
  const dashboardUrl = `http://127.0.0.1:${dashboard.address().port}`;

  try {
    const login = await fetch(`${dashboardUrl}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'dispatcher-live-demo',
        password: 'test-password',
        totp: generateTotp(secret),
      }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    const body = JSON.stringify({
      tapCount: 3,
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: randomUUID(),
    });
    const timestamp = Date.now();
    const nonce = randomUUID();
    const signature = signDeviceRequest(deviceKeys.privateKey, {
      method: 'POST',
      path: '/v1/alerts',
      body,
      timestamp,
      nonce,
    });
    const alertResponse = await fetch(`${apiUrl}/v1/alerts`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-device-id': deviceId,
        'x-device-timestamp': String(timestamp),
        'x-device-nonce': nonce,
        'x-device-signature': signature,
      },
      body,
    });
    assert.equal(alertResponse.status, 201);
    const alert = await alertResponse.json();

    const reportBody = JSON.stringify({
      consent: true,
      description: 'A vehicle has been circling the same block for several minutes.',
      location: {
        lat: 6.46, lng: 3.41, accuracyMeters: 14.6, state: 'Lagos', lga: 'Ikeja',
      },
      idempotencyKey: randomUUID(),
    });
    const reportTimestamp = Date.now();
    const reportNonce = randomUUID();
    const reportSignature = signDeviceRequest(deviceKeys.privateKey, {
      method: 'POST',
      path: '/v1/reports',
      body: reportBody,
      timestamp: reportTimestamp,
      nonce: reportNonce,
    });
    const reportResponse = await fetch(`${apiUrl}/v1/reports`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-device-id': deviceId,
        'x-device-timestamp': String(reportTimestamp),
        'x-device-nonce': reportNonce,
        'x-device-signature': reportSignature,
      },
      body: reportBody,
    });
    assert.equal(reportResponse.status, 201);
    const submittedReport = await reportResponse.json();
    assert.equal(submittedReport.routed, true);
    assert.equal(submittedReport.accuracyMeters, 14.6);

    const dashboardResponse = await fetch(`${dashboardUrl}/api/alerts`, {
      headers: { cookie },
    });
    assert.equal(dashboardResponse.status, 200);
    const visibleAlerts = await dashboardResponse.json();
    assert.equal(visibleAlerts.length, 1);
    assert.equal(visibleAlerts[0].id, alert.id);
    assert.equal(visibleAlerts[0].type, 'security');

    const reportsResponse = await fetch(`${dashboardUrl}/api/reports`, {
      headers: { cookie },
    });
    assert.equal(reportsResponse.status, 200);
    const visibleReports = await reportsResponse.json();
    assert.equal(visibleReports.length, 1);
    assert.equal(visibleReports[0].description,
      'A vehicle has been circling the same block for several minutes.');
    assert.equal(visibleReports[0].lat, 6.46);
    assert.equal(visibleReports[0].accuracyMeters, 14.6);
    assert.equal('deviceId' in visibleReports[0], false);
  } finally {
    await Promise.all([
      new Promise((resolve) => dashboard.close(resolve)),
      new Promise((resolve) => api.server.close(resolve)),
    ]);
    await context.pool.end();
  }
});
