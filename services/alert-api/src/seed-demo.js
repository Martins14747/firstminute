import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDirectPostgresPool, getAlertApiDirectDatabaseUrl } from './postgres-config.js';
import { PostgresRepository } from './repository.js';
import { hashPassword } from './agency-auth.js';
import { migrate } from './migrations.js';

export async function seedDemoData(pool, env = process.env) {
  if (env.NODE_ENV === 'production') {
    throw new Error('Demo accounts cannot be seeded in production');
  }
  if (!env.DEMO_PASSWORD || !env.DEMO_TOTP_SECRET) {
    throw new Error('DEMO_PASSWORD and DEMO_TOTP_SECRET are required');
  }
  const repository = new PostgresRepository(pool);
  const agencies = [
    {
      id: 'demo-police',
      name: 'Police',
      roleTypes: { police: ['security'] },
      priority: 10,
    },
    {
      id: 'demo-lastma',
      name: 'LASTMA',
      roleTypes: { LASTMA: ['security'] },
      priority: 20,
    },
    {
      id: 'demo-frsc',
      name: 'FRSC',
      roleTypes: { FRSC: ['security'] },
      priority: 30,
    },
    {
      id: 'demo-civil-defence',
      name: 'Civil Defence',
      roleTypes: { civil_defence: ['security'] },
      priority: 40,
    },
    {
      id: 'demo-hotline',
      name: 'National Emergency Hotline',
      roleTypes: { hotline: ['security', 'medical'] },
      priority: { hotline: 50 },
    },
    {
      id: 'demo-ambulance',
      name: 'Ambulance',
      roleTypes: { ambulance: ['medical'] },
      priority: 10,
    },
    {
      id: 'demo-hospital',
      name: 'Hospital',
      roleTypes: { hospital: ['medical'] },
      priority: 20,
    },
    {
      id: 'demo-fire-service',
      name: 'Fire Service',
      roleTypes: { fire_service: ['medical'] },
      priority: 60,
    },
  ];
  for (const agency of agencies) {
    await repository.createAgency({
      ...agency,
      state: env.DEMO_STATE || 'Lagos',
      lga: null,
    });
    const user = await repository.getAgencyUser(agency.id);
    if (!user) {
      await repository.createAgencyUser({
        id: randomUUID(),
        agencyId: agency.id,
        username: agency.id,
        passwordHash: hashPassword(env.DEMO_PASSWORD),
        totpSecret: env.DEMO_TOTP_SECRET,
        role: 'dispatcher',
      });
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Demo accounts cannot be seeded in production');
  }
  const pool = createDirectPostgresPool(getAlertApiDirectDatabaseUrl());
  try {
    await migrate(pool);
    await seedDemoData(pool);
  } finally {
    await pool.end();
  }
}
