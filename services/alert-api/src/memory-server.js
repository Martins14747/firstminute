import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createAlertApi } from './server.js';
import { InMemoryRepository } from './memory-repository.js';
import { seedMemoryDemoData } from './memory-seed.js';
import { bootstrapPlatformSuperadmin } from './platform-admin-bootstrap.js';

export async function startMemoryAlertApi({
  env = process.env,
  logger = (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
} = {}) {
  if (env.NODE_ENV !== 'development') {
    throw new Error('The in-memory alert API is available only in development mode');
  }
  const repository = new InMemoryRepository();
  await seedMemoryDemoData(repository, env);
  await bootstrapPlatformSuperadmin(repository, env);
  const { server, service } = createAlertApi({ repository, env, logger });
  const workers = [
    setInterval(() => service.deliverPendingNotifications().catch((error) => {
      logger({ event: 'outbox_worker_failed', code: error.code || 'worker_error' });
    }), 1000),
    setInterval(() => service.escalateOverdue().catch(() => {
      logger({ event: 'escalation_worker_failed' });
    }), 1000),
    setInterval(() => service.flagOverdueAlerts().catch(() => {
      logger({ event: 'supervisor_flag_worker_failed' });
    }), 60_000),
    setInterval(() => service.pruneExpiredData(Number(env.ALERT_RETENTION_MS || 24 * 60 * 60_000))
      .catch(() => logger({ event: 'retention_worker_failed' })), 60_000),
  ];
  workers.forEach((worker) => worker.unref());
  server.on('close', () => workers.forEach(clearInterval));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(env.PORT || 4000), env.HOST || '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return { server, repository, service };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  startMemoryAlertApi().catch((error) => {
    process.stderr.write(`${JSON.stringify({ event: 'startup_failed', code: error.code || 'startup_error' })}\n`);
    process.exitCode = 1;
  });
}
