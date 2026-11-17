import { newDb } from 'pg-mem';
import { migrate } from '../src/migrations.js';
import { PostgresRepository } from '../src/repository.js';
import { AlertService } from '../src/service.js';
import { InProcessPubSub } from '../src/pubsub.js';

export async function createTestContext(options = {}) {
  const database = newDb();
  const { Pool } = database.adapters.createPg();
  const pool = new Pool();
  await migrate(pool);
  const repository = new PostgresRepository(pool);
  const pubsub = new InProcessPubSub();
  const sms = { sent: [], async send(message) { this.sent.push(message); } };
  const service = new AlertService({
    repository,
    pubsub,
    sms,
    escalationTimeoutMs: options.escalationTimeoutMs || 1000,
    now: options.now,
  });
  return { database, pool, repository, pubsub, sms, service };
}

export async function seedTestAgency(repository, input = {}) {
  return repository.createAgency({
    id: input.id || 'agency-police-1',
    name: input.name || 'Demo Police',
    state: input.state || 'Lagos',
    lga: input.lga || 'Ikeja',
    routes: input.routes || ['security'],
    priority: input.priority ?? 1,
  });
}

export async function seedTestDevice(service, repository, input = {}) {
  const deviceId = input.deviceId || 'device-demo-1';
  await repository.registerDevice({
    id: deviceId,
    publicKey: input.publicKey || 'test-public-key',
  });
  await service.saveDeviceSetup({
    deviceId,
    pin: input.pin || '1234',
    duressPin: input.duressPin || '9876',
    contacts: input.contacts || [{ name: 'Test contact', phone: '+2348012345678' }],
  });
  return deviceId;
}

export function agencyPrincipal(input = {}) {
  return {
    agencyId: input.agencyId || 'agency-police-1',
    userId: input.userId || 'dispatcher-1',
    role: input.role || 'dispatcher',
  };
}
