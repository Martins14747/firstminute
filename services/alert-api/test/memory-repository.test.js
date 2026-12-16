import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { AlertService } from '../src/service.js';
import { InMemoryRepository } from '../src/memory-repository.js';
import { seedMemoryDemoData } from '../src/memory-seed.js';
import { InProcessPubSub } from '../src/pubsub.js';
import { createAlertApi } from '../src/server.js';
import { startMemoryAlertApi } from '../src/memory-server.js';
import { generateTotp, hashPassword } from '../src/agency-auth.js';

function createService(repository, now = () => 1_000_000) {
  return new AlertService({
    repository,
    pubsub: new InProcessPubSub(),
    sms: { async send() {} },
    liveKit: {
      serverUrl: 'wss://test.livekit.invalid',
      async createParticipantToken({ role }) {
        return { serverUrl: this.serverUrl, token: `test-${role}-token` };
      },
    },
    now,
    logger: () => {},
  });
}

async function seedAgency(repository, id, role, type, priority = 1) {
  await repository.createAgency({
    id,
    name: role,
    state: 'Lagos',
    lga: null,
    roleTypes: { [role]: [type] },
    priority,
  });
}

async function createSecurityAlert(
  repository, id = randomUUID(), now = 1_000_000, timeoutMs = 45_000,
) {
  const deviceId = `device-${id}`;
  await repository.registerDevice({ id: deviceId, publicKey: 'test-key' });
  await repository.saveDeviceSetup({
    deviceId,
    consentedAt: now,
    cancelPinHash: 'cancel-hash',
    duressPinHash: 'duress-hash',
    state: 'Lagos',
    lga: 'Ikeja',
    contacts: [{ id: `contact-${id}`, name: 'Test contact', phone: '+2348012345678' }],
  });
  const alert = await repository.createAlert({
    id,
    deviceId,
    idempotencyKey: `key-${id}`,
    type: 'security',
    lat: 6.45,
    lng: 3.4,
    state: 'Lagos',
    lga: 'Ikeja',
  }, await repository.findEligibleAgencies('security', 'Lagos', 'Ikeja'), [
    { id: `contact-${id}`, name: 'Test contact', phone: '+2348012345678' },
  ], now, now + timeoutMs);
  return { alert, deviceId };
}

test('memory repository returns eligible routes and hides alerts after another agency accepts', async () => {
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  await seedAgency(repository, 'lastma', 'LASTMA', 'security', 2);
  const service = createService(repository);
  const { alert } = await createSecurityAlert(repository, 'memory-route');

  assert.deepEqual(alert.routeCandidates.map(({ id }) => id), ['police', 'lastma']);
  assert.equal((await repository.listAlertsForAgency('police')).length, 1);
  assert.equal((await repository.listAlertsForAgency('lastma')).length, 1);
  assert.equal(await service.acceptAlert(alert.id, {
    agencyId: 'lastma', userId: 'dispatcher-lastma', role: 'dispatcher',
  }), true);
  assert.equal((await repository.listAlertsForAgency('police')).length, 0);
  assert.equal((await repository.listAlertsForAgency('lastma')).length, 1);
});

test('concurrent in-memory accepts have exactly one winner', async () => {
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  await seedAgency(repository, 'lastma', 'LASTMA', 'security', 2);
  const service = createService(repository);
  const { alert } = await createSecurityAlert(repository, 'memory-race');
  const results = await Promise.all([
    service.acceptAlert(alert.id, { agencyId: 'police', userId: 'p1', role: 'dispatcher' }),
    service.acceptAlert(alert.id, { agencyId: 'lastma', userId: 'l1', role: 'dispatcher' }),
  ]);

  assert.equal(results.filter(Boolean).length, 1);
  const winner = (await repository.findActiveAlert(alert.id)).agencyId;
  assert.equal((await repository.listAlertsForAgency(winner)).length, 1);
  assert.equal((await repository.listAlertsForAgency(winner === 'police' ? 'lastma' : 'police')).length, 0);
});

test('close is restricted to the accepting agency and leaves only a minimal audit', async () => {
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  await seedAgency(repository, 'lastma', 'LASTMA', 'security', 2);
  const service = createService(repository);
  const { alert } = await createSecurityAlert(repository, 'memory-close');
  const police = { agencyId: 'police', userId: 'dispatcher-p', role: 'dispatcher' };
  const lastma = { agencyId: 'lastma', userId: 'dispatcher-l', role: 'dispatcher' };
  assert.equal(await service.requestMediaToken(alert.id, police), null);
  assert.equal(await service.acceptAlert(alert.id, police), true);
  const media = await service.requestMediaToken(alert.id, police);
  assert.ok(media);
  const mediaRequest = await service.getPendingMediaRequest(alert.id, alert.deviceId);
  assert.equal(mediaRequest.requestId, media.requestId);
  assert.equal(await service.getPendingMediaRequest(alert.id, 'another-device'), null);
  assert.equal(await service.closeAlert(alert.id, lastma, 'resolved'), false);
  assert.equal(await service.closeAlert(alert.id, police, 'resolved'), true);

  assert.equal(await repository.findActiveAlert(alert.id), null);
  assert.equal(await service.getPendingMediaRequest(alert.id, alert.deviceId), null);
  assert.deepEqual(await repository.listAlertLocations(alert.id), []);
  assert.deepEqual(await repository.listAlertContacts(alert.id), []);
  assert.deepEqual(await repository.listMediaTokens(alert.id), []);
  assert.deepEqual(await repository.findMinimalAudit(alert.id), {
    alertId: alert.id,
    type: 'security',
    createdAt: new Date(1_000_000),
    closedAt: new Date(1_000_000),
    agencyId: 'police',
    dispatcherId: 'dispatcher-p',
    outcome: 'resolved',
  });

  test('live media requires device consent, is scoped to the accepting agency, and can be stopped', async () => {
    const repository = new InMemoryRepository();
    await seedAgency(repository, 'police', 'police', 'security', 1);
    await seedAgency(repository, 'lastma', 'LASTMA', 'security', 2);
    const service = createService(repository);
    const { alert, deviceId } = await createSecurityAlert(repository, 'memory-media-consent');
    const police = { agencyId: 'police', userId: 'dispatcher-p', role: 'dispatcher' };
    const lastma = { agencyId: 'lastma', userId: 'dispatcher-l', role: 'dispatcher' };
    assert.equal(await service.acceptAlert(alert.id, police), true);
    const request = await service.requestMediaToken(alert.id, police);

    assert.equal((await service.getDeviceMediaStatus(alert.id, deviceId)).request.status, 'pending');
    assert.equal(await service.respondToMediaRequest(
      alert.id, request.requestId, 'another-device', 'accepted',
    ), null);
    const consent = await service.respondToMediaRequest(
      alert.id, request.requestId, deviceId, 'accepted',
    );
    assert.equal(consent.accepted, true);
    assert.equal(consent.token, 'test-device-token');
    assert.equal((await service.getDeviceMediaStatus(alert.id, deviceId)).request.status, 'accepted');
    assert.equal(await service.createAgencyMediaSession(alert.id, request.requestId, lastma), null);
    assert.equal((await service.createAgencyMediaSession(
      alert.id, request.requestId, police,
    )).token, 'test-agency-token');
    assert.equal(await service.stopAgencyMediaRequest(alert.id, request.requestId, lastma), false);
    assert.equal(await service.stopAgencyMediaRequest(alert.id, request.requestId, police), true);
    assert.equal((await service.getDeviceMediaStatus(alert.id, deviceId)).request.status, 'stopped');
  });
});

test('agency alert queues are ordered newest first', async () => {
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security');
  const older = await createSecurityAlert(repository, 'memory-older-alert', 1_000_000);
  const newer = await createSecurityAlert(repository, 'memory-newer-alert', 1_001_000);

  assert.deepEqual((await repository.listAlertsForAgency('police')).map(({ id }) => id), [
    newer.alert.id,
    older.alert.id,
  ]);
});

test('memory repository retains cancelled alerts, duress flags, and stale alerts for review', async () => {
  let now = 1_000_000;
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  const service = createService(repository, () => now);
  const { alert } = await createSecurityAlert(repository, 'memory-cancel');
  assert.equal(await repository.cancelAlert(alert.id, alert.deviceId, now), true);
  assert.equal((await repository.findActiveAlert(alert.id)).status, 'cancelled');
  assert.equal((await repository.listAlertLocations(alert.id)).length, 1);

  now += 24 * 60 * 60_000;
  assert.equal(await service.flagOverdueAlerts(), 1);
  const retained = await repository.findActiveAlert(alert.id);
  assert.ok(retained.supervisorFlaggedAt);
  assert.equal(retained.lat, 6.45);
});

test('memory repository stores per-user credentials and consumes TOTP counters once', async () => {
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security');
  const user = {
    id: 'dispatcher-1',
    agencyId: 'police',
    username: 'demo-police',
    passwordHash: hashPassword('demo-password'),
    totpSecret: 'JBSWY3DPEHPK3PXP',
    role: 'dispatcher',
  };
  await repository.createAgencyUser(user);
  assert.equal((await repository.getAgencyUser(user.username)).id, user.id);
  assert.equal(await repository.consumeTotpCounter(user.id, 100), true);
  assert.equal(await repository.consumeTotpCounter(user.id, 100), false);
});

test('memory demo seed provisions exact routes and refuses non-development modes', async () => {
  const repository = new InMemoryRepository();
  await assert.rejects(seedMemoryDemoData(repository, { NODE_ENV: 'production' }), /development mode/);
  await seedMemoryDemoData(repository, {
    NODE_ENV: 'development',
    DEMO_PASSWORD: 'memory-demo-password',
    DEMO_TOTP_SECRET: 'JBSWY3DPEHPK3PXP',
  });
  assert.deepEqual((await repository.findEligibleAgencies('security', 'lagos', 'ikeja'))
    .map(({ id }) => id), [
    'demo-police', 'demo-lastma', 'demo-frsc', 'demo-civil-defence', 'demo-hotline',
  ]);
  assert.deepEqual((await repository.findEligibleAgencies('medical', 'Lagos', 'Ikeja'))
    .map(({ id }) => id), [
    'demo-ambulance', 'demo-hospital', 'demo-hotline', 'demo-fire-service',
  ]);
  assert.equal(repository.agencyUsers.size, 8);

  const service = createService(repository, () => 1_000_000);
  const login = await service.authenticateAgency(
    'demo-police',
    'memory-demo-password',
    generateTotp('JBSWY3DPEHPK3PXP', 1_000_000),
  );
  assert.equal(login.principal.agencyId, 'demo-police');
  assert.equal(login.principal.role, 'dispatcher');
});

test('memory alert API serves health without a database pool', async () => {
  const { server } = createAlertApi({
    repository: new InMemoryRepository(),
    env: { NODE_ENV: 'development' },
    logger: () => {},
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('memory runtime starts without database variables and refuses production mode', async () => {
  await assert.rejects(startMemoryAlertApi({
    env: { NODE_ENV: 'production' },
    logger: () => {},
  }), /only in development mode/);
  const runtime = await startMemoryAlertApi({
    env: { NODE_ENV: 'development', PORT: '0' },
    logger: () => {},
  });
  try {
    assert.equal(runtime.repository.agencyUsers.size, 8);
    const response = await fetch(`http://127.0.0.1:${runtime.server.address().port}/health`);
    assert.equal(response.status, 200);
  } finally {
    await new Promise((resolve, reject) => {
      runtime.server.close((error) => error ? reject(error) : resolve());
    });
  }
});

test('live locations update the alert and stop after user cancellation', async () => {
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  const service = createService(repository);
  const { alert, deviceId } = await createSecurityAlert(repository, 'memory-location');
  assert.equal(await service.updateAlertLocation(alert.id, deviceId, {
    lat: 6.46, lng: 3.41, state: 'Lagos', lga: 'Ikeja',
  }), true);
  assert.deepEqual(await repository.listAlertLocations(alert.id), [
    { recordedAt: new Date(1_000_000), lat: 6.45, lng: 3.4 },
    { recordedAt: new Date(1_000_000), lat: 6.46, lng: 3.41 },
  ]);
  assert.equal(await service.updateAlertLocation(alert.id, 'another-device', {
    lat: 6.47, lng: 3.42, state: 'Lagos', lga: 'Ikeja',
  }), false);
  await repository.cancelAlert(alert.id, deviceId, 1_000_000);
  assert.equal(await service.updateAlertLocation(alert.id, deviceId, {
    lat: 6.48, lng: 3.43, state: 'Lagos', lga: 'Ikeja',
  }), false);
});

test('cancellation and duress share the user response but preserve distinct dispatch state', async () => {
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  const service = createService(repository);
  const deviceId = 'device-pin-behavior';
  await repository.registerDevice({ id: deviceId, publicKey: 'test-key' });
  await service.saveDeviceSetup({
    deviceId,
    consent: true,
    state: 'Lagos',
    lga: 'Ikeja',
    contacts: [],
    pin: '1234',
    duressPin: '9876',
  });
  const cancelledAlert = await service.createAlert({
    deviceId,
    tapCount: 3,
    location: {
      lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja',
    },
    idempotencyKey: 'memory-normal-cancel',
  });
  await service.acceptAlert(cancelledAlert.id, {
    agencyId: 'police', userId: 'dispatcher', role: 'dispatcher',
  });
  const media = await service.requestMediaToken(cancelledAlert.id, {
    agencyId: 'police', userId: 'dispatcher', role: 'dispatcher',
  });
  assert.ok(media);
  assert.deepEqual(await service.cancelAlert(cancelledAlert.id, deviceId, '1234'), { accepted: true });
  assert.equal((await repository.findActiveAlert(cancelledAlert.id)).status, 'cancelled');
  assert.equal((await repository.listAlertsForAgency('police'))[0].status, 'cancelled');
  assert.deepEqual(await repository.listMediaTokens(cancelledAlert.id), []);

  const duressAlert = await service.createAlert({
    deviceId,
    tapCount: 3,
    location: { lat: 6.46, lng: 3.41, state: 'Lagos', lga: 'Ikeja' },
    idempotencyKey: 'memory-duress',
  });
  assert.deepEqual(await service.cancelAlert(duressAlert.id, deviceId, '9876'), { accepted: true });
  const flagged = (await repository.listAlertsForAgency('police'))
    .find(({ id }) => id === duressAlert.id);
  assert.equal(flagged.status, 'active');
  assert.equal(flagged.duress, true);
});

test('service records dispatcher views and escalates overdue alerts using its injected clock', async () => {
  let now = 1_000_000;
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  await seedAgency(repository, 'demo-hotline', 'hotline', 'security', 2);
  const service = new AlertService({
    repository,
    pubsub: new InProcessPubSub(),
    sms: { async send() {} },
    now: () => now,
    escalationTimeoutMs: 1000,
    logger: () => {},
  });
  const { alert } = await createSecurityAlert(repository, 'memory-escalation', now, 1000);
  const principal = { agencyId: 'police', userId: 'dispatcher', role: 'dispatcher' };
  await service.listAlerts(principal);
  assert.equal((await repository.listAuditActions(alert.id))[0].action, 'view');
  await service.listAlerts(principal);
  assert.equal((await repository.listAuditActions(alert.id)).filter(({ action }) => action === 'view').length, 1);
  assert.equal(await service.escalateOverdue(), 0);
  now += 1000;
  assert.equal(await service.escalateOverdue(), 1);
  const escalated = await repository.findActiveAlert(alert.id);
  assert.equal(escalated.agencyId, 'demo-hotline');
  assert.equal(escalated.escalated, true);
  assert.equal((await repository.listAuditActions(alert.id))
    .some(({ action }) => action === 'escalated'), true);
});

test('cancelled memory alerts cannot be escalated or rerouted', async () => {
  let now = 1_000_000;
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  await seedAgency(repository, 'demo-hotline', 'hotline', 'security', 2);
  const service = createService(repository, () => now);
  const { alert, deviceId } = await createSecurityAlert(
    repository, 'memory-cancelled-escalation', now, 1000,
  );
  assert.equal(await repository.cancelAlert(alert.id, deviceId, now), true);

  now += 1001;
  assert.deepEqual(await repository.listOverdueAlerts(now), []);
  assert.equal(await repository.rerouteAlert(
    alert.id, { id: 'demo-hotline' }, 1, now, now + 1000,
  ), false);
  assert.equal(await service.escalateOverdue(), 0);
  assert.equal((await repository.findActiveAlert(alert.id)).escalated, false);
});

test('memory repository scopes reports to eligible security routes and deletes them after seven days', async () => {
  let now = 1_000_000;
  const repository = new InMemoryRepository();
  await seedAgency(repository, 'police', 'police', 'security', 1);
  await seedAgency(repository, 'medical', 'hospital', 'medical', 1);
  await repository.registerDevice({ id: 'report-device', publicKey: 'test-key' });
  const service = createService(repository, () => now);
  const report = await service.createSecurityReport({
    deviceId: 'report-device',
    consent: true,
    description: 'A person is checking several parked cars.',
    location: {
      lat: 6.45, lng: 3.4, accuracyMeters: 18.2, state: 'Lagos', lga: 'Ikeja',
    },
    idempotencyKey: 'memory-report-1',
  });

  assert.equal(report.routed, true);
  assert.equal(report.accuracyMeters, 18.2);
  assert.equal((await service.listSecurityReports({
    agencyId: 'police', userId: 'dispatcher', role: 'dispatcher',
  })).length, 1);
  assert.deepEqual(await service.listSecurityReports({
    agencyId: 'medical', userId: 'dispatcher', role: 'dispatcher',
  }), []);
  assert.equal(JSON.stringify(await service.listSecurityReports({
    agencyId: 'police', userId: 'dispatcher', role: 'dispatcher',
  })).includes('report-device'), false);

  now += 7 * 24 * 60 * 60_000;
  assert.equal(await service.pruneExpiredData(24 * 60 * 60_000), 1);
  assert.deepEqual(await service.listSecurityReports({
    agencyId: 'police', userId: 'dispatcher', role: 'dispatcher',
  }), []);
});
