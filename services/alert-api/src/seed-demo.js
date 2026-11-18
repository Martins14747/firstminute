import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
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
      name: 'Demo Police Dispatch',
      routes: [],
      roleTypes: { police: ['security'], LASTMA: ['security'], FRSC: ['security'] },
    },
    {
      id: 'demo-ambulance',
      name: 'Demo Ambulance Dispatch',
      routes: [],
      roleTypes: { ambulance: ['medical'] },
    },
    {
      id: 'demo-hospital',
      name: 'Demo Hospital Dispatch',
      routes: [],
      roleTypes: { hospital: ['medical'] },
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
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await migrate(pool);
    await seedDemoData(pool);
  } finally {
    await pool.end();
  }
}
