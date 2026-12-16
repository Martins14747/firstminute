import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config.ts';
import {
  createSession, deleteOwnerData, getSessionByTokenHash, touchSession,
} from './db.ts';
import { sendJSON } from './http.ts';
import type { RequestWithAuth, HttpRequest, HttpResponse } from '../types/http.ts';
import type { Session } from '../types/domain.ts';

const COOKIE_NAME = 'firstminute_session';
const MAX_AGE_SECONDS = Math.floor(config.sessionTtlMs / 1000);

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function cookieValue(req: HttpRequest): string {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const cookie of cookies) {
    const separator = cookie.indexOf('=');
    if (separator < 0 || cookie.slice(0, separator).trim() !== COOKIE_NAME) continue;
    return cookie.slice(separator + 1).trim();
  }
  return '';
}

function setSessionCookie(req: HttpRequest, res: HttpResponse, token: string): void {
  const secure = process.env.NODE_ENV === 'production'
    || ('encrypted' in req.socket && Boolean(req.socket.encrypted))
    || config.publicOrigin.startsWith('https://');
  res.setHeader('Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly${secure ? '; Secure' : ''}; SameSite=Strict; Path=/; Max-Age=${MAX_AGE_SECONDS}`);
}

export function authenticateRequest(req: HttpRequest): Session | null {
  const token = cookieValue(req);
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const session = getSessionByTokenHash(tokenHash(token));
  if (!session) return null;
  const now = Date.now();
  const authenticated = session.lastSeenAt < now - 5 * 60 * 1000
    ? touchSession(session.id, now)
    : session;
  req.auth = authenticated;
  return authenticated;
}

export function createSessionRoute(req: HttpRequest, res: HttpResponse): void {
  const current = authenticateRequest(req);
  if (current) return sendJSON(res, 200, { status: 'active' });

  const token = randomBytes(32).toString('base64url');
  createSession(tokenHash(token));
  setSessionCookie(req, res, token);
  return sendJSON(res, 201, { status: 'created' });
}

export function deleteMyDataRoute(req: RequestWithAuth, res: HttpResponse): void {
  const deleted = deleteOwnerData(req.auth.ownerId);
  res.setHeader('Set-Cookie',
    `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`);
  return sendJSON(res, 200, { deleted });
}
