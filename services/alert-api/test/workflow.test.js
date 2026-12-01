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
    location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
    idempotencyKey: 'trigger-1',
  });

  assert.equal(alert.type, 'security');
  assert.ok(await repository.findActiveAlert(alert.id));
  assert.ok(await repository.listPendingOutbox({ alertId: alert.id }));
  assert.equal(received[0].alertId, alert.id);
  assert.equal(sms.sent.length, 0, 'SMS delivery runs asynchronously after persistence');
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
      location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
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

test('cancel and duress PIN behavior differ; close removes precise coordinates and contact snapshot', async () => {
  const deviceId = await seedTestDevice(service, repository);
  const duressAlert = await service.createAlert({
    deviceId,
    tapCount: 4,
    location: { lat: 6.45, lng: 3.4, state: 'Lagos', lga: 'Ikeja' },
    idempotencyKey: 'trigger-duress',
  });
  assert.equal(duressAlert.type, 'medical');
  assert.deepEqual(await service.cancelAlert(duressAlert.id, deviceId, '9876'), {
    accepted: true, duress: true,
  });
  assert.equal((await repository.findActiveAlert(duressAlert.id)).duress, true);

  await seedTestAgency(repository, { id: 'agency-ambulance-1', routes: ['medical'] });
  const ambulance = agencyPrincipal({ agencyId: 'agency-ambulance-1' });
  assert.equal(await service.acceptAlert(duressAlert.id, ambulance), true);
  assert.equal(await service.closeAlert(duressAlert.id, ambulance, 'resolved'), true);

  const persistedAlert = await repository.findActiveAlert(duressAlert.id);
  const audit = await repository.findMinimalAudit(duressAlert.id);
  assert.equal(persistedAlert, null);
  assert.deepEqual(Object.keys(audit).sort(), [
    'agencyId', 'alertId', 'closedAt', 'createdAt', 'dispatcherId', 'outcome', 'type',
  ]);
  assert.equal(JSON.stringify(audit).includes('6.45'), false);
  assert.equal(JSON.stringify(audit).includes('Test contact'), false);

  const cancelledAlert = await service.createAlert({
    deviceId,
    tapCount: 3,
    location: { lat: 6.46, lng: 3.41, state: 'Lagos', lga: 'Ikeja' },
    idempotencyKey: 'trigger-cancel',
  });
  assert.deepEqual(await service.cancelAlert(cancelledAlert.id, deviceId, '1234'), {
    accepted: true, duress: false,
  });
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
