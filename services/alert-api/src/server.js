import { createServer } from 'node:http';
import { randomUUID, createPublicKey, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  createDirectPostgresPool, createPostgresPool,
  getAlertApiDatabaseUrl, getAlertApiDirectDatabaseUrl,
} from './postgres-config.js';
import { PostgresRepository } from './repository.js';
import { migrate } from './migrations.js';
import { InProcessPubSub } from './pubsub.js';
import { AlertService } from './service.js';
import { createLiveKitTokenService } from './livekit.js';
import { StubSmsAdapter } from './channels.js';
import { verifyAgencyToken, verifyPlatformToken, roleAllows } from './agency-auth.js';
import { verifyDeviceRequest } from './device-auth.js';
import { assertAlertApiProductionConfig } from './production-config.js';
import { bootstrapPlatformSuperadmin } from './platform-admin-bootstrap.js';
import { seedStagingAgencies } from './staging-seed.js';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

function limiter({ limit, windowMs }) {
  const entries = new Map();
  return (key, now = Date.now()) => {
    let entry = entries.get(key);
    if (!entry || entry.expiresAt <= now) {
      entry = { count: 0, expiresAt: now + windowMs };
      entries.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= limit;
  };
}

function send(response, status, body, headers = {}) {
  response.writeHead(status, { ...JSON_HEADERS, ...headers });
  response.end(JSON.stringify(body));
}

async function readJson(request, maxBytes = 64 * 1024) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw Object.assign(new Error('request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const raw = Buffer.concat(chunks).toString('utf8');
    request.rawBody = raw;
    if (!raw.trim()) return {};
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('invalid JSON'), { status: 400 });
  }
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

export function createAlertApi({
  pool,
  service,
  repository,
  pubsub,
  env = process.env,
  logger = (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
  now = Date.now,
} = {}) {
  assertAlertApiProductionConfig(env);
  const escalationTimeoutMs = env.ALERT_ESCALATION_TIMEOUT_MS === undefined
    ? 45_000
    : Number(env.ALERT_ESCALATION_TIMEOUT_MS);
  if (!Number.isSafeInteger(escalationTimeoutMs) || escalationTimeoutMs < 1) {
    throw new TypeError('ALERT_ESCALATION_TIMEOUT_MS must be a positive integer');
  }
  const store = repository || new PostgresRepository(pool);
  const eventBus = pubsub || new InProcessPubSub();
  const liveKit = createLiveKitTokenService(env);
  const alertService = service || new AlertService({
    repository: store,
    pubsub: eventBus,
    sms: new StubSmsAdapter((line) => logger(JSON.parse(line))),
    escalationTimeoutMs,
    agencyTokenSecret: env.AGENCY_TOKEN_SECRET || 'local-agency-token-secret-change-before-deploy',
    liveKit,
    now,
    logger,
  });
  const origins = new Set((env.ALLOWED_ORIGINS || 'http://localhost:3000,http://localhost:5173')
    .split(',').map((origin) => origin.trim()).filter(Boolean));
  const cancelLimit = limiter({ limit: 10, windowMs: 10 * 60_000 });
  const dashboardLimit = limiter({ limit: 300, windowMs: 60_000 });
  const loginLimit = limiter({ limit: 5, windowMs: 15 * 60_000 });
  const deviceLimit = limiter({ limit: 30, windowMs: 60_000 });
  const reportLimit = limiter({ limit: 5, windowMs: 15 * 60_000 });
  const alertTokenSecret = env.AGENCY_TOKEN_SECRET || 'local-agency-token-secret-change-before-deploy';

  async function authenticateDevice(request, rawBody, pathname) {
    const deviceId = request.headers['x-device-id'];
    const timestamp = Number(request.headers['x-device-timestamp']);
    const nonce = request.headers['x-device-nonce'];
    const signature = request.headers['x-device-signature'];
    if (typeof deviceId !== 'string' || typeof nonce !== 'string'
        || typeof signature !== 'string' || !Number.isSafeInteger(timestamp)) return null;
    const publicKey = await store.getDevicePublicKey(deviceId);
    if (!publicKey || !verifyDeviceRequest(publicKey, {
      method: request.method,
      path: pathname,
      body: rawBody,
      timestamp,
      nonce,
    }, signature, now())) return null;
    if (!(await store.consumeDeviceNonce(deviceId, nonce, now()))) return null;
    return deviceId;
  }

  function authenticateAgency(request) {
    const authorization = request.headers.authorization || '';
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(authorization);
    return match ? verifyAgencyToken(match[1], alertTokenSecret, now()) : null;
  }

  function authenticatePlatform(request) {
    const authorization = request.headers.authorization || '';
    const match = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(authorization);
    return match ? verifyPlatformToken(match[1], alertTokenSecret, now()) : null;
  }

  const server = createServer(async (request, response) => {
    const requestId = randomUUID();
    response.setHeader('x-request-id', requestId);
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
    const origin = request.headers.origin;
    if (origin && !origins.has(origin)) {
      send(response, 403, { error: 'origin_not_allowed' });
      return;
    }
    if (origin) {
      response.setHeader('access-control-allow-origin', origin);
      response.setHeader('vary', 'Origin');
      response.setHeader('access-control-allow-headers',
        'content-type,authorization,x-device-id,x-device-timestamp,x-device-nonce,x-device-signature,x-service-key');
      response.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    const url = new URL(request.url, 'http://alert-api.local');
    const pathname = url.pathname;
    const ip = request.socket.remoteAddress || 'unknown';
    const mediaPath = pathname.includes('/media-request') || pathname.endsWith('/media-session');
    const dispatchMutation = request.method === 'POST' && (
      pathname === '/v1/alerts'
      || /^\/v1\/alerts\/[^/]+\/cancel$/.test(pathname)
      || /^\/v1\/agency\/alerts\/[^/]+\/(accept|close|media-token|media-session|media-request\/stop)$/.test(pathname)
    );
    if (env.SOS_DISPATCH_ENABLED === 'false' && (dispatchMutation || mediaPath)) {
      send(response, 503, { error: 'sos_dispatch_disabled' });
      return;
    }
    const isCancelRoute = request.method === 'POST' && /^\/v1\/alerts\/[^/]+\/cancel$/.test(pathname);
    const isReportRoute = request.method === 'POST' && pathname === '/v1/reports';
    const isAgencyRoute = pathname.startsWith('/v1/agency/');
    const isPlatformRoute = pathname.startsWith('/v1/platform/');
    const isDeviceRoute = pathname.startsWith('/v1/devices');
    const allowed = isCancelRoute
      ? cancelLimit(`cancel:${request.headers['x-device-id'] || ip}`, now())
      : isReportRoute
        ? reportLimit(ip, now())
        : isAgencyRoute || isPlatformRoute
          ? dashboardLimit(ip, now())
          : isDeviceRoute || pathname.startsWith('/v1/device/')
            ? deviceLimit(ip, now())
            : true;
    if (!allowed) {
      send(response, 429, { error: 'rate_limited' }, { 'retry-after': '60' });
      return;
    }

    try {
      if (request.method === 'GET' && pathname === '/health') {
        if (pool) await pool.query('SELECT 1');
        send(response, 200, { status: 'ok' });
        return;
      }

      if (request.method === 'POST' && pathname === '/v1/devices') {
        const body = await readJson(request);
        if (typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{12,100}$/.test(body.id)
            || typeof body.publicKey !== 'string' || body.publicKey.length > 4096) {
          send(response, 400, { error: 'invalid_device' });
          return;
        }
        try {
          const key = createPublicKey(body.publicKey);
          if (key.asymmetricKeyType !== 'ec'
              || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
            send(response, 400, { error: 'unsupported_device_key' });
            return;
          }
        } catch {
          send(response, 400, { error: 'invalid_device_key' });
          return;
        }
        await store.registerDevice({ id: body.id, publicKey: body.publicKey });
        send(response, 201, { deviceId: body.id });
        return;
      }

      if (request.method === 'POST' && pathname === '/internal/agency/login') {
        const key = request.headers['x-service-key'];
        if (!env.DASHBOARD_SERVICE_KEY || !safeEqual(key, env.DASHBOARD_SERVICE_KEY)) {
          send(response, 403, { error: 'forbidden' });
          return;
        }
        const body = await readJson(request);
        if (typeof body.username !== 'string' || typeof body.password !== 'string'
            || typeof body.totp !== 'string') {
          send(response, 400, { error: 'invalid_login' });
          return;
        }
        if (!loginLimit(`${ip}:${body.username}`, now())) {
          send(response, 429, { error: 'rate_limited' }, { 'retry-after': '900' });
          return;
        }
        const result = await alertService.authenticateAgency(body.username, body.password, body.totp)
          || await alertService.authenticatePlatform(body.username, body.password, body.totp);
        send(response, result ? 200 : 401, result || { error: 'invalid_credentials' });
        return;
      }

      if (request.method === 'POST' && pathname === '/v1/device/setup') {
        const rawBody = await readJson(request);
        const deviceId = await authenticateDevice(request, request.rawBody, pathname);
        if (!deviceId) {
          send(response, 401, { error: 'invalid_device_signature' });
          return;
        }
        const result = await alertService.saveDeviceSetup({ ...rawBody, deviceId });
        send(response, 200, result);
        return;
      }

      const mediaRequestMatch = /^\/v1\/device\/alerts\/([A-Za-z0-9_-]+)\/media-request$/.exec(pathname);
      if (request.method === 'GET' && mediaRequestMatch) {
        const deviceId = await authenticateDevice(request, '', pathname);
        if (!deviceId) {
          send(response, 401, { error: 'invalid_device_signature' });
          return;
        }
        const mediaStatus = await alertService.getDeviceMediaStatus(
          mediaRequestMatch[1], deviceId,
        );
        send(response, 200, mediaStatus);
        return;
      }

      const mediaDecisionMatch = /^\/v1\/device\/alerts\/([A-Za-z0-9_-]+)\/media-request\/([A-Za-z0-9_-]+)\/(respond|stop)$/.exec(pathname);
      if (request.method === 'POST' && mediaDecisionMatch) {
        const body = await readJson(request);
        const deviceId = await authenticateDevice(request, request.rawBody, pathname);
        if (!deviceId) {
          send(response, 401, { error: 'invalid_device_signature' });
          return;
        }
        const [, alertId, requestId, action] = mediaDecisionMatch;
        if (action === 'respond') {
          const decision = body.decision;
          if (!['accepted', 'declined'].includes(decision)) {
            send(response, 400, { error: 'invalid_media_consent_decision' });
            return;
          }
          const result = await alertService.respondToMediaRequest(
            alertId, requestId, deviceId, decision,
          );
          send(response, result ? 200 : 409, result || { error: 'media_request_unavailable' });
          return;
        }
        const stopped = await alertService.stopDeviceMediaRequest(alertId, requestId, deviceId);
        send(response, stopped ? 200 : 409, { stopped });
        return;
      }

      if (request.method === 'GET' && pathname === '/v1/device/setup') {
        const deviceId = await authenticateDevice(request, '', pathname);
        if (!deviceId) {
          send(response, 401, { error: 'invalid_device_signature' });
          return;
        }
        send(response, 200, await alertService.getDeviceSetup(deviceId));
        return;
      }

      if (request.method === 'POST' && pathname === '/v1/alerts') {
        const body = await readJson(request);
        const deviceId = await authenticateDevice(request, request.rawBody, pathname);
        if (!deviceId) {
          send(response, 401, { error: 'invalid_device_signature' });
          return;
        }
        const alert = await alertService.createAlert({ ...body, deviceId });
        send(response, 201, alert);
        return;
      }

      if (request.method === 'POST' && pathname === '/v1/reports') {
        const body = await readJson(request);
        const deviceId = await authenticateDevice(request, request.rawBody, pathname);
        if (!deviceId) {
          send(response, 401, { error: 'invalid_device_signature' });
          return;
        }
        const report = await alertService.createSecurityReport({ ...body, deviceId });
        send(response, report.routed ? 201 : 200, report);
        return;
      }

      const locationMatch = /^\/v1\/device\/alerts\/([A-Za-z0-9_-]+)\/location$/.exec(pathname);
      if (request.method === 'POST' && locationMatch) {
        const body = await readJson(request);
        const deviceId = await authenticateDevice(request, request.rawBody, pathname);
        if (!deviceId) {
          send(response, 401, { error: 'invalid_device_signature' });
          return;
        }
        const updated = await alertService.updateAlertLocation(locationMatch[1], deviceId, body);
        send(response, updated ? 200 : 409, { updated });
        return;
      }

      const cancelMatch = /^\/v1\/alerts\/([A-Za-z0-9_-]+)\/cancel$/.exec(pathname);
      if (request.method === 'POST' && cancelMatch) {
        const body = await readJson(request);
        const deviceId = await authenticateDevice(request, request.rawBody, pathname);
        if (!deviceId) {
          send(response, 401, { error: 'invalid_device_signature' });
          return;
        }
        const result = await alertService.cancelAlert(cancelMatch[1], deviceId, body.pin);
        send(response, result.accepted ? 200 : 403, result);
        return;
      }

      const agency = authenticateAgency(request);
      const platform = authenticatePlatform(request);
      if (request.method === 'GET' && pathname === '/v1/platform/agencies') {
        if (!platform) {
          send(response, agency ? 403 : 401, { error: agency ? 'forbidden' : 'unauthenticated' });
          return;
        }
        send(response, 200, await alertService.listPlatformAgencies());
        return;
      }
      if (request.method === 'GET' && pathname === '/v1/platform/agency-users') {
        if (!platform) {
          send(response, agency ? 403 : 401, { error: agency ? 'forbidden' : 'unauthenticated' });
          return;
        }
        send(response, 200, await alertService.listPlatformAgencyUsers());
        return;
      }
      if (request.method === 'POST' && pathname === '/v1/platform/agency-users') {
        if (!platform) {
          send(response, agency ? 403 : 401, { error: agency ? 'forbidden' : 'unauthenticated' });
          return;
        }
        const body = await readJson(request);
        const created = await alertService.createPlatformAgencyUser(body);
        logger({
          event: 'platform_agency_user_created',
          actorId: platform.userId,
          agencyId: created.agencyId,
          role: created.role,
        });
        send(response, 201, created);
        return;
      }
      if (request.method === 'GET' && pathname.startsWith('/v1/agency/')) {
        if (!agency) {
          send(response, 401, { error: 'unauthenticated' });
          return;
        }
        if (pathname === '/v1/agency/alerts') {
          send(response, 200, await alertService.listAlerts(agency));
          return;
        }
        if (pathname === '/v1/agency/reports') {
          send(response, 200, await alertService.listSecurityReports(agency));
          return;
        }
        if (pathname === '/v1/agency/audit') {
          const alertId = url.searchParams.get('alertId');
          if (!alertId || !/^[A-Za-z0-9_-]{1,100}$/.test(alertId)) {
            send(response, 400, { error: 'invalid_alert_id' });
            return;
          }
          if (!roleAllows(agency.role, 'view-audit')) {
            await store.recordDispatcherAttempt(alertId, agency, 'audit_forbidden', now());
            send(response, 403, { error: 'forbidden' });
            return;
          }
          send(response, 200, await store.listAuditActionsForAgency(alertId, agency.agencyId));
          return;
        }
        const eventsMatch = pathname === '/v1/agency/events';
        if (eventsMatch) {
          response.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
          });
          response.write(': connected\n\n');
          const unsubscribe = eventBus.subscribe(`agency:${agency.agencyId}`, (event) => {
            response.write(`data: ${JSON.stringify(event)}\n\n`);
          });
          const heartbeat = setInterval(() => response.write(': keepalive\n\n'), 20_000);
          const maxDuration = setTimeout(() => response.end(), 7 * 60 * 60_000);
          response.on('close', () => {
            clearInterval(heartbeat);
            clearTimeout(maxDuration);
            unsubscribe();
          });
          return;
        }
      }

      const agencyMediaStatusMatch = /^\/v1\/agency\/alerts\/([A-Za-z0-9_-]+)\/media-request$/.exec(pathname);
      if (request.method === 'GET' && agencyMediaStatusMatch) {
        if (!agency || !roleAllows(agency.role, 'media-token')) {
          send(response, agency ? 403 : 401, { error: agency ? 'forbidden' : 'unauthenticated' });
          return;
        }
        const status = await alertService.getMediaRequestStatus(agencyMediaStatusMatch[1], agency);
        send(response, status ? 200 : 404, status || { error: 'alert_not_accepted' });
        return;
      }

      const agencyMediaSessionMatch = /^\/v1\/agency\/alerts\/([A-Za-z0-9_-]+)\/media-session$/.exec(pathname);
      if (request.method === 'POST' && agencyMediaSessionMatch) {
        if (!agency || !roleAllows(agency.role, 'media-token')) {
          send(response, agency ? 403 : 401, { error: agency ? 'forbidden' : 'unauthenticated' });
          return;
        }
        const body = await readJson(request);
        if (typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(body.requestId)) {
          send(response, 400, { error: 'invalid_media_request_id' });
          return;
        }
        const session = await alertService.createAgencyMediaSession(
          agencyMediaSessionMatch[1], body.requestId, agency,
        );
        send(response, session ? 200 : 409, session || { error: 'media_consent_not_active' });
        return;
      }

      const agencyMediaStopMatch = /^\/v1\/agency\/alerts\/([A-Za-z0-9_-]+)\/media-request\/stop$/.exec(pathname);
      if (request.method === 'POST' && agencyMediaStopMatch) {
        if (!agency || !roleAllows(agency.role, 'media-token')) {
          send(response, agency ? 403 : 401, { error: agency ? 'forbidden' : 'unauthenticated' });
          return;
        }
        const body = await readJson(request);
        if (typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(body.requestId)) {
          send(response, 400, { error: 'invalid_media_request_id' });
          return;
        }
        const stopped = await alertService.stopAgencyMediaRequest(
          agencyMediaStopMatch[1], body.requestId, agency,
        );
        send(response, stopped ? 200 : 409, { stopped });
        return;
      }

      const actionMatch = /^\/v1\/agency\/alerts\/([A-Za-z0-9_-]+)\/(accept|close|media-token)$/.exec(pathname);
      if (request.method === 'POST' && actionMatch) {
        if (!agency) {
          send(response, 401, { error: 'unauthenticated' });
          return;
        }

        const [, alertId, action] = actionMatch;
        const actionPermission = action === 'media-token' ? 'media-token' : action;
        if (!roleAllows(agency.role, actionPermission)) {
          await store.recordDispatcherAttempt(alertId, agency, `${action}_forbidden`, now());
          send(response, 403, { error: 'forbidden' });
          return;
        }
        const body = await readJson(request);
        if (action === 'accept') {
          const accepted = await alertService.acceptAlert(alertId, agency);
          send(response, accepted ? 200 : 409, { accepted });
          return;
        }
        if (action === 'close') {
          const outcome = body.outcome || 'closed';
          if (typeof outcome !== 'string'
              || !['closed', 'resolved', 'false_alarm', 'transferred'].includes(outcome)) {
            send(response, 400, { error: 'invalid_outcome' });
            return;
          }
          const closed = await alertService.closeAlert(alertId, agency, outcome);
          send(response, closed ? 200 : 409, { closed });
          return;
        }
        const token = await alertService.requestMediaToken(alertId, agency);
        send(response, token ? 200 : 404, token || { error: 'alert_not_accepted' });
        return;
      }

      const alertMatch = /^\/v1\/agency\/alerts\/([A-Za-z0-9_-]+)$/.exec(pathname);
      if (request.method === 'GET' && alertMatch) {
        if (!agency) {
          send(response, 401, { error: 'unauthenticated' });
          return;
        }
        const alert = await alertService.getAlert(alertMatch[1], agency);
        send(response, alert ? 200 : 404, alert || { error: 'not_found' });
        return;
      }

      send(response, 404, { error: 'not_found' });
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : error instanceof TypeError ? 400 : 500;
      logger({
        event: 'request_failed',
        requestId,
        status,
        errorCode: typeof error?.code === 'string' ? error.code.slice(0, 40) : 'request_error',
      });
      if (!response.headersSent) send(response, status, { error: status === 500 ? 'internal_error' : error.message });
      else response.destroy();
    }
  });
  return { server, service: alertService, repository: store, pubsub: eventBus };
}

async function start() {
  assertAlertApiProductionConfig(process.env);
  const migrationPool = createDirectPostgresPool(getAlertApiDirectDatabaseUrl());
  try {
    await migrate(migrationPool);
  } finally {
    await migrationPool.end();
  }
  const pool = createPostgresPool(getAlertApiDatabaseUrl());
  try {
    const repository = new PostgresRepository(pool);
    if (process.env.STAGING_AGENCY_DIRECTORY === 'true') {
      if (process.env.SOS_DISPATCH_ENABLED !== 'false') {
        throw new Error('Staging agency directory requires SOS_DISPATCH_ENABLED=false');
      }
      await seedStagingAgencies(repository);
    }
    await bootstrapPlatformSuperadmin(repository, process.env);
    const { server, service } = createAlertApi({ pool, repository });
    const retentionMs = Number(process.env.ALERT_RETENTION_MS || 24 * 60 * 60_000);
    const workers = [
      ...(process.env.SOS_DISPATCH_ENABLED === 'false' ? [] : [
      setInterval(() => service.deliverPendingNotifications().catch((error) => {
        process.stderr.write(`${JSON.stringify({ event: 'outbox_worker_failed', code: error.code || 'worker_error' })}\n`);
      }), 1000),
      setInterval(() => service.escalateOverdue().catch(() => {
        process.stderr.write(`${JSON.stringify({ event: 'escalation_worker_failed' })}\n`);
      }), 1000),
      setInterval(() => service.flagOverdueAlerts().catch(() => {
        process.stderr.write(`${JSON.stringify({ event: 'supervisor_flag_worker_failed' })}\n`);
      }), 60_000),
      ]),
      setInterval(() => service.pruneExpiredData(retentionMs).catch(() => {
        process.stderr.write(`${JSON.stringify({ event: 'retention_worker_failed' })}\n`);
      }), 60_000),
    ];
    workers.forEach((worker) => worker.unref());
    server.listen(Number(process.env.PORT || 4000), '0.0.0.0');
    server.on('close', () => {
      workers.forEach(clearInterval);
      if (pool) pool.end();
    });
  } catch (error) {
    await pool.end();
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  start().catch((error) => {
    process.stderr.write(`${JSON.stringify({ event: 'startup_failed', code: error.code || 'startup_error' })}\n`);
    process.exitCode = 1;
  });
}
