// Owner-scoped incident report CRUD.

import { config } from '../config.ts';
import { readJSON, sendJSON } from '../lib/http.ts';
import { EMERGENCIES } from '../data/emergencies.js';
import {
  listIncidents, getIncident, createIncident, updateIncident, deleteIncident,
} from '../lib/db.ts';
import { z } from 'zod';
import type { RequestWithAuth, HttpResponse, RouteParams } from '../types/http.ts';
import type { Incident } from '../types/domain.ts';

const CREATE_FIELDS = new Set([
  'type', 'severity', 'location', 'lat', 'lng', 'victims', 'description',
]);
const UPDATE_FIELDS = new Set([
  'severity', 'location', 'lat', 'lng', 'victims', 'description', 'status',
]);
const INCIDENT_TYPES = new Set([...EMERGENCIES.map((emergency) => emergency.id), 'other']);
const IncidentBodySchema = z.object({
  type: z.string().refine((value) => INCIDENT_TYPES.has(value), 'invalid type').optional(),
  severity: z.enum(['low', 'med', 'high'], { message: 'invalid severity' }).optional(),
  status: z.enum(['reported', 'in_progress', 'resolved', 'cancelled'], { message: 'invalid status' }).optional(),
  location: z.string().max(200, 'invalid location').optional(),
  description: z.string().max(2000, 'invalid description').optional(),
  lat: z.number().finite().min(-90, 'invalid latitude').max(90, 'invalid latitude').optional(),
  lng: z.number().finite().min(-180, 'invalid longitude').max(180, 'invalid longitude').optional(),
  victims: z.number().int().min(1, 'invalid victim count').max(100, 'invalid victim count').optional(),
}).strict();

function publicRecord(incident: Incident): Omit<Incident, 'ownerId'> {
  return {
    id: incident.id,
    createdAt: incident.createdAt,
    updatedAt: incident.updatedAt,
    type: incident.type,
    severity: incident.severity,
    location: incident.location,
    lat: incident.lat,
    lng: incident.lng,
    victims: incident.victims,
    description: incident.description,
    status: incident.status,
  };
}

function validateIncident(data: unknown, fields: Set<string>): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'JSON object required';
  if (Object.keys(data).some((key) => !fields.has(key))) return 'unsupported field';
  const validation = IncidentBodySchema.safeParse(data);
  return validation.success ? null : validation.error.issues[0]?.message || 'invalid request';
}

export function incidentsListRoute(req: RequestWithAuth, res: HttpResponse): void {
  const list = listIncidents(req.auth.ownerId).map(publicRecord);
  sendJSON(res, 200, { count: list.length, incidents: list });
}

export async function incidentsCreateRoute(req: RequestWithAuth, res: HttpResponse): Promise<void> {
  const body = await readJSON(req, config.maxJsonBytes);
  if (!body.ok) return sendJSON(res, body.status ?? 400, { error: body.error });
  const { data } = body;
  const validationError = validateIncident(data, CREATE_FIELDS);
  if (validationError) return sendJSON(res, 400, { error: validationError });
  const parsed = IncidentBodySchema.parse(data);
  const incident = createIncident(parsed, req.auth.ownerId);
  sendJSON(res, 201, { incident: publicRecord(incident) });
}

export function incidentDetailRoute(req: RequestWithAuth, res: HttpResponse, params: RouteParams): void {
  const incident = getIncident(params.id ?? '', req.auth.ownerId);
  if (!incident) return sendJSON(res, 404, { error: 'incident not found' });
  sendJSON(res, 200, { incident: publicRecord(incident) });
}

export async function incidentUpdateRoute(
  req: RequestWithAuth,
  res: HttpResponse,
  params: RouteParams,
): Promise<void> {
  const body = await readJSON(req, config.maxJsonBytes);
  if (!body.ok) return sendJSON(res, body.status ?? 400, { error: body.error });
  const { data } = body;
  const validationError = validateIncident(data, UPDATE_FIELDS);
  if (validationError) return sendJSON(res, 400, { error: validationError });
  const parsed = IncidentBodySchema.parse(data);
  const incident = updateIncident(params.id ?? '', parsed, req.auth.ownerId);
  if (!incident) return sendJSON(res, 404, { error: 'incident not found' });
  sendJSON(res, 200, { incident: publicRecord(incident) });
}

export function incidentDeleteRoute(req: RequestWithAuth, res: HttpResponse, params: RouteParams): void {
  const removed = deleteIncident(params.id ?? '', req.auth.ownerId);
  if (!removed) return sendJSON(res, 404, { error: 'incident not found' });
  sendJSON(res, 200, { deleted: true });
}
