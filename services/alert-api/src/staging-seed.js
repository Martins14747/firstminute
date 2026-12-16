const STAGING_AGENCIES = [
  { id: 'staging-police', name: 'Demo Police', roleTypes: { police: ['security'] }, priority: 10 },
  { id: 'staging-traffic', name: 'Demo Traffic Agency', roleTypes: { traffic: ['security'] }, priority: 20 },
  { id: 'staging-road-safety', name: 'Demo Road Safety Agency', roleTypes: { road_safety: ['security'] }, priority: 30 },
  { id: 'staging-civil-defence', name: 'Demo Civil Defence', roleTypes: { civil_defence: ['security'] }, priority: 40 },
  { id: 'staging-hotline', name: 'Demo Emergency Hotline', roleTypes: { hotline: ['security', 'medical'] }, priority: 50 },
  { id: 'staging-ambulance', name: 'Demo Ambulance', roleTypes: { ambulance: ['medical'] }, priority: 10 },
  { id: 'staging-hospital', name: 'Demo Hospital', roleTypes: { hospital: ['medical'] }, priority: 20 },
  { id: 'staging-fire', name: 'Demo Fire Service', roleTypes: { fire_service: ['medical'] }, priority: 60 },
];

export async function seedStagingAgencies(repository) {
  const existing = await repository.listAgencies();
  if (existing.length) return false;
  for (const agency of STAGING_AGENCIES) {
    await repository.createAgency({ ...agency, state: 'Lagos', lga: null });
  }
  return true;
}
