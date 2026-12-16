// test/integration.test.js — Integration tests against a live HTTP server.
// Starts its own server instance on a test port so it does not depend on a
// separately-running one. Uses only fetch + assertions.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTestDatabaseDirectory, removeTestDatabaseDirectory } from './test-db.js';

const PORT = process.env.TEST_PORT || '9799';
const BASE = `http://localhost:${PORT}`;
const SERVER_PATH = fileURLToPath(new URL('../server.js', import.meta.url));
const DB_DIR = createTestDatabaseDirectory();

let serverProc;
let sessionCookie;
let capturedServerOutput = '';

before(async () => {
  serverProc = spawn(process.execPath, ['--import', 'tsx', SERVER_PATH], {
    env: {
      ...process.env,
      DB_DIR,
      NODE_ENV: 'test',
      PORT,
      LOG_LEVEL: 'debug',
      FIRSTMINUTE_DOCJR_USE_LLM: 'false',
      FIRSTMINUTE_REFERENCE_LOOKUP: 'false',
      TRUSTED_PROXIES: '127.0.0.1,::1,::ffff:127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', chunk => { capturedServerOutput += chunk.toString(); });
  serverProc.stderr.on('data', chunk => { capturedServerOutput += chunk.toString(); });
  // Wait for server to be ready
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) throw new Error(`server did not start: ${capturedServerOutput}`);
  const session = await createSession();
  if (session.status !== 201) throw new Error('anonymous session did not start');
  sessionCookie = session.cookie;
});

after(async () => {
  if (serverProc && serverProc.exitCode === null) {
    const exited = new Promise(resolve => serverProc.once('exit', resolve));
    serverProc.kill();
    await exited;
  }
  removeTestDatabaseDirectory(DB_DIR);
});

async function requestJSON(path, opts = {}, cookie = sessionCookie) {
  const headers = new Headers(opts.headers || {});
  if (cookie) headers.set('Cookie', cookie);
  const method = (opts.method || 'GET').toUpperCase();
  if (!headers.has('Origin') && !['GET', 'HEAD'].includes(method)) headers.set('Origin', BASE);
  const r = await fetch(`${BASE}${path}`, { ...opts, headers });
  const status = r.status;
  let body;
  try { body = await r.json(); } catch { body = null; }
  return { status, body, headers: r.headers };
}

function getJSON(path, opts = {}) {
  return requestJSON(path, opts);
}

async function postJSON(path, data) {
  return getJSON(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

async function postJSONFromClient(path, data, clientIp) {
  return requestJSON(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': clientIp,
    },
    body: JSON.stringify(data),
  }, null);
}

async function createSession() {
  const response = await fetch(`${BASE}/api/auth/session`, {
    method: 'POST',
    headers: { Origin: BASE },
  });
  const cookie = (response.headers.get('set-cookie') || '').split(';')[0];
  return { status: response.status, cookie, setCookie: response.headers.get('set-cookie') || '' };
}

async function putJSON(path, data) {
  return getJSON(path, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

// ---------- Health ----------
test('patient-data APIs reject unauthenticated access', async () => {
  const publicGuide = await fetch(`${BASE}/api/emergencies/cpr`);
  assert.equal(publicGuide.status, 200);
  const publicHospitals = await fetch(`${BASE}/api/hospitals`);
  assert.equal(publicHospitals.status, 200);

  const list = await fetch(`${BASE}/api/incidents`);
  assert.equal(list.status, 401);
  const reminders = await fetch(`${BASE}/api/reminders`);
  assert.equal(reminders.status, 401);
  const deleteOwner = await fetch(`${BASE}/api/me`, { method: 'DELETE', headers: { Origin: BASE } });
  assert.equal(deleteOwner.status, 401);

  const create = await fetch(`${BASE}/api/incidents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ type: 'bleeding' }),
  });
  assert.equal(create.status, 401);
});

test('anonymous session cookie is opaque and protected from browser scripts', async () => {
  const session = await createSession();
  assert.equal(session.status, 201);
  assert.match(session.cookie, /^firstminute_session=[A-Za-z0-9_-]{40,60}$/);
  assert.match(session.setCookie, /HttpOnly/);
  assert.match(session.setCookie, /SameSite=Strict/);
  assert.match(session.setCookie, /Max-Age=/);
});

test('GET /api/health returns ok', async () => {
  const { status, body } = await getJSON('/api/health');
  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.service, 'firstminute-backend');
});

test('GET /api/health/stats returns counts', async () => {
  const { status, body } = await getJSON('/api/health/stats');
  assert.equal(status, 200);
  assert.equal(body.counts.emergencies, 13);
  assert.equal(body.counts.hospitals, 38);
  assert.equal(body.counts.videosTotal, 12);
  assert.ok(body.uptimeSec >= 0);
});

// ---------- Emergencies ----------
test('GET /api/emergencies returns 13', async () => {
  const { status, body } = await getJSON('/api/emergencies');
  assert.equal(status, 200);
  assert.equal(body.count, 13);
  assert.equal(body.emergencies[0].id, 'cpr');
  assert.equal(body.emergencies[0].guidance_available, true);
  assert.equal('steps' in body.emergencies[0], false);
});

test('GET /api/emergencies?q=snake filters', async () => {
  const { body } = await getJSON('/api/emergencies?q=snake');
  assert.equal(body.count, 1);
  assert.equal(body.emergencies[0].id, 'snake');
});

test('GET /api/emergencies/cpr returns detail', async () => {
  const { status, body } = await getJSON('/api/emergencies/cpr');
  assert.equal(status, 200);
  assert.equal(body.id, 'cpr');
  assert.equal(body.publication_status.status, 'approved');
  assert.equal(body.publication_status.reviewer, 'Dr. Olawale Ogunlana');
  assert.equal(body.publication_status.review_date, '2026-11-04');
  assert.ok(body.guidance.ordered_instructions.length >= 6);
  assert.match(body.escalation.message, /call 112 now/i);
});

test('GET /api/emergencies/allergy returns the approved allergy guide', async () => {
  const { status, body } = await getJSON('/api/emergencies/allergy');
  assert.equal(status, 200);
  assert.equal(body.id, 'allergy');
  assert.equal(body.publication_status.status, 'approved');
  assert.equal(body.publication_status.reviewer, 'Dr. Olawale Ogunlana');
  assert.equal(body.publication_status.review_date, '2026-11-04');
  assert.ok(body.guidance.ordered_instructions.length > 0);
});

test('GET /api/emergencies/nonexistent → 404', async () => {
  const { status } = await getJSON('/api/emergencies/nonexistent');
  assert.equal(status, 404);
});

// ---------- Hospitals ----------
test('GET /api/hospitals returns 38', async () => {
  const { body } = await getJSON('/api/hospitals');
  assert.equal(body.count, 38);
});

test('GET /api/hospitals?state=Lagos filters', async () => {
  const { body } = await getJSON('/api/hospitals?state=Lagos');
  assert.equal(body.count, 4);
  assert.ok(body.hospitals.every((h) => h.s === 'Lagos'));
});

test('GET /api/hospitals with lat/lng sorts by distance', async () => {
  const { body } = await getJSON('/api/hospitals?lat=9.076&lng=7.484&limit=3');
  assert.equal(body.count, 3);
  assert.ok(body.hospitals[0].distanceKm <= body.hospitals[1].distanceKm);
  assert.ok(body.hospitals[0].n.includes('Abuja'));
});

test('GET /api/hospitals sorts new facilities by the closest static coordinates', async () => {
  const { body } = await getJSON('/api/hospitals?lat=4.9553&lng=8.3510&limit=1');
  assert.equal(body.hospitals[0].id, 'ucth');
  assert.ok(body.hospitals[0].distanceKm < 0.1);
});

test('GET /api/hospitals/states returns list', async () => {
  const { body } = await getJSON('/api/hospitals/states');
  assert.ok(body.states.length >= 20);
  assert.ok(body.states.includes('Lagos'));
});

test('GET /api/hospitals/luth returns detail', async () => {
  const { status, body } = await getJSON('/api/hospitals/luth');
  assert.equal(status, 200);
  assert.equal(body.s, 'Lagos');
  assert.equal(body.p, '', 'unverified hospital phone numbers are withheld');
  assert.notEqual(body.phone_verified, true);
});

test('GET /api/hospitals/unknown → 404', async () => {
  const { status } = await getJSON('/api/hospitals/unknown');
  assert.equal(status, 404);
});

// ---------- Incidents CRUD ----------
let createdIncidentId;

test('POST /api/incidents creates', async () => {
  const { status, body } = await postJSON('/api/incidents', {
    type: 'bleeding', severity: 'high', description: 'integration test cut', victims: 1,
  });
  assert.equal(status, 201);
  assert.ok(body.incident.id);
  assert.equal(body.incident.type, 'bleeding');
  createdIncidentId = body.incident.id;
});

test('GET /api/incidents lists', async () => {
  const { body } = await getJSON('/api/incidents');
  assert.ok(body.count >= 1);
});

test('GET /api/incidents/:id returns detail', async () => {
  const { status, body } = await getJSON(`/api/incidents/${createdIncidentId}`);
  assert.equal(status, 200);
  assert.equal(body.incident.id, createdIncidentId);
});

test('incident records are isolated to the authenticated browser owner', async () => {
  const otherSession = await createSession();
  assert.equal(otherSession.status, 201);

  const detail = await requestJSON(`/api/incidents/${createdIncidentId}`, {}, otherSession.cookie);
  assert.equal(detail.status, 404);
  const list = await requestJSON('/api/incidents', {}, otherSession.cookie);
  assert.equal(list.body.count, 0);
});

test('PUT /api/incidents/:id updates', async () => {
  const { status, body } = await putJSON(`/api/incidents/${createdIncidentId}`, {
    status: 'resolved', victims: 2,
  });
  assert.equal(status, 200);
  assert.equal(body.incident.status, 'resolved');
  assert.equal(body.incident.victims, 2);
});

test('GET /api/incidents/unknown → 404', async () => {
  const { status } = await getJSON('/api/incidents/unknown-id');
  assert.equal(status, 404);
});

test('POST /api/incidents with empty object creates a default incident', async () => {
  // The schema defaults all fields, so {} is accepted (type→'other', severity→'med').
  const { status, body } = await postJSON('/api/incidents', {});
  assert.equal(status, 201);
  assert.equal(body.incident.type, 'other');
  assert.equal(body.incident.severity, 'med');
  assert.equal(body.incident.victims, 1);
});

test('POST /api/incidents with invalid JSON → 400', async () => {
  const r = await fetch(`${BASE}/api/incidents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: sessionCookie, Origin: BASE },
    body: 'not valid json{',
  });
  assert.equal(r.status, 400);
});

test('POST /api/incidents rejects oversized JSON bodies', async () => {
  const response = await fetch(`${BASE}/api/incidents`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: sessionCookie,
      Origin: BASE,
    },
    body: JSON.stringify({ description: 'x'.repeat(70 * 1024) }),
  });
  assert.equal(response.status, 413);
});

test('incident API rejects unsupported reporter PII fields', async () => {
  const response = await postJSON('/api/incidents', {
    type: 'bleeding',
    reporterName: 'Sensitive Test Name',
    reporterPhone: '+2348000000000',
  });
  assert.equal(response.status, 400);
});

test('DELETE /api/incidents/:id removes', async () => {
  const { status, body } = await getJSON(`/api/incidents/${createdIncidentId}`, { method: 'DELETE' });
  assert.equal(status, 200);
  assert.equal(body.deleted, true);
});

// ---------- Reminders CRUD ----------
let createdReminderId;

test('POST /api/reminders creates', async () => {
  const { status, body } = await postJSON('/api/reminders', {
    title: 'Check in 24h', emergencyType: 'burns', dueAt: Date.now() + 86400000,
  });
  assert.equal(status, 201);
  createdReminderId = body.reminder.id;
  const otherSession = await createSession();
  const otherOwner = await requestJSON(`/api/reminders/${createdReminderId}`, {}, otherSession.cookie);
  assert.equal(otherOwner.status, 404);
});

test('POST /api/reminders/:id/delivered marks delivered', async () => {
  const { status, body } = await postJSON(`/api/reminders/${createdReminderId}/delivered`, {});
  assert.equal(status, 200);
  assert.equal(body.reminder.delivered, true);
});

test('DELETE /api/reminders/:id removes', async () => {
  const { status } = await getJSON(`/api/reminders/${createdReminderId}`, { method: 'DELETE' });
  assert.equal(status, 200);
});

// ---------- Video ----------
test('GET /api/videos hides videos without clearance and preserves escalation', async () => {
  const { body, headers } = await getJSON('/api/videos');
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(body.total, 0);
  assert.equal(body.readyCount, 0);
  assert.equal(body.blockedCount, 12);
  assert.deepEqual(body.videos, []);
  assert.match(body.escalation.message, /call 112 now/i);
  assert.match(body.escalation.message, /nearest hospital/i);
});

test('GET /api/video/cpr blocks uncleared cached media', async () => {
  const { status, body, headers } = await getJSON('/api/video/cpr');
  assert.equal(status, 403);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(body.status, 'blocked');
  assert.equal(body.error, 'video_not_cleared');
  assert.match(body.escalation.message, /call 112 now/i);
});

test('POST /api/video/cpr blocks generation until cleared', async () => {
  const { status, body } = await postJSON('/api/video/cpr', {});
  assert.equal(status, 403);
  assert.equal(body.error, 'video_not_cleared');
});

test('GET /api/video/burns blocks generation until cleared', async () => {
  const { status, body } = await getJSON('/api/video/burns');
  assert.equal(status, 403);
  assert.equal(body.status, 'blocked');
  assert.match(body.escalation.message, /call 112 now/i);
});

test('GET /api/video/unknown → 404', async () => {
  const { status } = await getJSON('/api/video/unknown');
  assert.equal(status, 404);
});

test('GET /videos/cpr.mp4 blocks uncleared cached media', async () => {
  const r = await fetch(`${BASE}/videos/cpr.mp4`);
  assert.equal(r.status, 403);
  const body = await r.json();
  assert.equal(body.error, 'video_not_cleared');
  assert.match(body.escalation.message, /nearest hospital/i);
});

test('GET /download/videos/cpr.mp4 blocks uncleared cached media on the static alias', async () => {
  const r = await fetch(`${BASE}/download/videos/cpr.mp4`);
  assert.equal(r.status, 403);
  const body = await r.json();
  assert.equal(body.error, 'video_not_cleared');
  assert.match(body.escalation.message, /nearest hospital/i);
});

test('static file aliases cannot bypass clearance with different path casing', async () => {
  for (const path of ['/Videos/cpr.mp4', '/download/Videos/cpr.mp4']) {
    const response = await fetch(`${BASE}${path}`);
    assert.equal(response.status, 403, path);
    const body = await response.json();
    assert.equal(body.error, 'video_not_cleared', path);
  }
});

test('GET /videos/unknown.mp4 → 404', async () => {
  const r = await fetch(`${BASE}/videos/unknown.mp4`);
  assert.equal(r.status, 404);
});

// ---------- Doctor + Analyze validation ----------
test('POST /api/doctor with no message → 400', async () => {
  const { status, body } = await postJSON('/api/doctor', {});
  assert.equal(status, 400);
  assert.equal(body.error, 'message required');
});

test('POST /api/doctor with invalid JSON → 400', async () => {
  const r = await fetch(`${BASE}/api/doctor`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'not json{',
  });
  assert.equal(r.status, 400);
});

test('POST /api/doctor returns a deterministic approved protocol', async () => {
  const { status, body } = await postJSON('/api/doctor', {
    message: 'My friend has a deep cut and blood is pouring out',
  });
  assert.equal(status, 200);
  assert.equal(body.triage.protocol.protocol_id, 'BLEEDING-001');
  assert.equal(body.triage.protocol.publication_status.status, 'approved');
  assert.equal(body.triage.protocol.publication_status.reviewer, 'Dr. Olawale Ogunlana');
  assert.equal(body.triage.protocol.publication_status.review_date, '2026-11-04');
  assert.equal(body.triage.classification.llm_used, false);
  assert.equal(body.triage.classification.source, 'rag_fallback');
  assert.doesNotMatch(body.reply, /not been clinically reviewed/i);
  assert.match(body.reply, /CALL 112 NOW/);
  assert.match(body.reply, /Apply firm direct pressure/);
  assert.match(body.reply, /Sterile gauze: Any clean cloth/);
  assert.match(body.reply, /take one slow breath if you can/i);
  assert.ok(body.reply.toLowerCase().indexOf('call 112 now') < body.reply.toLowerCase().indexOf('take one slow breath if you can'));
  assert.doesNotMatch(body.reply, /undefined/);
});

test('POST /api/doctor does not guess a protocol from a vague message', async () => {
  const { status, body } = await postJSON('/api/doctor', { message: 'help me' });
  assert.equal(status, 200);
  assert.equal(body.triage.protocol, null);
  assert.equal(body.triage.classification.category, 'unclear');
  assert.match(body.reply, /could not reliably match/i);
  assert.match(body.reply, /if you are unsure.*call 112 now or go to the nearest hospital/i);
});

test('POST /api/doctor uses age pathways and refuses unsupported stroke protocols', async () => {
  const infant = await postJSON('/api/doctor', { message: 'My baby is choking' });
  assert.equal(infant.status, 200);
  assert.equal(infant.body.triage.protocol.protocol_id, 'CHOKE-001');
  assert.match(infant.body.reply, /Age-specific guidance/);

  const unsupported = await postJSON('/api/doctor', { message: 'Possible stroke, face drooping' });
  assert.equal(unsupported.status, 200);
  assert.equal(unsupported.body.triage.protocol, null);
  assert.equal(unsupported.body.triage.classification.unsupported_category, 'stroke');
  assert.equal(unsupported.body.triage.safety.must_escalate, true);
  assert.match(unsupported.body.reply, /Stroke is not yet covered/i);
  assert.match(unsupported.body.reply, /CALL 112 NOW/);

  const heat = await postJSON('/api/doctor', { message: 'Possible heat stroke, person is confused' });
  assert.equal(heat.status, 200);
  assert.equal(heat.body.triage.protocol, null);
  assert.equal(heat.body.triage.classification.unsupported_category, 'heat_stroke');
  assert.equal(heat.body.triage.safety.must_escalate, true);
});

test('POST /api/analyze with no image → 400', async () => {
  const { status, body } = await postJSON('/api/analyze', {});
  assert.equal(status, 400);
  assert.equal(body.error, 'image (data URL) required');
});

test('POST /api/analyze with bad image URL → 400', async () => {
  const { status } = await postJSON('/api/analyze', { image: 'https://example.com/x.jpg' });
  assert.equal(status, 400);
});

// ---------- Static + CORS ----------
test('GET / serves firstminute.html', async () => {
  const r = await fetch(`${BASE}/`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const csp = r.headers.get('content-security-policy');
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.match(csp, /script-src[^;]*https:\/\/unpkg\.com/);
  assert.match(csp, /style-src[^;]*https:\/\/unpkg\.com/);
  assert.match(csp, /connect-src[^;]*https:\/\/tiles\.openfreemap\.org/);
  assert.match(csp, /worker-src 'self' blob: https:\/\/unpkg\.com/);
  const text = await r.text();
  assert.ok(text.includes('<!DOCTYPE html>') || text.includes('<html'));
  const nonce = r.headers.get('content-security-policy').match(/'nonce-([^']+)'/)[1];
  assert.ok(text.includes(`<script nonce="${nonce}">`));
  assert.doesNotMatch(text, /\son[a-z]+\s*=/i);
});

test('GET /firstminute.html serves HTML', async () => {
  const r = await fetch(`${BASE}/firstminute.html`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
  const html = await r.text();
  assert.match(html, /id="doctorPrivacyNotice"/);
  assert.match(html, /id="cameraPrivacyNotice"/);
  assert.match(html, /third-party AI provider configured by the service operator/i);
  assert.match(html, /Delete my saved data/);
});

test('static text assets use negotiated gzip compression on bandwidth-limited clients', async () => {
  const compressed = await fetch(`${BASE}/firstminute.html`, {
    headers: { 'Accept-Encoding': 'gzip' },
  });
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.match(compressed.headers.get('vary'), /Accept-Encoding/i);
  assert.match(await compressed.text(), /<title>FirstMinute/);

  const declined = await fetch(`${BASE}/firstminute.html`, {
    headers: { 'Accept-Encoding': 'gzip;q=0' },
  });
  assert.equal(declined.status, 200);
  assert.equal(declined.headers.get('content-encoding'), null);
});

test('privacy consent helper is served from the same origin', async () => {
  const response = await fetch(`${BASE}/privacy-consent.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /javascript/);
});

test('GET /README.md serves markdown', async () => {
  const r = await fetch(`${BASE}/README.md`);
  assert.equal(r.status, 200);
  assert.ok(r.headers.get('content-type').includes('markdown'));
});

test('Path traversal blocked → 404', async () => {
  const r = await fetch(`${BASE}/../../../etc/passwd`);
  assert.ok(r.status === 404 || r.status === 403);
});

test('OPTIONS preflight returns 204 with CORS headers', async () => {
  const r = await fetch(`${BASE}/api/doctor`, {
    method: 'OPTIONS',
    headers: { Origin: BASE, 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), BASE);
  assert.ok(r.headers.get('access-control-allow-methods').includes('POST'));
});

test('CORS echoes only the same origin and rejects foreign origins', async () => {
  const sameOrigin = await fetch(`${BASE}/api/health`, { headers: { Origin: BASE } });
  assert.equal(sameOrigin.headers.get('access-control-allow-origin'), BASE);
  assert.notEqual(sameOrigin.headers.get('access-control-allow-origin'), '*');

  const foreign = await fetch(`${BASE}/api/health`, {
    headers: { Origin: 'https://not-firstminute.example' },
  });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('access-control-allow-origin'), null);
});

test('development CORS accepts same-port loopback aliases for API and session requests', async () => {
  const loopbackOrigin = `http://127.0.0.1:${PORT}`;
  const health = await fetch(`${BASE}/api/health`, {
    headers: { Origin: loopbackOrigin },
  });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('access-control-allow-origin'), loopbackOrigin);

  const session = await fetch(`${BASE}/api/auth/session`, {
    method: 'POST',
    headers: { Origin: loopbackOrigin },
  });
  assert.equal(session.status, 201);
  assert.equal(session.headers.get('access-control-allow-origin'), loopbackOrigin);

  const wrongPort = await fetch(`${BASE}/api/health`, {
    headers: { Origin: `http://127.0.0.1:${Number(PORT) + 1}` },
  });
  assert.equal(wrongPort.status, 403);
});

test('security logs omit submitted medical details and identifiers', async () => {
  const marker = 'PRIVATE-MEDICAL-LOG-CHECK-98431';
  await postJSON('/api/doctor', { message: `Patient ${marker} has a severe injury` });
  await postJSON('/api/incidents', {
    type: 'bleeding',
    description: marker,
  });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(capturedServerOutput.includes(marker), false);
  assert.equal(capturedServerOutput.includes('Sensitive Test Name'), false);
});

test('DELETE /api/me deletes this owner data and revokes the browser session', async () => {
  const reminder = await postJSON('/api/reminders', { title: 'Delete request test' });
  assert.equal(reminder.status, 201);
  const { status, body } = await requestJSON('/api/me', { method: 'DELETE' });
  assert.equal(status, 200);
  assert.ok(body.deleted.incidents >= 1);
  assert.equal(body.deleted.reminders, 1);

  const after = await requestJSON('/api/incidents');
  assert.equal(after.status, 401);
});

test('doctor API returns 429 when the per-IP limit is reached', async () => {
  let limited = false;
  for (let attempt = 0; attempt < 12 && !limited; attempt++) {
    const response = await postJSON('/api/doctor', { message: 'A minor cut' });
    limited = response.status === 429;
  }
  assert.equal(limited, true);
});

test('trusted proxy separates client rate-limit buckets and public emergency APIs stay available', async () => {
  const firstIp = '198.51.100.10';
  const secondIp = '198.51.100.11';

  for (let attempt = 0; attempt < 10; attempt++) {
    const response = await postJSONFromClient('/api/doctor', { message: 'A minor cut' }, firstIp);
    assert.equal(response.status, 200);
  }
  const secondClient = await postJSONFromClient('/api/doctor', { message: 'A minor cut' }, secondIp);
  assert.equal(secondClient.status, 200);
  const firstClientLimited = await postJSONFromClient('/api/doctor', { message: 'A minor cut' }, firstIp);
  assert.equal(firstClientLimited.status, 429);

  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await postJSONFromClient('/api/analyze', {}, firstIp);
    assert.equal(response.status, 400);
  }
  const analyzeLimited = await postJSONFromClient('/api/analyze', {}, firstIp);
  assert.equal(analyzeLimited.status, 429);

  for (const path of ['/api/emergencies', '/api/emergencies/cpr', '/api/hospitals', '/api/health']) {
    const response = await fetch(`${BASE}${path}`, {
      headers: { 'X-Forwarded-For': firstIp },
    });
    assert.equal(response.status, 200, path);
  }
});

// ---------- 405 method not allowed ----------
test('POST to GET-only /api/health → 405', async () => {
  const r = await fetch(`${BASE}/api/health`, { method: 'POST' });
  assert.equal(r.status, 405);
});
