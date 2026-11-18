// Owner-scoped follow-up reminder CRUD.

import { config } from '../config.ts';
import { readJSON, sendJSON } from '../lib/http.ts';
import { EMERGENCIES } from '../data/emergencies.js';
import {
  listReminders, getReminder, createReminder, deleteReminder, markReminderDelivered,
} from '../lib/db.ts';
import { z } from 'zod';
import type { RequestWithAuth, HttpResponse, RouteParams } from '../types/http.ts';
import type { Reminder } from '../types/domain.ts';

const ReminderBodySchema = z.object({
  title: z.string().max(200, 'invalid title').optional(),
  emergencyType: z.string().refine((value) => value === ''
    || EMERGENCIES.some((item) => item.id === value), 'invalid emergency type').optional(),
  dueAt: z.number().safe().int().refine((value) => (
    value >= Date.now() - 24 * 60 * 60 * 1000
      && value <= Date.now() + 365 * 24 * 60 * 60 * 1000
  ), 'invalid due date').optional(),
}).strict();

function publicRecord(reminder: Reminder): Omit<Reminder, 'ownerId'> {
  return {
    id: reminder.id,
    createdAt: reminder.createdAt,
    title: reminder.title,
    emergencyType: reminder.emergencyType,
    dueAt: reminder.dueAt,
    delivered: reminder.delivered,
  };
}

function validateReminder(data: unknown): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'JSON object required';
  const validation = ReminderBodySchema.safeParse(data);
  if (validation.success) return null;
  if (validation.error.issues[0]?.code === 'unrecognized_keys') return 'unsupported field';
  return validation.error.issues[0]?.message || 'invalid request';
}

export function remindersListRoute(req: RequestWithAuth, res: HttpResponse): void {
  const list = listReminders(req.auth.ownerId).map(publicRecord);
  sendJSON(res, 200, { count: list.length, reminders: list });
}

export async function remindersCreateRoute(req: RequestWithAuth, res: HttpResponse): Promise<void> {
  const body = await readJSON(req, config.maxJsonBytes);
  if (!body.ok) return sendJSON(res, body.status ?? 400, { error: body.error });
  const { data } = body;
  const validationError = validateReminder(data);
  if (validationError) return sendJSON(res, 400, { error: validationError });
  const parsed = ReminderBodySchema.parse(data);
  const reminder = createReminder(parsed, req.auth.ownerId);
  sendJSON(res, 201, { reminder: publicRecord(reminder) });
}

export function reminderDetailRoute(req: RequestWithAuth, res: HttpResponse, params: RouteParams): void {
  const reminder = getReminder(params.id ?? '', req.auth.ownerId);
  if (!reminder) return sendJSON(res, 404, { error: 'reminder not found' });
  sendJSON(res, 200, { reminder: publicRecord(reminder) });
}

export function reminderDeleteRoute(req: RequestWithAuth, res: HttpResponse, params: RouteParams): void {
  const removed = deleteReminder(params.id ?? '', req.auth.ownerId);
  if (!removed) return sendJSON(res, 404, { error: 'reminder not found' });
  sendJSON(res, 200, { deleted: true });
}

export async function reminderDeliveredRoute(
  req: RequestWithAuth,
  res: HttpResponse,
  params: RouteParams,
): Promise<void> {
  const body = await readJSON(req, config.maxJsonBytes);
  if (!body.ok) return sendJSON(res, body.status ?? 400, { error: body.error });
  const { data } = body;
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length) {
    return sendJSON(res, 400, { error: 'empty JSON object required' });
  }
  const reminder = markReminderDelivered(params.id ?? '', req.auth.ownerId);
  if (!reminder) return sendJSON(res, 404, { error: 'reminder not found' });
  sendJSON(res, 200, { reminder: publicRecord(reminder) });
}
