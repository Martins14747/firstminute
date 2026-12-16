// lib/db.js — JSON-file persistence for owner-scoped patient data.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { logger } from './logger.ts';
import { z } from 'zod';
import type {
  Incident, IncidentCreateRequest, IncidentUpdateRequest, Reminder, ReminderCreateRequest, Session,
} from '../types/domain.ts';

type LegacyRecord = Record<string, unknown> & { quarantinedAt?: number };

interface DatabaseState {
  incidents: Incident[];
  reminders: Reminder[];
  sessions: Session[];
  legacyIncidents: LegacyRecord[];
  legacyReminders: LegacyRecord[];
}

const IncidentSchema = z.object({
  id: z.string(),
  ownerId: z.string().min(1),
  createdAt: z.number().safe().int(),
  updatedAt: z.number().safe().int(),
  type: z.string(),
  severity: z.enum(['low', 'med', 'high']),
  location: z.string(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  victims: z.number().safe().int(),
  description: z.string(),
  status: z.enum(['reported', 'in_progress', 'resolved', 'cancelled']),
});
const ReminderSchema = z.object({
  id: z.string(),
  ownerId: z.string().min(1),
  createdAt: z.number().safe().int(),
  title: z.string(),
  emergencyType: z.string(),
  dueAt: z.number(),
  delivered: z.boolean(),
});
const SessionSchema = z.object({
  id: z.string(),
  ownerId: z.string(),
  tokenHash: z.string(),
  createdAt: z.number(),
  lastSeenAt: z.number(),
  expiresAt: z.number(),
});

const DB_DIR = config.dataDir;
const DB_FILE = path.join(DB_DIR, 'db.json');
let _state: DatabaseState = {
  incidents: [],
  reminders: [],
  sessions: [],
  legacyIncidents: [],
  legacyReminders: [],
};
let _loaded = false;
let _needsPersist = false;
let _invalidRecordCount = 0;
let _reporterFieldCount = 0;

function isRecord(item: unknown): item is Record<string, unknown> {
  return Boolean(item && typeof item === 'object' && !Array.isArray(item));
}

function asRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) {
    if (value !== undefined) {
      _invalidRecordCount++;
      _needsPersist = true;
    }
    return [];
  }
  const records = value.filter(isRecord);
  if (records.length !== value.length) {
    _invalidRecordCount += value.length - records.length;
    _needsPersist = true;
  }
  return records;
}

function quarantine(record: Record<string, unknown>, now: number): LegacyRecord {
  if ((typeof record.createdAt === 'number' && Number.isSafeInteger(record.createdAt))
      || (typeof record.quarantinedAt === 'number' && Number.isSafeInteger(record.quarantinedAt))) {
    return record;
  }
  _needsPersist = true;
  return { ...record, quarantinedAt: now };
}

function requireOwner(ownerId: string): string {
  if (typeof ownerId !== 'string' || !ownerId) throw new TypeError('owner id required');
  return ownerId;
}

function load(): void {
  if (_loaded) return;
  fs.mkdirSync(DB_DIR, { recursive: true });
  if (fs.existsSync(DB_FILE)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      if (!isRecord(parsed)) throw new Error('invalid database shape');
      const now = Date.now();
      const rawIncidents = asRecords(parsed.incidents);
      const rawReminders = asRecords(parsed.reminders);
      const rawLegacyIncidents = asRecords(parsed.legacyIncidents);
      const rawLegacyReminders = asRecords(parsed.legacyReminders);
      const incidentResults = rawIncidents.map((item) => {
        const result = IncidentSchema.safeParse(item);
        if (result.success) {
          if ('reporterName' in item) _reporterFieldCount++;
          if ('reporterPhone' in item) _reporterFieldCount++;
          if ('reporterName' in item || 'reporterPhone' in item) _needsPersist = true;
        }
        return result;
      });
      const incidents = incidentResults.flatMap((result) => result.success ? [result.data] : []);
      const reminderResults = rawReminders.map((item) => ReminderSchema.safeParse(item));
      const reminders = reminderResults.flatMap((result) => result.success ? [result.data] : []);
      const legacyIncidents = rawLegacyIncidents.map((item) => quarantine(item, now));
      const legacyReminders = rawLegacyReminders.map((item) => quarantine(item, now));
      for (let index = 0; index < rawIncidents.length; index++) {
        if (!incidentResults[index]?.success) {
          legacyIncidents.push(quarantine(rawIncidents[index]!, now));
        }
      }
      for (let index = 0; index < rawReminders.length; index++) {
        if (!reminderResults[index]?.success) {
          legacyReminders.push(quarantine(rawReminders[index]!, now));
        }
      }
      if (incidents.length !== rawIncidents.length || reminders.length !== rawReminders.length
          || legacyIncidents.length !== rawLegacyIncidents.length
          || legacyReminders.length !== rawLegacyReminders.length) {
        _needsPersist = true;
      }
      _state = {
        incidents,
        reminders,
        sessions: asRecords(parsed.sessions).flatMap((item) => {
          const result = SessionSchema.safeParse(item);
          return result.success ? [result.data] : [];
        }),
        legacyIncidents,
        legacyReminders,
      };
    } catch {
      logger.error('db load failed');
      throw new Error('database unavailable');
    }
  }
  _loaded = true;
  logger.info('db loaded', {
    incidents: _state.incidents.length,
    reminders: _state.reminders.length,
    sessions: _state.sessions.length,
  });
}

function persist(): void {
  const tmp = DB_FILE + '.tmp';
  try {
    fs.mkdirSync(DB_DIR, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(_state, null, 2), { mode: 0o600 });
    if (fs.existsSync(DB_FILE)) {
      try {
        fs.renameSync(tmp, DB_FILE);
      } catch {
        fs.copyFileSync(tmp, DB_FILE);
        fs.unlinkSync(tmp);
      }
    } else {
      fs.renameSync(tmp, DB_FILE);
    }
    fs.chmodSync(DB_FILE, 0o600);
  } catch {
    logger.error('db persist failed');
    throw new Error('database unavailable');
  }
}

export function verifyDatabaseStorage(): void {
  fs.mkdirSync(DB_DIR, { recursive: true, mode: 0o700 });
  fs.accessSync(DB_DIR, fs.constants.W_OK);
  const probe = path.join(DB_DIR, `.health-${process.pid}-${randomUUID()}.tmp`);
  fs.writeFileSync(probe, 'ok', { flag: 'wx', mode: 0o600 });
  try {
    fs.renameSync(probe, probe + '.check');
  } finally {
    try {
      fs.unlinkSync(probe);
      fs.unlinkSync(probe + '.check');
    } catch {}
  }
}

function ownRecord(record: { ownerId: string }, ownerId: string): boolean {
  return record.ownerId === ownerId;
}

export function listIncidents(ownerId: string): Incident[] {
  requireOwner(ownerId);
  load();
  return _state.incidents.filter((incident) => ownRecord(incident, ownerId))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function getIncident(id: string, ownerId: string): Incident | null {
  requireOwner(ownerId);
  load();
  return _state.incidents.find((incident) => incident.id === id && ownRecord(incident, ownerId)) || null;
}

export function createIncident(data: IncidentCreateRequest, ownerId: string): Incident {
  requireOwner(ownerId);
  load();
  const now = Date.now();
  const incident: Incident = {
    id: randomUUID(),
    ownerId,
    createdAt: now,
    updatedAt: now,
    type: String(data.type || 'other').slice(0, 50),
    severity: data.severity && ['low', 'med', 'high'].includes(data.severity) ? data.severity : 'med',
    location: String(data.location || '').slice(0, 200),
    lat: typeof data.lat === 'number' ? data.lat : null,
    lng: typeof data.lng === 'number' ? data.lng : null,
    victims: Math.max(1, parseInt(String(data.victims), 10) || 1),
    description: String(data.description || '').slice(0, 2000),
    status: 'reported',
  };
  _state.incidents.push(incident);
  persist();
  logger.info('incident created');
  return incident;
}

export function updateIncident(id: string, patch: IncidentUpdateRequest, ownerId: string): Incident | null {
  requireOwner(ownerId);
  load();
  const incident = _state.incidents.find((item) => item.id === id && ownRecord(item, ownerId));
  if (!incident) return null;
  if (patch.severity !== undefined) incident.severity = patch.severity;
  if (patch.location !== undefined) incident.location = patch.location;
  if (patch.description !== undefined) incident.description = patch.description;
  if (patch.status !== undefined) incident.status = patch.status;
  if (patch.victims !== undefined) incident.victims = patch.victims;
  if (patch.lat !== undefined) incident.lat = patch.lat;
  if (patch.lng !== undefined) incident.lng = patch.lng;
  incident.updatedAt = Date.now();
  persist();
  return incident;
}

export function deleteIncident(id: string, ownerId: string): boolean {
  requireOwner(ownerId);
  load();
  const index = _state.incidents.findIndex((item) => item.id === id && ownRecord(item, ownerId));
  if (index === -1) return false;
  _state.incidents.splice(index, 1);
  persist();
  logger.info('patient data deleted', { incidents: 1 });
  return true;
}

export function listReminders(ownerId: string): Reminder[] {
  requireOwner(ownerId);
  load();
  return _state.reminders.filter((reminder) => ownRecord(reminder, ownerId))
    .sort((a, b) => a.dueAt - b.dueAt);
}

export function createReminder(data: ReminderCreateRequest, ownerId: string): Reminder {
  requireOwner(ownerId);
  load();
  const reminder: Reminder = {
    id: randomUUID(),
    ownerId,
    createdAt: Date.now(),
    title: String(data.title || 'Follow-up reminder').slice(0, 200),
    emergencyType: String(data.emergencyType || '').slice(0, 50),
    dueAt: typeof data.dueAt === 'number' ? data.dueAt : Date.now() + 24 * 3600 * 1000,
    delivered: false,
  };
  _state.reminders.push(reminder);
  persist();
  return reminder;
}

export function getReminder(id: string, ownerId: string): Reminder | null {
  requireOwner(ownerId);
  load();
  return _state.reminders.find((item) => item.id === id && ownRecord(item, ownerId)) || null;
}

export function deleteReminder(id: string, ownerId: string): boolean {
  requireOwner(ownerId);
  load();
  const index = _state.reminders.findIndex((item) => item.id === id && ownRecord(item, ownerId));
  if (index === -1) return false;
  _state.reminders.splice(index, 1);
  persist();
  logger.info('patient data deleted', { reminders: 1 });
  return true;
}

export function markReminderDelivered(id: string, ownerId: string): Reminder | null {
  requireOwner(ownerId);
  load();
  const reminder = _state.reminders.find((item) => item.id === id && ownRecord(item, ownerId));
  if (!reminder) return null;
  reminder.delivered = true;
  persist();
  return reminder;
}

export function createSession(tokenHash: string, now = Date.now()): Session {
  load();
  const session: Session = {
    id: randomUUID(),
    ownerId: randomUUID(),
    tokenHash,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + config.sessionTtlMs,
  };
  _state.sessions.push(session);
  persist();
  return session;
}

export function getSessionByTokenHash(tokenHash: string, now = Date.now()): Session | null {
  load();
  const session = _state.sessions.find((item) => item.tokenHash === tokenHash);
  return session && session.expiresAt > now ? session : null;
}

export function touchSession(id: string, now = Date.now()): Session | null {
  load();
  const session = _state.sessions.find((item) => item.id === id && item.expiresAt > now);
  if (!session) return null;
  session.lastSeenAt = now;
  session.expiresAt = now + config.sessionTtlMs;
  persist();
  return session;
}

export function deleteOwnerData(ownerId: string): { incidents: number; reminders: number; sessions: number } {
  requireOwner(ownerId);
  load();
  const incidentsBefore = _state.incidents.length;
  const remindersBefore = _state.reminders.length;
  const sessionsBefore = _state.sessions.length;
  _state.incidents = _state.incidents.filter((item) => !ownRecord(item, ownerId));
  _state.reminders = _state.reminders.filter((item) => !ownRecord(item, ownerId));
  _state.sessions = _state.sessions.filter((item) => item.ownerId !== ownerId);
  const deleted = {
    incidents: incidentsBefore - _state.incidents.length,
    reminders: remindersBefore - _state.reminders.length,
    sessions: sessionsBefore - _state.sessions.length,
  };
  persist();
  logger.info('patient data deleted', deleted);
  return deleted;
}

export function pruneExpiredData(now = Date.now()) {
  load();
  const incidentCutoff = now - config.incidentRetentionMs;
  const reminderCutoff = now - config.reminderRetentionMs;
  const before = {
    incidents: _state.incidents.length,
    reminders: _state.reminders.length,
    sessions: _state.sessions.length,
    legacyIncidents: _state.legacyIncidents.length,
    legacyReminders: _state.legacyReminders.length,
  };
  let migrated = _needsPersist;
  let reporterFields = _reporterFieldCount;
  _reporterFieldCount = 0;
  const removeReporterFields = (item: Record<string, unknown>): Record<string, unknown> => {
    const hasReporterName = 'reporterName' in item;
    const hasReporterPhone = 'reporterPhone' in item;
    if (!hasReporterName && !hasReporterPhone) return item;
    const clean = { ...item };
    if (hasReporterName) {
      delete clean.reporterName;
      reporterFields++;
    }
    if (hasReporterPhone) {
      delete clean.reporterPhone;
      reporterFields++;
    }
    migrated = true;
    return clean;
  };
  _state.incidents = _state.incidents.filter((item) => item.ownerId.length > 0
      && Number.isSafeInteger(item.createdAt)
      && item.createdAt >= incidentCutoff);
  _state.reminders = _state.reminders.filter((item) => item.ownerId.length > 0
    && Number.isSafeInteger(item.createdAt)
    && item.createdAt >= reminderCutoff);
  _state.legacyIncidents = _state.legacyIncidents.map(removeReporterFields)
    .filter((item) => {
      const createdAt = Number.isSafeInteger(item.createdAt)
        ? item.createdAt
        : item.quarantinedAt;
      return typeof createdAt === 'number' && Number.isSafeInteger(createdAt) && createdAt >= incidentCutoff;
    });
  _state.legacyReminders = _state.legacyReminders.map(removeReporterFields)
    .filter((item) => {
      const createdAt = Number.isSafeInteger(item.createdAt)
        ? item.createdAt
        : item.quarantinedAt;
      return typeof createdAt === 'number' && Number.isSafeInteger(createdAt) && createdAt >= reminderCutoff;
    });
  _state.sessions = _state.sessions.filter((item) => typeof item.ownerId === 'string'
    && typeof item.tokenHash === 'string'
    && /^[a-f0-9]{64}$/.test(item.tokenHash)
    && item.expiresAt > now);
  const deleted = {
    incidents: before.incidents - _state.incidents.length,
    reminders: before.reminders - _state.reminders.length,
    sessions: before.sessions - _state.sessions.length,
    legacyIncidents: before.legacyIncidents - _state.legacyIncidents.length,
    legacyReminders: before.legacyReminders - _state.legacyReminders.length,
    reporterFields,
    invalidRecords: _invalidRecordCount,
  };
  if (migrated || Object.values(deleted).some(Boolean)) persist();
  _needsPersist = false;
  _invalidRecordCount = 0;
  _reporterFieldCount = 0;
  return deleted;
}

export function _reset({ preserveFile = false }: { preserveFile?: boolean } = {}): void {
  _state = {
    incidents: [],
    reminders: [],
    sessions: [],
    legacyIncidents: [],
    legacyReminders: [],
  };
  _loaded = false;
  _needsPersist = false;
  _invalidRecordCount = 0;
  if (!preserveFile) {
    try { fs.unlinkSync(DB_FILE); } catch {}
    try { fs.unlinkSync(DB_FILE + '.tmp'); } catch {}
  }
}
