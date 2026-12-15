import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Readable } from 'node:stream';
import { build } from 'esbuild';
import {
  assertDistinctOrigins, assertHttpsUrl, assertStrongSecret,
} from '@firstminute/shared/server-security';

const ROOT = fileURLToPath(new URL('../public/', import.meta.url));
const loginAttempts = new Map();
const sessionLifetimeMs = 8 * 60 * 60_000;

function json(response, status, value, headers = {}) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(value));
}

async function bodyJson(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 16 * 1024) throw Object.assign(new Error('request too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
}

function rateLimited(request, username, now = Date.now()) {
  const key = `${request.socket.remoteAddress || 'unknown'}:${username}`;
  let entry = loginAttempts.get(key);
  if (!entry || entry.until <= now) {
    entry = { count: 0, until: now + 15 * 60_000 };
    loginAttempts.set(key, entry);
  }
  entry.count += 1;
  return entry.count > 5;
}

function sessionSignature(id, secret) {
  return createHmac('sha256', secret).update(id).digest('base64url');
}

function sessionCookie(id, secure, secret) {
  const name = secure ? '__Host-dashboard' : 'dashboard_session';
  return `${name}=${id}.${sessionSignature(id, secret)}; HttpOnly${secure ? '; Secure' : ''}; SameSite=Strict; Path=/; Max-Age=28800`;
}

function getSession(request, now, secret, sessions) {
  const value = request.headers.cookie || '';
  const match = /(?:^|;\s*)(?:__Host-dashboard|dashboard_session)=([A-Za-z0-9_-]{40,100})\.([A-Za-z0-9_-]{40,100})(?:;|$)/.exec(value);
  if (!match) return null;
  const [, id, signature] = match;
  const actual = Buffer.from(signature);
  const expected = Buffer.from(sessionSignature(id, secret));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const session = sessions.get(id);
  if (!session || session.expiresAt <= now) {
    sessions.delete(id);
    return null;
  }
  return { ...session, sessionId: id };
}

function assertDashboardProductionConfig(env) {
  if (env.NODE_ENV !== 'production') return;
  assertStrongSecret('DASHBOARD_SERVICE_KEY', env.DASHBOARD_SERVICE_KEY);
  assertStrongSecret('DASHBOARD_SESSION_SECRET', env.DASHBOARD_SESSION_SECRET);
  if (env.DASHBOARD_SERVICE_KEY === env.DASHBOARD_SESSION_SECRET) {
    throw new Error('DASHBOARD_SERVICE_KEY and DASHBOARD_SESSION_SECRET must be distinct');
  }
  assertHttpsUrl('ALERT_API_URL', env.ALERT_API_URL);
  const dashboardUrl = assertHttpsUrl('DASHBOARD_PUBLIC_URL', env.DASHBOARD_PUBLIC_URL);
  const userWebUrl = assertHttpsUrl('USER_WEB_PUBLIC_URL', env.USER_WEB_PUBLIC_URL);
  assertDistinctOrigins('DASHBOARD_PUBLIC_URL', dashboardUrl.href,
    'USER_WEB_PUBLIC_URL', userWebUrl.href);
  assertDistinctOrigins('ALERT_API_URL', env.ALERT_API_URL,
    'DASHBOARD_PUBLIC_URL', dashboardUrl.href);
  const allowedOrigins = (env.DASHBOARD_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim());
  if (!allowedOrigins.includes(dashboardUrl.origin)) {
    throw new Error('DASHBOARD_ALLOWED_ORIGINS must include DASHBOARD_PUBLIC_URL');
  }
  for (const origin of allowedOrigins.filter(Boolean)) assertHttpsUrl('DASHBOARD_ALLOWED_ORIGINS entry', origin);
}

export function createDashboardServer({
  env = process.env,
  fetchImpl = fetch,
  now = Date.now,
} = {}) {
  assertDashboardProductionConfig(env);
  const apiUrl = env.ALERT_API_URL || 'http://127.0.0.1:4000';
  const serviceKey = env.DASHBOARD_SERVICE_KEY || '';
  const prod = env.NODE_ENV === 'production';
  const liveKitUrl = env.LIVEKIT_URL ? new URL(env.LIVEKIT_URL) : null;
  if (liveKitUrl && liveKitUrl.protocol !== 'wss:') {
    throw new Error('LIVEKIT_URL must be a secure wss:// URL');
  }
  const liveKitOrigin = liveKitUrl?.origin || '';
  const liveKitHttpOrigin = liveKitUrl?.origin.replace(/^wss:/, 'https:') || '';
  const liveKitCloudOrigins = liveKitUrl?.hostname.endsWith('.livekit.cloud')
    ? 'https://*.livekit.cloud wss://*.livekit.cloud'
    : '';
  const sessionSecret = env.DASHBOARD_SESSION_SECRET || randomBytes(32).toString('base64url');
  const sessions = new Map();
  const allowedOrigins = new Set((env.DASHBOARD_ALLOWED_ORIGINS || 'http://localhost:3001')
    .split(',').map((item) => item.trim()).filter(Boolean));
  const activeStreams = new Set();
  let dashboardBundle;
  const server = createServer(async (request, response) => {
    response.setHeader('content-security-policy',
      `default-src 'self'; script-src 'self' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com; connect-src 'self' https://*.googleapis.com https://*.gstatic.com ${liveKitHttpOrigin} ${liveKitOrigin} ${liveKitCloudOrigins}; font-src 'self' https://fonts.gstatic.com; worker-src 'self' blob: https://maps.googleapis.com https://maps.gstatic.com; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'`);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
    response.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    const origin = request.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      json(response, 403, { error: 'origin_not_allowed' });
      return;
    }

    const url = new URL(request.url, 'http://dashboard.local');
    const nowValue = now();
    try {
      if (request.method === 'GET' && url.pathname === '/health') {
        json(response, 200, { status: 'ok' });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/') {
        response.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        });
        response.end(await readFile(path.join(ROOT, 'index.html')));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/dashboard.js') {
        response.writeHead(200, {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-store',
        });
        dashboardBundle ||= build({
          entryPoints: [path.join(ROOT, 'dashboard.js')],
          bundle: true,
          format: 'iife',
          platform: 'browser',
          target: ['es2020'],
          write: false,
        }).then((result) => result.outputFiles[0].text);
        response.end(await dashboardBundle);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/style.css') {
        response.writeHead(200, {
          'content-type': 'text/css; charset=utf-8',
          'cache-control': 'no-store',
        });
        response.end(await readFile(path.join(ROOT, 'style.css')));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/login') {
        const credentials = await bodyJson(request);
        if (typeof credentials.username !== 'string' || typeof credentials.password !== 'string'
            || typeof credentials.totp !== 'string') {
          json(response, 400, { error: 'invalid_login' });
          return;
        }
        if (rateLimited(request, credentials.username.trim().toLowerCase(), nowValue)) {
          json(response, 429, { error: 'rate_limited' }, { 'retry-after': '900' });
          return;
        }
        const upstream = await fetchImpl(new URL('/internal/agency/login', apiUrl), {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-service-key': serviceKey,
          },
          body: JSON.stringify(credentials),
        });
        const result = await upstream.json().catch(() => ({}));
        if (!upstream.ok || typeof result.token !== 'string' || !result.principal) {
          json(response, upstream.status === 429 ? 429 : 401, { error: 'invalid_credentials' });
          return;
        }
        const id = randomBytes(32).toString('base64url');
        sessions.set(id, {
          token: result.token,
          principal: result.principal,
          expiresAt: nowValue + sessionLifetimeMs,
        });
        json(response, 200, { principal: result.principal }, {
          'set-cookie': sessionCookie(id, prod, sessionSecret),
        });
        return;
      }

      const session = getSession(request, nowValue, sessionSecret, sessions);
      if (request.method === 'POST' && url.pathname === '/api/logout') {
        if (session) sessions.delete(session.sessionId);
        for (const stream of activeStreams) {
          if (stream.sessionId === session?.sessionId) stream.response.end();
        }
        json(response, 200, { loggedOut: true }, {
          'set-cookie': `${prod ? '__Host-dashboard' : 'dashboard_session'}=; HttpOnly${prod ? '; Secure' : ''}; SameSite=Strict; Path=/; Max-Age=0`,
        });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/session') {
        json(response, session ? 200 : 401, session
          ? { principal: session.principal }
          : { error: 'unauthenticated' });
        return;
      }
      if (!session) {
        json(response, 401, { error: 'unauthenticated' });
        return;
      }
      if (request.method === 'GET'
          && (url.pathname === '/api/platform/agencies'
            || url.pathname === '/api/platform/agency-users')) {
        if (session.principal.role !== 'superadmin') {
          json(response, 403, { error: 'forbidden' });
          return;
        }
        const apiPath = url.pathname.replace('/api/platform', '/v1/platform');
        const upstream = await fetchImpl(new URL(apiPath, apiUrl), {
          headers: { authorization: `Bearer ${session.token}` },
        });
        json(response, upstream.status, await upstream.json().catch(() => ({})));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/platform/agency-users') {
        if (session.principal.role !== 'superadmin') {
          json(response, 403, { error: 'forbidden' });
          return;
        }
        const upstream = await fetchImpl(new URL('/v1/platform/agency-users', apiUrl), {
          method: 'POST',
          headers: {
            authorization: `Bearer ${session.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(await bodyJson(request)),
        });
        json(response, upstream.status, await upstream.json().catch(() => ({})));
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/maps-config') {
        const apiKey = env.GOOGLE_MAPS_API_KEY?.trim();
        if (!apiKey) {
          json(response, 503, { error: 'maps_not_configured' });
          return;
        }
        json(response, 200, { apiKey });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/alerts') {
        const upstream = await fetchImpl(new URL('/v1/agency/alerts', apiUrl), {
          headers: { authorization: `Bearer ${session.token}` },
        });
        json(response, upstream.status, await upstream.json());
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/reports') {
        const upstream = await fetchImpl(new URL('/v1/agency/reports', apiUrl), {
          headers: { authorization: `Bearer ${session.token}` },
        });
        json(response, upstream.status, await upstream.json());
        return;
      }
      const auditMatch = /^\/api\/audit\/([A-Za-z0-9_-]{1,100})$/.exec(url.pathname);
      if (request.method === 'GET' && auditMatch) {
        const upstreamUrl = new URL('/v1/agency/audit', apiUrl);
        upstreamUrl.searchParams.set('alertId', auditMatch[1]);
        const upstream = await fetchImpl(upstreamUrl, {
          headers: { authorization: `Bearer ${session.token}` },
        });
        json(response, upstream.status, await upstream.json());
        return;
      }
      const mediaStatusMatch = /^\/api\/alerts\/([A-Za-z0-9_-]+)\/media-request$/.exec(url.pathname);
      if (request.method === 'GET' && mediaStatusMatch) {
        const upstream = await fetchImpl(
          new URL(`/v1/agency/alerts/${mediaStatusMatch[1]}/media-request`, apiUrl),
          { headers: { authorization: `Bearer ${session.token}` } },
        );
        json(response, upstream.status, await upstream.json());
        return;
      }
      const mediaSessionMatch = /^\/api\/alerts\/([A-Za-z0-9_-]+)\/media-session$/.exec(url.pathname);
      if (request.method === 'POST' && mediaSessionMatch) {
        const upstream = await fetchImpl(
          new URL(`/v1/agency/alerts/${mediaSessionMatch[1]}/media-session`, apiUrl),
          {
            method: 'POST',
            headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
            body: JSON.stringify(await bodyJson(request)),
          },
        );
        json(response, upstream.status, await upstream.json());
        return;
      }
      const mediaStopMatch = /^\/api\/alerts\/([A-Za-z0-9_-]+)\/media-request\/stop$/.exec(url.pathname);
      if (request.method === 'POST' && mediaStopMatch) {
        const upstream = await fetchImpl(
          new URL(`/v1/agency/alerts/${mediaStopMatch[1]}/media-request/stop`, apiUrl),
          {
            method: 'POST',
            headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
            body: JSON.stringify(await bodyJson(request)),
          },
        );
        json(response, upstream.status, await upstream.json());
        return;
      }
      if (request.method === 'GET' && url.pathname === '/api/events') {
        const upstream = await fetchImpl(new URL('/v1/agency/events', apiUrl), {
          headers: { authorization: `Bearer ${session.token}` },
        });
        if (!upstream.ok || !upstream.body) {
          json(response, upstream.status || 502, { error: 'events_unavailable' });
          return;
        }
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        const stream = { sessionId: session.sessionId, response };
        activeStreams.add(stream);
        const expiry = setTimeout(() => response.end(), Math.max(0, session.expiresAt - nowValue));
        response.on('close', () => {
          clearTimeout(expiry);
          activeStreams.delete(stream);
          upstream.body.cancel().catch(() => {});
        });
        Readable.fromWeb(upstream.body).pipe(response);
        return;
      }
      const alertMatch = /^\/api\/alerts\/([A-Za-z0-9_-]+)\/(accept|close|media-token)$/.exec(url.pathname);
      if (request.method === 'POST' && alertMatch) {
        const [, id, action] = alertMatch;
        const upstream = await fetchImpl(
          new URL(`/v1/agency/alerts/${id}/${action}`, apiUrl),
          {
            method: 'POST',
            headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
            body: JSON.stringify(action === 'close' ? await bodyJson(request) : {}),
          },
        );
        json(response, upstream.status, await upstream.json());
        return;
      }
      json(response, 404, { error: 'not_found' });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 502;
      json(response, status, { error: status === 502 ? 'upstream_unavailable' : error.message });
    }
  });
  return server;
}

const thisFile = fileURLToPath(import.meta.url);
if (process.argv[1] && thisFile === path.resolve(process.argv[1])) {
  const server = createDashboardServer();
  server.listen(Number(process.env.PORT || 3001), '0.0.0.0');
}
