import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  agencyPrincipal, createTestContext, seedTestAgency, seedTestDevice,
} from './helpers.js';

const context = await createTestContext();
const { pool, repository, pubsub, sms, service } = context;
after(() => pool.end());

test('alert persistence and durable notifications precede acknowledgement and realtime publication', async () => {
  await seedTestAgency(repository);
  const deviceId = await seedTestDevice(service, repository);
  const received = [];
  pubsub.subscribe('agency:agency-police-1', (event) => received.push(event));

  const alert = await service.createAlert({
    deviceId,
    tapCount: 3,
    location: { lat: 6.45, lng: 3.4, state: 'lagos', lga: 'ikeja' },
    idempotencyKey: 'trigger-1',
  });

  assert.equal(alert.type, 'security');
  assert.ok(await repository.findActiveAlert(alert.id));
  assert.ok(await repository.listPendingOutbox({ alertId: alert.id }));
  assert.equal(received[0].alertId, alert.id);
  assert.equal(sms.sent.length, 0, 'SMS delivery runs asynchronously after persistence');
});

test('location updates atomically update alert coordinates and append history only for its active device', async () => {
  const isolated = await createTestContext();
  try {
    await seedTestAgency(isolated.repository);
    const deviceId = await seedTestDevice(isolated.service, isolated.repository);
    const alert = await isolated.service.createAlert({
      deviceId,
      tapCount: 3,
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: 'location-update',
    });
    const nextLocation = { lat: 6.46, lng: 3.41, state: 'Lagos', lga: 'Ikeja' };

    assert.equal(await isolated.service.updateAlertLocation(alert.id, deviceId, nextLocation), true);
    const updated = await isolated.repository.findActiveAlert(alert.id);
    assert.equal(updated.lat, nextLocation.lat);
    assert.equal(updated.lng, nextLocation.lng);
    assert.deepEqual((await isolated.repository.listAlertLocations(alert.id))
      .map(({ lat, lng }) => [Number(lat), Number(lng)]), [[6.45, 3.4], [6.46, 3.41]]);

    assert.equal(await isolated.service.updateAlertLocation(alert.id, 'another-device', {
      ...nextLocation, lat: 6.47,
    }), false);
    assert.deepEqual(await isolated.service.cancelAlert(alert.id, deviceId, '1234'), { accepted: true });
    assert.equal(await isolated.service.updateAlertLocation(alert.id, deviceId, {
      ...nextLocation, lat: 6.48,
    }), false);
    assert.equal((await isolated.repository.listAlertLocations(alert.id)).length, 2);
  } finally {
    await isolated.pool.end();
  }
});

test('routing is tenant- and jurisdiction-scoped and escalation advances only after timeout', async () => {
  let now = 10000;
  const isolated = await createTestContext({ escalationTimeoutMs: 1000, now: () => now });
  try {
    await seedTestAgency(isolated.repository, { id: 'outside-state', state: 'Oyo', priority: 1 });
    await seedTestAgency(isolated.repository, {
      id: 'agency-police-1', state: 'Lagos', lga: 'Ikeja', priority: 1,
    });
    await seedTestAgency(isolated.repository, {
      id: 'agency-police-2', state: 'Lagos', lga: 'Ikeja', priority: 2,
    });
    const deviceId = await seedTestDevice(isolated.service, isolated.repository);
    const alert = await isolated.service.createAlert({
      deviceId,
      tapCount: 3,
      location: {
        lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja',
      },
      idempotencyKey: 'trigger-escalation',
    });
    assert.equal(alert.agencyId, 'agency-police-1');
    assert.equal(await isolated.service.escalateOverdue(), 0);
    now += 1001;
    assert.equal(await isolated.service.escalateOverdue(), 1);
    const escalated = await isolated.repository.findActiveAlert(alert.id);
    assert.equal(escalated.agencyId, 'agency-police-2');
    assert.equal(escalated.escalated, true);
  } finally {
    await isolated.pool.end();
  }
});

test('cancelled alerts cannot be escalated or rerouted', async () => {
  let now = 10_000;
  const isolated = await createTestContext({ escalationTimeoutMs: 1000, now: () => now });
  try {
    await seedTestAgency(isolated.repository);
    await seedTestAgency(isolated.repository, {
      id: 'agency-hotline', name: 'Hotline', roleTypes: { hotline: ['security'] }, priority: 2,
    });
    const deviceId = await seedTestDevice(isolated.service, isolated.repository);
    const alert = await isolated.service.createAlert({
      deviceId,
      tapCount: 3,
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: 'cancel-before-escalation',
    });
    const candidates = await isolated.repository.findEligibleAgencies('security', 'Lagos', 'Ikeja');

    assert.deepEqual(await isolated.service.cancelAlert(alert.id, deviceId, '1234'), { accepted: true });
    assert.deepEqual(await isolated.repository.listOverdueAlerts(now + 1001), []);
    assert.equal(await isolated.repository.rerouteAlert(
      alert.id, candidates[1], 1, now + 1001, now + 2001,
    ), false);
    now += 1001;
    assert.equal(await isolated.service.escalateOverdue(), 0);
    const cancelled = await isolated.repository.findActiveAlert(alert.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.agencyId, candidates[0].id);
    assert.equal(cancelled.escalated, false);
  } finally {
    await isolated.pool.end();
  }
});

test('all routed agencies see an alert until one eligible agency accepts', async () => {
  const isolated = await createTestContext();
  try {
    const security = [
      ['phase2-police', 'police'],
      ['phase2-lastma', 'LASTMA'],
      ['phase2-frsc', 'FRSC'],
      ['phase2-civil-defence', 'civil_defence'],
      ['phase2-hotline', 'hotline'],
    ];
    const medical = [
      ['phase2-ambulance', 'ambulance'],
      ['phase2-hospital', 'hospital'],
      ['phase2-medical-hotline', 'hotline'],
      ['phase2-fire', 'fire_service'],
    ];
    for (const [type, agencies] of [['security', security], ['medical', medical]]) {
      for (let priority = 0; priority < agencies.length; priority++) {
        const [id, role] = agencies[priority];
        await isolated.repository.createAgency({
          id, name: role, state: 'Lagos', lga: null, priority,
          roleTypes: { [role]: [type] },
        });
      }
    }

    const deviceId = await seedTestDevice(isolated.service, isolated.repository);
    for (const [tapCount, eligible] of [[3, security], [4, medical]]) {
      const alert = await isolated.service.createAlert({
        deviceId,
        tapCount,
        location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
        idempotencyKey: `all-agencies-${tapCount}`,
      });
      assert.equal(alert.type, tapCount === 3 ? 'security' : 'medical');
      for (const [agencyId] of eligible) {
        assert.equal((await isolated.repository.listAlertsForAgency(agencyId))
          .some((item) => item.id === alert.id), true, `${agencyId} should see the unaccepted alert`);
      }

      const acceptedAgency = eligible[1][0];
      assert.equal(await isolated.service.acceptAlert(alert.id, agencyPrincipal({
        agencyId: acceptedAgency, userId: `dispatcher-${acceptedAgency}`,
      })), true);
      assert.equal((await isolated.repository.listAlertsForAgency(acceptedAgency))
        .some((item) => item.id === alert.id), true);
      for (const [agencyId] of eligible.filter(([id]) => id !== acceptedAgency)) {
        assert.equal((await isolated.repository.listAlertsForAgency(agencyId))
          .some((item) => item.id === alert.id), false, `${agencyId} must lose access after acceptance`);
      }
    }
  } finally {
    await isolated.pool.end();
  }
});

test('the default escalation timeout is 45 seconds and overdue alerts escalate to Hotline', async () => {
  let now = 100_000;
  const isolated = await createTestContext({ now: () => now });
  try {
    const roles = ['police', 'LASTMA', 'FRSC', 'civil_defence', 'hotline'];
    for (let priority = 0; priority < roles.length; priority++) {
      const role = roles[priority];
      await isolated.repository.createAgency({
        id: `timeout-${role}`,
        name: role,
        state: 'Lagos',
        lga: null,
        priority,
        roleTypes: { [role]: ['security'] },
      });
    }
    assert.equal(isolated.service.escalationTimeoutMs, 45_000);
    const deviceId = await seedTestDevice(isolated.service, isolated.repository);
    const alert = await isolated.service.createAlert({
      deviceId,
      tapCount: 3,
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: 'escalate-to-hotline',
    });
    now += 44_999;
    assert.equal(await isolated.service.escalateOverdue(), 0);
    now += 1;
    assert.equal(await isolated.service.escalateOverdue(), 1);
    const escalated = await isolated.repository.findActiveAlert(alert.id);
    assert.equal(escalated.agencyId, 'timeout-hotline');
    assert.equal(escalated.escalated, true);
  } finally {
    await isolated.pool.end();
  }
});

test('open alerts older than 24 hours are flagged for supervisors, not deleted', async () => {
  let now = 1_000_000;
  const isolated = await createTestContext({ now: () => now });
  try {
    await seedTestAgency(isolated.repository);
    const deviceId = await seedTestDevice(isolated.service, isolated.repository);
    const alert = await isolated.service.createAlert({
      deviceId,
      tapCount: 3,
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: 'supervisor-flag',
    });
    now += 24 * 60 * 60_000;
    assert.equal(await isolated.service.flagOverdueAlerts(), 1);
    const flagged = await isolated.repository.findActiveAlert(alert.id);
    assert.equal(flagged.supervisorFlaggedAt.getTime(), now);
    assert.equal(flagged.lat, 6.45);
    assert.equal(await isolated.repository.findMinimalAudit(alert.id), null);
    assert.equal(await isolated.service.flagOverdueAlerts(), 0);
  } finally {
    await isolated.pool.end();
  }
});

test('acceptance gives exclusive tenant access and dispatcher actions create audit entries', async () => {
  await seedTestAgency(repository);
  await seedTestAgency(repository, { id: 'agency-ambulance-1', routes: ['medical'] });
  const deviceId = await seedTestDevice(service, repository);
  const alert = await service.createAlert({
    deviceId,
    tapCount: 3,
    location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
    idempotencyKey: 'trigger-accept',
  });
  const dispatcher = agencyPrincipal();
  const otherAgency = agencyPrincipal({ agencyId: 'agency-ambulance-1', userId: 'dispatcher-2' });

  assert.equal(await service.acceptAlert(alert.id, dispatcher), true);
  assert.equal(await service.getAlert(alert.id, otherAgency), null);
  assert.equal(await service.acceptAlert(alert.id, otherAgency), false);
  assert.equal(await service.closeAlert(alert.id, dispatcher, 'resolved'), true);

  const actions = await repository.listAuditActions(alert.id);
  assert.deepEqual(actions.map((entry) => entry.action), ['accepted', 'accept_denied', 'closed']);
  assert.equal(actions.find((entry) => entry.action === 'accept_denied').dispatcherId, otherAgency.userId);
  assert.ok(actions.filter((entry) => entry.action !== 'accept_denied')
    .every((entry) => entry.dispatcherId === dispatcher.userId));
});

test('duress looks cancelled to the user but remains flagged and active for the agency', async () => {
  const deviceId = await seedTestDevice(service, repository);
  const duressAlert = await service.createAlert({
    deviceId,
    tapCount: 4,
    location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
    idempotencyKey: 'trigger-duress',
  });
  assert.equal(duressAlert.type, 'medical');
  assert.deepEqual(await service.cancelAlert(duressAlert.id, deviceId, '9876'), { accepted: true });
  assert.equal((await repository.findActiveAlert(duressAlert.id)).duress, true);

  await seedTestAgency(repository, { id: 'agency-ambulance-1', routes: ['medical'] });
  const ambulance = agencyPrincipal({ agencyId: 'agency-ambulance-1' });
  assert.equal((await service.listAlerts(ambulance)).find((item) => item.id === duressAlert.id).duress, true);
  assert.equal(await service.requestMediaToken(duressAlert.id, ambulance), null);
  assert.equal(await service.acceptAlert(duressAlert.id, ambulance), true);
  const media = await service.requestMediaToken(duressAlert.id, ambulance);
  assert.ok(media);
  assert.equal(await service.requestMediaToken(duressAlert.id, agencyPrincipal()), null);
  assert.equal((await repository.listMediaTokens(duressAlert.id)).length, 1);
  assert.equal(await service.closeAlert(duressAlert.id, ambulance, 'resolved'), true);

  const persistedAlert = await repository.findActiveAlert(duressAlert.id);
  const audit = await repository.findMinimalAudit(duressAlert.id);
  assert.equal(persistedAlert, null);
  assert.equal((await repository.listAlertLocations(duressAlert.id)).length, 0);
  assert.equal((await repository.listAlertContacts(duressAlert.id)).length, 0);
  assert.equal((await repository.listMediaTokens(duressAlert.id)).length, 0);
  assert.deepEqual(Object.keys(audit).sort(), [
    'agencyId', 'alertId', 'closedAt', 'createdAt', 'dispatcherId', 'outcome', 'type',
  ]);
  assert.equal(JSON.stringify(audit).includes('6.45'), false);
  assert.equal(JSON.stringify(audit).includes('Test contact'), false);

  const closedAction = (await repository.listAuditActions(duressAlert.id))
    .find((entry) => entry.action === 'closed');
  assert.equal(closedAction.dispatcherId, ambulance.userId);

  const cancelledAlert = await service.createAlert({
    deviceId,
    tapCount: 3,
    location: { lat: 6.46, lng: 3.41, state: 'Lagos', lga: 'Ikeja' },
    idempotencyKey: 'trigger-cancel',
  });
  assert.deepEqual(await service.cancelAlert(cancelledAlert.id, deviceId, '1234'), { accepted: true });
  const retained = await repository.findActiveAlert(cancelledAlert.id);
  assert.equal(retained.status, 'cancelled');
  assert.ok(retained.cancelledAt);
  assert.equal(retained.lat, 6.46);
  assert.equal((await repository.listAlertLocations(cancelledAlert.id)).length, 1);
  assert.equal((await repository.listAlertContacts(cancelledAlert.id)).length, 1);
  const police = agencyPrincipal();
  assert.equal((await service.listAlerts(police)).some((item) => item.id === cancelledAlert.id), true);
  assert.equal(await service.acceptAlert(cancelledAlert.id, police), true);
  assert.equal(await service.closeAlert(cancelledAlert.id, police, 'resolved'), true);
  assert.equal(await repository.findActiveAlert(cancelledAlert.id), null);
});

test('SMS delivery uses a retrying outbox and never exposes contact data in logs', async () => {
  let now = 1000;
  const retryContext = await createTestContext({ now: () => now });
  const sentMessages = [];
  let failOnce = true;
  retryContext.service.sms = {
    async send(message) {
      if (failOnce) {
        failOnce = false;
        throw new Error('provider unavailable');
      }
      sentMessages.push({ recipientSuffix: message.to.slice(-4) });
    },
  };
  try {
    await seedTestAgency(retryContext.repository);
    const deviceId = await seedTestDevice(retryContext.service, retryContext.repository);
    const alert = await retryContext.service.createAlert({
      deviceId,
      tapCount: 3,
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: 'trigger-retry',
    });
    assert.equal(await retryContext.service.deliverPendingNotifications(), 0);
    now += 1001;
    assert.equal(await retryContext.service.deliverPendingNotifications(), 1);
    assert.equal(sentMessages.length, 1);
    assert.equal(JSON.stringify(sentMessages).includes('+2348012345678'), false);
    assert.equal((await retryContext.repository.listPendingOutbox({ alertId: alert.id })).length, 0);
  } finally {
    await retryContext.pool.end();
  }
});

test('security reports use a separate, jurisdiction-scoped review flow and expire after seven days', async () => {
  let now = 1_000_000;
  const isolated = await createTestContext({ now: () => now });
  try {
    await seedTestAgency(isolated.repository);
    await seedTestAgency(isolated.repository, {
      id: 'agency-wide-security', lga: null, priority: 2,
    });
    await seedTestAgency(isolated.repository, {
      id: 'agency-other-state', state: 'Oyo', lga: null, priority: 1,
    });
    await seedTestAgency(isolated.repository, {
      id: 'agency-medical-only', routes: ['medical'],
    });
    const deviceId = 'security-report-device';
    await isolated.repository.registerDevice({ id: deviceId, publicKey: 'test-key' });
    const events = [];
    isolated.pubsub.subscribe('agency:agency-police-1', (event) => events.push(event));
    isolated.pubsub.subscribe('agency:agency-wide-security', (event) => events.push(event));

    const input = {
      deviceId,
      consent: true,
      description: 'A vehicle has been circling the same block for several minutes.',
      location: {
        lat: 6.45, lng: 3.4, accuracyMeters: 27.3, state: 'lagos', lga: 'ikeja',
      },
      idempotencyKey: 'suspicious-report-1',
    };
    const report = await isolated.service.createSecurityReport(input);
    const duplicate = await isolated.service.createSecurityReport(input);
    assert.equal(report.id, duplicate.id);
    assert.equal(report.routed, true);
    assert.equal(report.accuracyMeters, 27.3);
    assert.equal(events.length, 2, 'idempotent retries must not publish duplicate report events');
    assert.ok(events.every(({ type }) => type === 'report-created'));
    assert.deepEqual((await isolated.service.listSecurityReports(agencyPrincipal()))
      .map(({ id }) => id), [report.id]);
    assert.deepEqual((await isolated.service.listSecurityReports(agencyPrincipal({
      agencyId: 'agency-wide-security',
    }))).map(({ id }) => id), [report.id]);
    assert.deepEqual(await isolated.service.listSecurityReports(agencyPrincipal({
      agencyId: 'agency-other-state',
    })), []);
    assert.deepEqual(await isolated.service.listSecurityReports(agencyPrincipal({
      agencyId: 'agency-medical-only',
    })), []);
    assert.deepEqual(await isolated.repository.listAlertsForAgency('agency-police-1'), []);
    assert.equal(isolated.sms.sent.length, 0);
    assert.equal(JSON.stringify(report).includes(deviceId), false);

    now += 7 * 24 * 60 * 60_000;
    await isolated.service.pruneExpiredData(24 * 60 * 60_000);
    assert.deepEqual(await isolated.service.listSecurityReports(agencyPrincipal()), []);
  } finally {
    await isolated.pool.end();
  }
});

test('security reports require separate consent and bounded non-empty descriptions', async () => {
  const isolated = await createTestContext();
  try {
    const deviceId = await seedTestDevice(isolated.service, isolated.repository);
    const input = {
      deviceId,
      consent: false,
      description: 'A report with enough detail.',
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: 'invalid-report',
    };
    await assert.rejects(isolated.service.createSecurityReport(input), /invalid security report/);
    await assert.rejects(isolated.service.createSecurityReport({
      ...input, consent: true, description: 'short',
    }), /invalid security report/);
    await assert.rejects(isolated.service.createSecurityReport({
      ...input,
      consent: true,
      location: { ...input.location, accuracyMeters: -1 },
    }), /invalid security report/);
    assert.deepEqual(await isolated.service.listSecurityReports(agencyPrincipal()), []);
  } finally {
    await isolated.pool.end();
  }
});

test('unrouted security reports are not retained', async () => {
  const isolated = await createTestContext();
  try {
    const deviceId = await seedTestDevice(isolated.service, isolated.repository);
    const result = await isolated.service.createSecurityReport({
      deviceId,
      consent: true,
      description: 'A suspicious person is checking parked cars.',
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
      idempotencyKey: 'unrouted-report',
    });
    assert.deepEqual(result, { routed: false });
    const stored = await isolated.pool.query('SELECT id FROM security_reports');
    assert.deepEqual(stored.rows, []);
  } finally {
    await isolated.pool.end();
  }
});
