import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProtocolEngine } from '../docjr/src/protocol_engine.ts';
import { createTestDatabaseDirectory, removeTestDatabaseDirectory } from './test-db.js';

const PORT = process.env.TEST_PUBLICATION_PORT || '9788';
const BASE = `http://localhost:${PORT}`;
const SERVER_PATH = fileURLToPath(new URL('../server.js', import.meta.url));
const DB_DIR = createTestDatabaseDirectory();

let serverProc;

before(async () => {
  serverProc = spawn(process.execPath, ['--import', 'tsx', SERVER_PATH], {
    env: {
      ...process.env,
      DB_DIR,
      NODE_ENV: 'production',
      FIRSTMINUTE_PUBLIC_ORIGIN: `https://firstminute.test:${PORT}`,
      PORT,
      LOG_LEVEL: 'error',
      FIRSTMINUTE_DOCJR_USE_LLM: 'false',
      FIRSTMINUTE_REFERENCE_LOOKUP: 'false',
      FIRSTMINUTE_ALLOW_DRAFT_PROTOCOLS: 'true',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  for (let i = 0; i < 120; i++) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('production server did not start');
});

after(async () => {
  if (serverProc && serverProc.exitCode === null) {
    const exited = new Promise(resolve => serverProc.once('exit', resolve));
    serverProc.kill();
    await exited;
  }
  removeTestDatabaseDirectory(DB_DIR);
});

test('approved protocols require a named reviewer and a valid ISO review date', () => {
  const engine = new ProtocolEngine();
  const protocol = {
    protocol_id: 'TEST-001',
    emergency_category: 'test',
    title: 'Test protocol',
    description: 'Test description',
    applicable_age_groups: ['adult'],
    recognition_questions: [],
    observable_symptoms: [],
    immediate_safety_warnings: [],
    ordered_instructions: [],
    actions_to_avoid: [],
    escalation_conditions: [],
    equipment_requirements: [],
    approved_alternatives: [],
    follow_up_requirements: [],
    source_references: [{
      source: 'Test',
      document: 'Fixture',
      section: 'Test',
      url: 'https://example.test/source',
      licence: 'Test-only',
      citation: 'Fixture',
    }],
    reviewer: {
      name: 'Test Reviewer',
      qualification: 'Test-only',
      institution: 'Test',
      review_date: '2026-06-20',
    },
    version: '1.0.0',
    last_review_date: 'TBD',
    publication_status: {
      status: 'approved',
      reviewer: 'Clinical Reviewer',
      review_date: '2026-06-20',
    },
  };

  assert.doesNotThrow(() => engine._validate(protocol));
  assert.throws(() => engine._validate({
    ...protocol,
    publication_status: { ...protocol.publication_status, reviewer: null },
  }), /must have a reviewer/);
  assert.throws(() => engine._validate({
    ...protocol,
    publication_status: { ...protocol.publication_status, review_date: '2026-02-31' },
  }), /valid ISO review_date/);
});

test('a protocol missing its publication reviewer is rejected during engine startup', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'firstminute-invalid-protocol-'));
  try {
    const protocol = JSON.parse(readFileSync(
      new URL('./fixtures/approved-protocols/CPR-FIXTURE-001.json', import.meta.url),
      'utf8',
    ));
    delete protocol.publication_status.reviewer;
    writeFileSync(path.join(directory, 'missing-reviewer.json'), JSON.stringify(protocol));
    assert.throws(() => new ProtocolEngine(directory), /reviewer/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('production emergency API serves approved guides and always includes escalation', async () => {
  const catalogueResponse = await fetch(`${BASE}/api/emergencies`);
  assert.equal(catalogueResponse.status, 200);
  const catalogue = await catalogueResponse.json();

  for (const emergency of catalogue.emergencies) {
    const response = await fetch(`${BASE}/api/emergencies/${emergency.id}`);
    assert.equal(response.status, 200);
    const body = await response.json();
    if (body.publication_status.status === 'approved') {
      assert.ok(body.guidance, `${emergency.id} should expose its approved guidance`);
      assert.equal(body.publication_status.reviewer, 'Dr. Olawale Ogunlana');
      assert.equal(body.publication_status.review_date, '2026-11-04');
    } else {
      assert.equal(body.guidance, null, `${emergency.id} without an approved protocol must not expose guidance`);
    }
    assert.match(body.escalation.message, /call 112 now/i);
    assert.match(body.escalation.message, /nearest hospital/i);
    assert.deepEqual(body.escalation.actions.map(action => action.label), [
      'Call 112 now',
      'Find nearest hospital',
    ]);
  }

  const bleedingResponse = await fetch(`${BASE}/api/emergencies/bleeding`);
  const bleeding = await bleedingResponse.json();
  assert.equal(bleeding.publication_status.status, 'approved');
  assert.ok(bleeding.guidance.ordered_instructions.some(({ instruction }) =>
    /Apply firm direct pressure on the wound/i.test(instruction)));
});

test('production UI has no embedded draft steps and contains a nonblank escalation fallback', async () => {
  const response = await fetch(`${BASE}/firstminute.html`);
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.match(html, /\/api\/emergencies\//);
  assert.match(html, /This guide has not been approved for use yet/i);
  assert.match(html, /Call 112 now/i);
  assert.match(html, /Find nearest hospital/i);
  assert.match(html, /result\.publication_status\?\.status === 'approved' && result\.guidance/);
  assert.match(html, /Reviewed by '\+result\.publication_status\.reviewer\+' on '\+result\.publication_status\.review_date/);
  assert.doesNotMatch(html, /Use a clean cloth, gauze or clothing and press firmly directly on the wound/i);
  const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .find((match) => match[1].trim());
  assert.ok(script, 'frontend script should be present');
  assert.doesNotThrow(() => new Function(script[1]), 'frontend script should parse');
});
