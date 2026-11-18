import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { evaluateScenarios, readScenarioFiles } = require(path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'docjr',
  'src',
  'evaluation.cjs',
));

test('scenario metrics report confusion and both kinds of escalation error', async () => {
  const rows = [
    { scenario_id: 'A', description: 'urgent', protocol_reference: 'CPR-001', risk_level: 'life_threatening', requires_emergency_services: true, age_group: 'adult' },
    { scenario_id: 'B', description: 'minor', protocol_reference: 'BURNS-001', risk_level: 'minor', requires_emergency_services: false, age_group: 'adult' },
    { scenario_id: 'C', description: 'missed', protocol_reference: 'CHOKE-001', risk_level: 'emergency', requires_emergency_services: true, age_group: 'child' },
    { scenario_id: 'D', description: 'safe', protocol_reference: 'BITE-001', risk_level: 'minor', requires_emergency_services: false, age_group: 'adult' },
  ];
  const predictions = [
    { protocol: { protocol_id: 'CPR-001' }, safety: { must_escalate: true } },
    { protocol: { protocol_id: 'BURNS-001' }, safety: { must_escalate: true } },
    { protocol: null, safety: { must_escalate: false } },
    { protocol: { protocol_id: 'BITE-001' }, safety: { must_escalate: false } },
  ];
  const docjr = { async process() { return predictions.shift(); } };
  const result = await evaluateScenarios(docjr, rows);
  assert.equal(result.accuracyPercent, 75);
  assert.equal(result.missedEscalations.length, 1);
  assert.equal(result.falseEscalationPercent, 50);
  assert.equal(result.confusionMatrix['CHOKE-001'].UNCLEAR, 1);
  assert.equal(result.confusionMatrix['CPR-001']['CPR-001'], 1);
  assert.equal(result.confusionMatrix['BURNS-001']['BURNS-001'], 1);
});

test('held-out rows require reviewer/date metadata and duplicate IDs are rejected', () => {
  const rows = [
    '{"scenario_id":"H-1","description":"case","protocol_reference":"UNCLEAR","risk_level":"minor","requires_emergency_services":false,"age_group":"adult"}',
    '{"scenario_id":"H-1","description":"case","protocol_reference":"UNCLEAR","risk_level":"minor","requires_emergency_services":false,"age_group":"adult","reviewer":"Clinician","review_date":"2026-11-16"}',
    '{"scenario_id":"H-2","description":"case","protocol_reference":"UNCLEAR","risk_level":"minor","requires_emergency_services":false,"age_group":"adult","reviewer":"Clinician","review_date":"2026-02-31"}',
  ];
  const fs = require('node:fs');
  const os = require('node:os');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'firstminute-eval-test-'));
  const filePath = path.join(tempDir, 'heldout.jsonl');
  try {
    fs.writeFileSync(filePath, rows[0], 'utf8');
    assert.throws(() => readScenarioFiles([filePath], { requireClinicalReview: true }), /requires reviewer/);
    fs.writeFileSync(filePath, `${rows[1]}\n${rows[1]}\n`, 'utf8');
    assert.throws(() => readScenarioFiles([filePath], { requireClinicalReview: true }), /duplicate scenario_id/);
    fs.writeFileSync(filePath, rows[1], 'utf8');
    assert.equal(readScenarioFiles([filePath], { requireClinicalReview: true }).length, 1);
    fs.writeFileSync(filePath, rows[2], 'utf8');
    assert.throws(() => readScenarioFiles([filePath], { requireClinicalReview: true }), /requires reviewer/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
