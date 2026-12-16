import { randomUUID } from 'node:crypto';
import { newDb } from 'pg-mem';
import { migrate } from '../src/migrations.js';
import { PostgresRepository } from '../src/repository.js';
import { AlertService } from '../src/service.js';
import { InProcessPubSub } from '../src/pubsub.js';
import {
  assertSafeTestDatabaseUrl, createDirectPostgresPool,
} from '../src/postgres-config.js';

export async function createTestContext(options = {}) {
  const testDatabaseUrl = process.env.ALERT_API_TEST_DATABASE_URL;
  if (testDatabaseUrl) {
    const directTestUrl = assertSafeTestDatabaseUrl(testDatabaseUrl);
    const adminPool = createDirectPostgresPool(directTestUrl);
    const schema = `fm_test_${randomUUID().replaceAll('-', '')}`;
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    const pool = createDirectPostgresPool(directTestUrl, {
      options: `-c search_path=${schema}`,
    });
    const endPool = pool.end.bind(pool);
    let ended = false;
    pool.end = async () => {
      if (ended) return;
      ended = true;
      try {
        await endPool();
      } finally {
        try {
          await adminPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        } finally {
          await adminPool.end();
        }
      }
    };
    try {
      await migrate(pool);
    } catch (error) {
      await pool.end();
      throw error;
    }
    const repository = new PostgresRepository(pool);
    const pubsub = new InProcessPubSub();
    const sms = { sent: [], async send(message) { this.sent.push(message); } };
    const service = new AlertService({
      repository,
      pubsub,
      sms,
      liveKit: {
        serverUrl: 'wss://test.livekit.invalid',
        async createParticipantToken({ role }) {
          return { serverUrl: this.serverUrl, token: `test-${role}-token` };
        },
      },
      escalationTimeoutMs: options.escalationTimeoutMs || 45_000,
      now: options.now,
    });
    return { database: null, pool, repository, pubsub, sms, service };
  }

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
    liveKit: {
      serverUrl: 'wss://test.livekit.invalid',
      async createParticipantToken({ role }) {
        return { serverUrl: this.serverUrl, token: `test-${role}-token` };
      },
    },
    escalationTimeoutMs: options.escalationTimeoutMs ?? 45_000,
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
    consent: true,
    pin: input.pin || '1234',
    duressPin: input.duressPin || '9876',
    state: input.state || 'Lagos',
    lga: input.lga || 'Ikeja',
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
