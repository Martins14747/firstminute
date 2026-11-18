// test/lib.test.js — Unit tests for lib layer (router, http, db, videoStore).

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from '../lib/router.ts';
import { haversine, pathId } from '../lib/http.ts';
import { createTestDatabaseDirectory, removeTestDatabaseDirectory } from './test-db.js';

const TEST_DB_DIR = createTestDatabaseDirectory();
process.env.DB_DIR = TEST_DB_DIR;
const { config } = await import('../config.ts');
const {
  createIncident, getIncident, listIncidents, updateIncident, deleteIncident,
  createReminder, getReminder, listReminders, deleteReminder, markReminderDelivered, _reset,
  createSession, getSessionByTokenHash, pruneExpiredData,
} = await import('../lib/db.ts');
const {
  isReady, isGenerating, isKnownVideo, getStatus, listAll, readyCount, _resetJobs,
} = await import('../lib/videoStore.js');

after(() => removeTestDatabaseDirectory(TEST_DB_DIR));

test('db tests use a temporary isolated DB_DIR', () => {
  assert.equal(config.dataDir, TEST_DB_DIR);
  assert.notEqual(config.dataDir, new URL('../data/', import.meta.url).pathname);
});

// ---------- Router ----------
test('router: static path match', () => {
  const r = new Router();
  let called = false;
  r.get('/api/health', () => { called = true; });
  const m = r.match('GET', '/api/health');
  assert.ok(m);
  m.route.handler();
  assert.ok(called);
});

test('router: param path match', () => {
  const r = new Router();
  r.get('/api/emergencies/:id', () => {});
  const m = r.match('GET', '/api/emergencies/cpr');
  assert.ok(m);
  assert.equal(m.params.id, 'cpr');
});

test('router: catch-all wildcard /* matches any subpath', () => {
  const r = new Router();
  r.get('/*', () => {});
  assert.ok(r.match('GET', '/firstminute.html'));
  assert.ok(r.match('GET', '/css/style.css'));
  assert.ok(r.match('GET', '/'));
  assert.ok(r.match('GET', '/videos/cpr.mp4'));
});

test('router: wildcard does NOT shadow exact routes registered first', () => {
  const r = new Router();
  r.get('/api/health', () => 'health');
  r.get('/*', () => 'static');
  assert.equal(r.match('GET', '/api/health').route.handler(), 'health');
  assert.equal(r.match('GET', '/index.html').route.handler(), 'static');
});

test('router: method mismatch returns null (→ 405 in dispatch)', () => {
  const r = new Router();
  r.post('/api/doctor', () => {});
  assert.equal(r.match('GET', '/api/doctor'), null);
  assert.ok(r.match('POST', '/api/doctor'));
});

test('router: no match returns null', () => {
  const r = new Router();
  r.get('/api/health', () => {});
  assert.equal(r.match('GET', '/nope'), null);
});

test('router: compile rejects path traversal chars in :id', () => {
  const r = new Router();
  r.get('/api/incidents/:id', () => {});
  // Only [A-Za-z0-9_-] allowed, so ../etc is not a match
  assert.equal(r.match('GET', '/api/incidents/../etc/passwd'), null);
});

// ---------- http helpers ----------
test('http: haversine distance', () => {
  const d = haversine(9.0764, 7.4838, 9.0764, 7.4838); // same point
  assert.ok(d < 1);
  const lagosToAbuja = haversine(6.5146, 3.3739, 9.0764, 7.4838);
  assert.ok(lagosToAbuja > 500 && lagosToAbuja < 1000, `Lagos-Abuja ~800km, got ${lagosToAbuja}`);
});

test('http: pathId rejects unsafe chars', () => {
  assert.equal(pathId('/api/incidents/abc-123', '/api/incidents/'), 'abc-123');
  assert.equal(pathId('/api/incidents/../etc', '/api/incidents/'), null);
  assert.equal(pathId('/api/incidents/a b', '/api/incidents/'), null);
  assert.equal(pathId('/api/other/x', '/api/incidents/'), null);
});

// ---------- db (incidents) ----------
test('db: incident CRUD lifecycle', () => {
  _reset();
  const ownerId = 'owner-a';
  const inc = createIncident({ type: 'bleeding', severity: 'high', description: 'test cut' }, ownerId);
  assert.ok(inc.id);
  assert.equal(inc.type, 'bleeding');
  assert.equal(inc.severity, 'high');
  assert.equal(inc.status, 'reported');

  const fetched = getIncident(inc.id, ownerId);
  assert.deepEqual(fetched, inc);

  const updated = updateIncident(inc.id, { status: 'resolved', victims: 3 }, ownerId);
  assert.equal(updated.status, 'resolved');
  assert.equal(updated.victims, 3);

  const listed = listIncidents(ownerId);
  assert.equal(listed.length, 1);
  assert.equal(getIncident(inc.id, 'owner-b'), null);
  assert.equal(listIncidents('owner-b').length, 0);

  assert.equal(deleteIncident(inc.id, ownerId), true);
  assert.equal(getIncident(inc.id, ownerId), null);
  assert.equal(deleteIncident(inc.id, ownerId), false);
});

test('db: incident field validation', () => {
  _reset();
  const inc = createIncident({
    type: 'x'.repeat(100), severity: 'invalid', victims: -5, description: 'd'.repeat(5000),
  }, 'owner-a');
  assert.ok(inc.type.length <= 50, 'type truncated');
  assert.equal(inc.severity, 'med', 'invalid severity → med');
  assert.equal(inc.victims, 1, 'negative victims → 1');
  assert.ok(inc.description.length <= 2000, 'description truncated');
});

// ---------- db (reminders) ----------
test('db: reminder CRUD lifecycle', () => {
  _reset();
  const ownerId = 'owner-a';
  const rem = createReminder({ title: 'Check patient', emergencyType: 'burns', dueAt: 1234567890 }, ownerId);
  assert.ok(rem.id);
  assert.equal(rem.delivered, false);

  const marked = markReminderDelivered(rem.id, ownerId);
  assert.equal(marked.delivered, true);

  assert.equal(getReminder(rem.id, 'owner-b'), null);
  assert.equal(listReminders('owner-b').length, 0);
  assert.equal(deleteReminder(rem.id, ownerId), true);
  assert.equal(getReminder(rem.id, ownerId), null);
  assert.equal(deleteReminder(rem.id, ownerId), false);
});

test('db: expired patient data and sessions are pruned', () => {
  _reset();
  const ownerId = 'owner-retention';
  const incident = createIncident({ type: 'other' }, ownerId);
  const reminder = createReminder({ title: 'Follow up' }, ownerId);
  const session = createSession('expired-session-hash');
  const now = Date.now();
  incident.createdAt = now - config.incidentRetentionMs - 1;
  reminder.createdAt = now - config.reminderRetentionMs - 1;
  session.expiresAt = now - 1;

  assert.deepEqual(pruneExpiredData(now), {
    incidents: 1,
    reminders: 1,
    sessions: 1,
    legacyIncidents: 0,
    legacyReminders: 0,
    reporterFields: 0,
    invalidRecords: 0,
  });
  assert.deepEqual(listIncidents(ownerId), []);
  assert.deepEqual(listReminders(ownerId), []);
  assert.equal(getSessionByTokenHash('expired-session-hash', now), null);
});

test('db: unowned legacy records are quarantined, private, and expire by retention policy', () => {
  const now = Date.now();
  const legacyIncident = {
    id: 'legacy-incident',
    type: 'bleeding',
    description: 'legacy detail',
    reporterName: 'legacy name',
    createdAt: now,
  };
  const legacyReminder = {
    id: 'legacy-reminder',
    title: 'legacy follow up',
    createdAt: now,
  };
  fs.writeFileSync(path.join(config.dataDir, 'db.json'), JSON.stringify({
    incidents: [legacyIncident, null],
    reminders: [legacyReminder],
    sessions: [],
  }));
  _reset({ preserveFile: true });

  const migrated = pruneExpiredData(now);
  assert.equal(migrated.legacyIncidents, 0);
  assert.equal(migrated.legacyReminders, 0);
  assert.equal(migrated.reporterFields, 1);
  assert.equal(migrated.invalidRecords, 1);
  assert.deepEqual(listIncidents('new-owner'), []);
  assert.deepEqual(listReminders('new-owner'), []);

  const quarantined = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'db.json'), 'utf8'));
  assert.deepEqual(quarantined.incidents, []);
  assert.deepEqual(quarantined.reminders, []);
  assert.equal(quarantined.legacyIncidents[0].description, 'legacy detail');
  assert.equal('reporterName' in quarantined.legacyIncidents[0], false);
  assert.equal(quarantined.legacyReminders[0].title, 'legacy follow up');

  const expired = pruneExpiredData(now + config.incidentRetentionMs + 1);
  assert.equal(expired.legacyIncidents, 1);
  assert.equal(expired.legacyReminders, 1);
});

// ---------- videoStore ----------
test('videoStore: known + unknown ids', () => {
  assert.ok(isKnownVideo('cpr'));
  assert.ok(isKnownVideo('snake'));
  assert.ok(!isKnownVideo('nonexistent'));
});

test('videoStore: cached videos remain blocked without catalog clearance', () => {
  assert.equal(isReady('cpr'), false);
});

test('videoStore: getStatus blocks cached videos until cleared', () => {
  const s = getStatus('cpr');
  assert.equal(s.status, 'blocked');
  assert.equal(s.cleared, false);
});

test('videoStore: getStatus for unknown id', () => {
  const s = getStatus('nonexistent');
  assert.equal(s.status, 'unknown');
});

test('videoStore: listAll hides videos without clearance', () => {
  const list = listAll();
  assert.deepEqual(list, []);
  assert.equal(readyCount(), 0);
});

test('videoStore: not generating when no marker', () => {
  assert.equal(isGenerating('burns'), false);
});
