// server.js — FirstMinute backend entry point.
// Wires the Router with all API routes and the static frontend.
//
// Run:  node server/server.js
// Then: http://localhost:8787/firstminute.html
//
// Env:  PORT (8787)  HOST (0.0.0.0)  LOG_LEVEL (info)  LOG_FILE (optional)

import './loadEnv.ts';
import http from 'node:http';
import { parse as parseQueryString } from 'node:querystring';
import { randomBytes } from 'node:crypto';
import { config } from './config.ts';
import { Router } from './lib/router.ts';
import { logger, requestLog } from './lib/logger.ts';
import { readBody, sendJSON } from './lib/http.ts';
import { RateLimiter } from './lib/rateLimiter.ts';
import { getClientIp } from './lib/clientIp.ts';
import { authenticateRequest, createSessionRoute, deleteMyDataRoute } from './lib/auth.ts';
import { pruneExpiredData, verifyDatabaseStorage } from './lib/db.ts';
import { readyCount, allVideoIds } from './lib/videoStore.js';

// Route handlers
import { doctorRoute } from './routes/doctor.ts';
import { analyzeRoute } from './routes/analyze.ts';
import {
  videoListRoute, videoStatusRoute, videoStartRoute, videoStreamRoute,
} from './routes/video.ts';
import { emergenciesListRoute, emergencyDetailRoute } from './routes/emergencies.ts';
import {
  hospitalsListRoute, hospitalStatesRoute, hospitalDetailRoute,
} from './routes/hospitals.ts';
import {
  incidentsListRoute, incidentsCreateRoute,
  incidentDetailRoute, incidentUpdateRoute, incidentDeleteRoute,
} from './routes/incidents.ts';
import {
  remindersListRoute, remindersCreateRoute,
  reminderDetailRoute, reminderDeleteRoute, reminderDeliveredRoute,
} from './routes/reminders.ts';
import { healthRoute, statsRoute } from './routes/health.ts';
import { staticRoute } from './routes/static.ts';

const router = new Router();

// ---- Anonymous browser session and owner data deletion ----
router.post('/api/auth/session', createSessionRoute);
router.del('/api/me', deleteMyDataRoute);
// ---- Health & stats ----
router.get('/api/health', healthRoute);
router.get('/api/health/stats', statsRoute);

// ---- Doctor (LLM) & Analyze (VLM) ----
router.post('/api/doctor', doctorRoute);
router.post('/api/analyze', analyzeRoute);

// ---- Video walkthroughs ----
router.get('/api/videos', videoListRoute);
router.get('/api/video-status/:id', videoStatusRoute);
router.get('/api/video/:id', videoStatusRoute);
router.post('/api/video/:id', videoStartRoute);
router.get('/videos/:id.mp4', videoStreamRoute);
router.get('/download/videos/:id.mp4', videoStreamRoute);

// ---- Emergencies ----
router.get('/api/emergencies', emergenciesListRoute);
router.get('/api/emergencies/:id', emergencyDetailRoute);

// ---- Hospitals ----
router.get('/api/hospitals', hospitalsListRoute);
router.get('/api/hospitals/states', hospitalStatesRoute);
router.get('/api/hospitals/:id', hospitalDetailRoute);

// ---- Incidents ----
router.get('/api/incidents', incidentsListRoute);
router.post('/api/incidents', incidentsCreateRoute);
router.get('/api/incidents/:id', incidentDetailRoute);
router.put('/api/incidents/:id', incidentUpdateRoute);
router.del('/api/incidents/:id', incidentDeleteRoute);

// ---- Reminders ----
router.get('/api/reminders', remindersListRoute);
router.post('/api/reminders', remindersCreateRoute);
router.get('/api/reminders/:id', reminderDetailRoute);
router.del('/api/reminders/:id', reminderDeleteRoute);
router.post('/api/reminders/:id/delivered', reminderDeliveredRoute);

// ---- Static frontend (catch-all GET) ----
// Mounted last so it never shadows an API route. The '/*' pattern is a
// catch-all wildcard that matches any GET path no API route claimed.
router.get('/*', (req, res, params, query, pathname) => staticRoute(req, res, params, query, pathname));

// ---- HTTP server ----
if (process.env.NODE_ENV === 'production' && !config.publicOrigin) {
  throw new Error('FIRSTMINUTE_PUBLIC_ORIGIN must be set in production');
}
if (config.publicOrigin) {
  const parsedOrigin = new URL(config.publicOrigin);
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsedOrigin.hostname);
  if (parsedOrigin.origin !== config.publicOrigin
      || (process.env.NODE_ENV === 'production'
        && (parsedOrigin.protocol !== 'https:' || isLoopback))) {
    throw new Error('FIRSTMINUTE_PUBLIC_ORIGIN must be a canonical origin and use HTTPS in production');
  }
}
if (process.env.NODE_ENV === 'production' && config.userWebUrl) {
  const sosUrl = new URL(config.userWebUrl);
  if (sosUrl.protocol !== 'https:' || !sosUrl.hostname
      || sosUrl.origin !== config.userWebUrl
      || ['localhost', '127.0.0.1', '[::1]'].includes(sosUrl.hostname)) {
    throw new Error('USER_WEB_URL must be a canonical HTTPS origin in production');
  }
}

function expectedOrigin(req) {
  if (config.publicOrigin) return new URL(config.publicOrigin).origin;
  const protocol = req.socket.encrypted ? 'https' : 'http';
  return `${protocol}://${req.headers.host || 'localhost'}`;
}

function isAllowedOrigin(origin, expected) {
  if (origin === expected) return true;
  if (process.env.NODE_ENV === 'production' || !origin) return false;
  try {
    const candidate = new URL(origin);
    const expectedUrl = new URL(expected);
    const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
    return candidate.origin === origin
      && candidate.protocol === expectedUrl.protocol
      && candidate.port === expectedUrl.port
      && loopbackHosts.has(candidate.hostname)
      && loopbackHosts.has(expectedUrl.hostname);
  } catch {
    return false;
  }
}

function setSecurityHeaders(req, res) {
  const nonce = randomBytes(18).toString('base64url');
  res.cspNonce = nonce;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=(self)');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.socket.encrypted || config.publicOrigin.startsWith('https://')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  }
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://unpkg.com`,
    "style-src 'self' 'unsafe-inline' https://unpkg.com",
    "img-src 'self' data: blob: https://tiles.openfreemap.org",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self' https://tiles.openfreemap.org",
    "worker-src 'self' blob: https://unpkg.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '));
}

const rateLimiter = new RateLimiter({ windowMs: config.rateLimits.general.windowMs });
setInterval(() => rateLimiter.prune(), config.rateLimits.general.windowMs).unref();

function isPublicRateLimitExempt(pathname) {
  return pathname === '/api/health'
    || pathname.startsWith('/api/health/')
    || pathname === '/api/hospitals'
    || pathname.startsWith('/api/hospitals/')
    || pathname === '/api/emergencies'
    || pathname.startsWith('/api/emergencies/');
}

const server = http.createServer(async (req, res) => {
  const t0 = Date.now();
  setSecurityHeaders(req, res);
  let pathname = '/';
  try {
    const parsed = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    pathname = decodeURIComponent(parsed.pathname);
    const query = parseQueryString(parsed.search.slice(1));
    const isApi = pathname.startsWith('/api/');
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
    const origin = req.headers.origin;
    const expected = expectedOrigin(req);
    const originAllowed = isAllowedOrigin(origin, expected);

    if (isApi && origin) {
      if (!originAllowed) {
        req.resume();
        return sendJSON(res, 403, { error: 'origin not allowed' });
      }
      res.corsOrigin = origin;
    }

    if (isApi && isMutation
        && (req.headers.cookie || pathname === '/api/auth/session')
        && !originAllowed) {
      req.resume();
      return sendJSON(res, 403, { error: 'same-origin request required' });
    }

    if (isApi && !isPublicRateLimitExempt(pathname)) {
      const scope = pathname === '/api/doctor' ? 'doctor'
        : pathname === '/api/analyze' ? 'analyze'
          : 'general';
      const { limit } = config.rateLimits[scope];
      const ip = getClientIp(req, config.trustedProxies);
      const rate = rateLimiter.consume(ip, scope, limit);
      if (!rate.allowed) {
        req.resume();
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil(rate.retryAfterMs / 1000))));
        return sendJSON(res, 429, { error: 'too many requests' });
      }

      const maxBodyBytes = pathname === '/api/analyze'
        ? config.maxImageRequestBytes
        : config.maxJsonBytes;
      const contentLength = Number(req.headers['content-length'] || 0);
      if (isMutation && contentLength > maxBodyBytes) {
        req.resume();
        return sendJSON(res, 413, { error: 'body too large' });
      }
      const acceptsBody = pathname === '/api/doctor'
        || pathname === '/api/analyze'
        || (req.method === 'POST' && (pathname === '/api/incidents' || pathname === '/api/reminders'
          || /^\/api\/reminders\/[A-Za-z0-9_-]+\/delivered$/.test(pathname)
          || /^\/api\/video\/[A-Za-z0-9_-]+$/.test(pathname)))
        || (req.method === 'PUT' && /^\/api\/incidents\/[A-Za-z0-9_-]+$/.test(pathname));
      const hasBody = contentLength > 0 || Boolean(req.headers['transfer-encoding']);
      if (req.method === 'POST' && /^\/api\/video\/[A-Za-z0-9_-]+$/.test(pathname) && hasBody) {
        try {
          const body = await readBody(req, config.maxJsonBytes);
          if (body.length) {
            if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
              return sendJSON(res, 415, { error: 'application/json required' });
            }
            const parsedBody = JSON.parse(body.toString('utf8'));
            if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)
                || Object.keys(parsedBody).length) {
              return sendJSON(res, 400, { error: 'empty JSON object required' });
            }
          }
        } catch {
          return sendJSON(res, 400, { error: 'invalid request body' });
        }
      }
      if (isApi && isMutation && !acceptsBody && hasBody) {
        try {
          const body = await readBody(req, config.maxJsonBytes);
          if (body.length) return sendJSON(res, 400, { error: 'request body not allowed' });
        } catch {
          return sendJSON(res, 413, { error: 'body too large' });
        }
      }

      const needsAuth = pathname.startsWith('/api/incidents')
        || pathname.startsWith('/api/reminders')
        || pathname === '/api/me';
      if (needsAuth && !authenticateRequest(req)) {
        req.resume();
        return sendJSON(res, 401, { error: 'authentication required' });
      }
    }

    await router.dispatch(req, res, pathname, query);
  } catch {
    logger.error('unhandled request error');
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal server error' }));
    }
  } finally {
    requestLog(req.method, pathname, res.statusCode, Date.now() - t0);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.error('port in use', { port: config.port });
    process.exit(1);
  }
  logger.error('server error');
});

try {
  verifyDatabaseStorage();
  const removed = pruneExpiredData();
  logger.info('retention cleanup complete', removed);
} catch {
  logger.error('retention cleanup failed');
  throw new Error('patient-data retention cleanup failed');
}
if (!process.env.GEMINI_API_KEY?.trim()) {
  logger.warn('Gemini vision and LLM features disabled: GEMINI_API_KEY is not configured');
}
setInterval(() => {
  try {
    const removed = pruneExpiredData();
    if (Object.values(removed).some(Boolean)) {
      logger.info('retention cleanup complete', removed);
    }
  } catch {
    logger.error('retention cleanup failed');
  }
}, 6 * 60 * 60 * 1000).unref();

server.listen(config.port, config.host, () => {
  const base = `http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`;
  logger.info('FirstMinute backend running', { base, pid: process.pid });
  console.log('');
  console.log('FirstMinute backend running:');
  console.log('  App:        ' + base + '/firstminute.html');
  console.log('  Health:     GET  ' + base + '/api/health');
  console.log('  Doctor:     POST ' + base + '/api/doctor');
  console.log('  Analyze:    POST ' + base + '/api/analyze');
  console.log('  Emergencies:GET  ' + base + '/api/emergencies');
  console.log('  Hospitals:  GET  ' + base + '/api/hospitals');
  console.log('  Incidents:  CRUD ' + base + '/api/incidents');
  console.log('  Reminders:  CRUD ' + base + '/api/reminders');
  console.log('  Videos:     ' + readyCount() + '/' + allVideoIds().length + ' cached');
  console.log('');
});

export { server, router };
