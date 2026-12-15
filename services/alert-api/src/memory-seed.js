import { randomUUID } from 'node:crypto';
import { hashPassword } from './agency-auth.js';

const DEMO_AGENCIES = [
  { id: 'demo-police', name: 'Police', roleTypes: { police: ['security'] }, priority: 10 },
  { id: 'demo-lastma', name: 'LASTMA', roleTypes: { LASTMA: ['security'] }, priority: 20 },
  { id: 'demo-frsc', name: 'FRSC', roleTypes: { FRSC: ['security'] }, priority: 30 },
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
  { id: 'demo-ambulance', name: 'Ambulance', roleTypes: { ambulance: ['medical'] }, priority: 10 },
  { id: 'demo-hospital', name: 'Hospital', roleTypes: { hospital: ['medical'] }, priority: 20 },
  {
    id: 'demo-fire-service',
    name: 'Fire Service',
    roleTypes: { fire_service: ['medical'] },
    priority: 60,
  },
];

export async function seedMemoryDemoData(repository, env = process.env) {
  if (env.NODE_ENV !== 'development') {
    throw new Error('Memory demo accounts can only be seeded in development mode');
  }
  const passwordHash = hashPassword(env.DEMO_PASSWORD || 'DemoOnlyLocal2026');
  const totpSecret = env.DEMO_TOTP_SECRET || 'JBSWY3DPEHPK3PXP';
  const state = env.DEMO_STATE || 'Lagos';
  for (const agency of DEMO_AGENCIES) {
    await repository.createAgency({ ...agency, state, lga: null });
    if (!await repository.getAgencyUser(agency.id)) {
      await repository.createAgencyUser({
        id: randomUUID(),
        agencyId: agency.id,
        username: agency.id,
        passwordHash,
        totpSecret,
        role: 'dispatcher',
      });
    }
  }
}
