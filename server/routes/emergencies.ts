// Emergency metadata and publication-gated first-aid protocols.

import { sendJSON } from '../lib/http.ts';
import { includeDraftProtocols } from '../config.ts';
import { EMERGENCIES, getEmergency, searchEmergencies } from '../data/emergencies.js';
import { ProtocolEngine } from '../docjr/src/protocol_engine.ts';
import type { HttpRequest, HttpResponse, RouteParams, RouteQuery } from '../types/http.ts';
import type { Protocol } from '../types/domain.ts';
const protocolEngine = new ProtocolEngine(process.env.FIRSTMINUTE_EMERGENCY_PROTOCOLS_DIR);

const PROTOCOL_CATEGORY_BY_EMERGENCY: Record<string, string> = {
  cpr: 'cpr_cardiac_arrest',
  bleeding: 'severe_bleeding',
  burns: 'burns_scalds',
  head: 'head_injuries_falls',
  fracture: 'fractures_dislocations',
  poisoning: 'poisoning',
  allergy: 'severe_allergic_reactions',
  snake: 'snake_scorpion_bites_stings',
  scorpion: 'snake_scorpion_bites_stings',
  choking: 'choking',
  seizure: 'seizures',
};

const NO_PROTOCOL_STATUS = {
  status: 'not_available',
  reviewer: null,
  review_date: null,
};

function findProtocol(emergencyId: string): Protocol | null {
  const category = PROTOCOL_CATEGORY_BY_EMERGENCY[emergencyId];
  return category ? protocolEngine.getByCategory(category) : null;
}

function publicEmergencyMetadata(emergency: (typeof EMERGENCIES)[number]) {
  const protocol = findProtocol(emergency.id);
  const retrievable = protocol && protocolEngine.getRetrievable(protocol.protocol_id, {
    includeDraft: includeDraftProtocols,
  });
  return {
    id: emergency.id,
    icon: emergency.icon,
    name: emergency.name,
    sev: emergency.sev,
    cls: emergency.cls,
    tags: emergency.tags,
    publication_status: protocol?.publication_status || NO_PROTOCOL_STATUS,
    guidance_available: Boolean(retrievable),
  };
}

function emergencyGuidance(protocol: Protocol) {
  return {
    protocol_id: protocol.protocol_id,
    title: protocol.title,
    description: protocol.description,
    version: protocol.version,
    immediate_safety_warnings: protocol.immediate_safety_warnings,
    ordered_instructions: protocol.ordered_instructions,
    actions_to_avoid: protocol.actions_to_avoid,
    approved_alternatives: protocol.approved_alternatives,
    follow_up_requirements: protocol.follow_up_requirements,
    source_references: protocol.source_references,
    age_specific_pathways: protocol.age_specific_pathways || {},
  };
}

function escalation(withheld: boolean) {
  return {
    message: withheld
      ? 'This guide has not been approved for use yet. Call 112 now or go to the nearest hospital. I’m here with you; stay with the person if it is safe.'
      : 'If this may be an emergency, call 112 now or go to the nearest hospital. I’m here with you; stay with the person if it is safe.',
    actions: [
      { label: 'Call 112 now', href: 'tel:112' },
      { label: 'Find nearest hospital', screen: 'hospitals' },
    ],
  };
}

export function emergenciesListRoute(
  _req: HttpRequest,
  res: HttpResponse,
  _params: RouteParams,
  query: RouteQuery,
): void {
  if (Object.keys(query || {}).some((key) => key !== 'q')
      || (query?.q !== undefined && (typeof query.q !== 'string' || query.q.length > 120))) {
    return sendJSON(res, 400, { error: 'invalid search query' });
  }
  const q = typeof query.q === 'string' ? query.q : '';
  const matches = q ? searchEmergencies(q) : EMERGENCIES;
  const emergencies = matches.map(publicEmergencyMetadata);
  sendJSON(res, 200, { count: emergencies.length, emergencies });
}

export function emergencyDetailRoute(_req: HttpRequest, res: HttpResponse, params: RouteParams): void {
  const emergency = getEmergency(params.id ?? '');
  if (!emergency) return sendJSON(res, 404, { error: 'unknown emergency' });

  const protocol = findProtocol(emergency.id);
  const retrievable = protocol && protocolEngine.getRetrievable(protocol.protocol_id, {
    includeDraft: includeDraftProtocols,
  });
  const guidance = retrievable ? emergencyGuidance(retrievable) : null;
  sendJSON(res, 200, {
    ...publicEmergencyMetadata(emergency),
    guidance,
    escalation: escalation(!guidance),
  });
}
