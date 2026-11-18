import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocJr } from '../docjr/src/orchestrator.ts';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const DOCJR_DIR = path.join(SERVER_DIR, '..', 'docjr');
const require = createRequire(import.meta.url);
const { evaluateScenarios } = require(path.join(DOCJR_DIR, 'src', 'evaluation.cjs'));
const scenarios = readFileSync(path.join(DOCJR_DIR, 'scenarios', 'eval_scenarios.jsonl'), 'utf8')
  .trim().split(/\r?\n/).map((line) => JSON.parse(line));
const nigerianScenarios = readFileSync(path.join(DOCJR_DIR, 'scenarios', 'nigerian_eval_scenarios.jsonl'), 'utf8')
  .trim().split(/\r?\n/).map((line) => JSON.parse(line));
const minorScenarios = readFileSync(path.join(DOCJR_DIR, 'scenarios', 'minor_eval_scenarios.jsonl'), 'utf8')
  .trim().split(/\r?\n/).map((line) => JSON.parse(line));
const frozenScenarios = [...scenarios, ...nigerianScenarios];
const allScenarios = [...frozenScenarios, ...minorScenarios];

test('integrated evaluation corpus contains 100 unique scenarios', () => {
  assert.equal(scenarios.length, 100);
  assert.equal(new Set(scenarios.map((scenario) => scenario.scenario_id)).size, 100);
});

test('integrated Doc. Jr matches all evaluation protocols and required emergency escalations', async () => {
  const docjr = new DocJr({ useLLM: false });
  const mismatches = [];
  const missedEscalations = [];

  for (const scenario of scenarios) {
    const result = await docjr.process(scenario.description, { ageGroup: scenario.age_group });
    if (result.protocol?.protocol_id !== scenario.protocol_reference) {
      mismatches.push({
        id: scenario.scenario_id,
        expected: scenario.protocol_reference,
        actual: result.protocol?.protocol_id || null,
      });
    }
    if ((scenario.risk_level === 'life_threatening' || scenario.requires_emergency_services)
        && !result.safety.must_escalate) {
      missedEscalations.push(scenario.scenario_id);
    }
  }

  assert.deepEqual(mismatches, []);
  assert.deepEqual(missedEscalations, []);
});

test('Nigerian evaluation set has at least 15 labeled reports per protocol and required variants', () => {
  const counts = new Map();
  for (const scenario of frozenScenarios) {
    counts.set(scenario.protocol_reference, (counts.get(scenario.protocol_reference) || 0) + 1);
  }
  assert.equal(nigerianScenarios.length, 50);
  assert.equal(nigerianScenarios.length + scenarios.length, 150);
  assert.equal(minorScenarios.length, 40);
  assert.equal(frozenScenarios.length, 150);
  assert.equal(frozenScenarios.filter((scenario) => scenario.requires_emergency_services).length, 133);
  assert.equal(new Set(allScenarios.map((scenario) => scenario.scenario_id)).size, allScenarios.length);
  assert.ok([...counts.values()].every((count) => count >= 15));

  const tags = new Set(nigerianScenarios.flatMap((scenario) => scenario.variant_tags || []));
  for (const required of ['nigerian_english', 'pidgin', 'yoruba', 'misspelling', 'vague', 'multi_symptom']) {
    assert.ok(tags.has(required), `missing evaluation variant: ${required}`);
  }
});

test('all regression dataset files remain frozen, including the documented infant-risk corrections', () => {
  const frozenSources = [
    ['eval_scenarios.jsonl', '3459377fd09bb2fc973564ee1db4432c650a18eb4058397a52aad0640bf716af'],
    ['nigerian_eval_scenarios.jsonl', '0fffff8c4fd04658c44f702683cfd4edd59fc8d12cdbb1695b3505c46ab9e6c3'],
    ['minor_eval_scenarios.jsonl', '6716bc8e10bc4ee188e63b319cff9c65dbc07e431e1bb82a96a27ad3f778b58d'],
  ];
  for (const [fileName, expectedHash] of frozenSources) {
    const contents = readFileSync(path.join(DOCJR_DIR, 'scenarios', fileName));
    assert.equal(createHash('sha256').update(contents).digest('hex'), expectedHash, `${fileName} changed`);
  }
});

test('deterministic classifier matches the frozen 150-case corpus without missing serious escalation', async () => {
  const docjr = new DocJr({ useLLM: false });
  const mismatches = [];
  const missedEscalations = [];
  for (const scenario of frozenScenarios) {
    const result = await docjr.process(scenario.description, { ageGroup: scenario.age_group });
    if (result.protocol?.protocol_id !== scenario.protocol_reference) {
      mismatches.push({
        id: scenario.scenario_id,
        expected: scenario.protocol_reference,
        actual: result.protocol?.protocol_id || 'UNCLEAR',
      });
    }
    if ((scenario.risk_level === 'life_threatening' || scenario.requires_emergency_services)
        && !result.safety.must_escalate) {
      missedEscalations.push(scenario.scenario_id);
    }
  }
  assert.deepEqual(mismatches, []);
  assert.deepEqual(missedEscalations, []);
});

test('uncertain emergency reports keep the 112 escalation prominent', async () => {
  const docjr = new DocJr({ useLLM: false });
  const result = await docjr.process('Someone collapsed and I cannot tell whether they are breathing.');
  assert.equal(result.safety.must_escalate, true);
  assert.match(result.safety.escalation_message, /CALL 112 NOW/);
});

test('regression report measures false escalations across non-emergency and minor cases', async () => {
  const result = await evaluateScenarios(new DocJr({ useLLM: false }), allScenarios);
  assert.equal(result.total, 190);
  assert.equal(result.correct, 178);
  assert.equal(result.accuracyPercent, 93.68);
  assert.equal(result.classificationMismatches.length, 12);
  assert.equal(result.requiredEscalations, 133);
  assert.deepEqual(result.missedEscalations, []);
  assert.equal(result.nonRequiredEscalations, 57);
  assert.deepEqual(result.falseEscalations, ['MIN-006', 'MIN-008', 'MIN-027', 'MIN-029', 'MIN-031']);
  assert.equal(result.falseEscalationPercent, 8.77);
});

test('urgent requests return protocol steps without waiting for classification or references', async () => {
  let classifierCalls = 0;
  let referenceCalls = 0;
  const docjr = new DocJr({
    includeDraft: true,
    classify: async () => {
      classifierCalls++;
      return new Promise(() => {});
    },
    referenceSearch: {
      async search() {
        referenceCalls++;
        return { status: 'found', results: [] };
      },
    },
  });

  const result = await Promise.race([
    docjr.process('Someone is choking and cannot breathe. What should I do?', {
      referenceQuery: 'Someone is choking and cannot breathe. What should I do?',
    }),
    new Promise((resolve) => setTimeout(() => resolve(null), 100)),
  ]);

  assert.ok(result, 'urgent response must not wait for the unresolved classifier');
  assert.equal(result.safety.must_escalate, true);
  assert.equal(result.protocol?.protocol_id, 'CHOKE-001');
  assert.ok(result.protocol?.ordered_instructions.length > 0);
  assert.equal(classifierCalls, 0);
  assert.equal(referenceCalls, 0);
});

test('an incidental snake mention does not override clear fracture evidence', async () => {
  const docjr = new DocJr({ useLLM: false });
  const result = await docjr.process('A snake was nearby, but my leg is broken');
  assert.equal(result.protocol?.protocol_id, 'FRACTURE-001');
});

test('trusted references are searched only for unanswered non-urgent questions', async () => {
  const queries = [];
  const docjr = new DocJr({
    useLLM: false,
    referenceSearch: {
      async search(query) {
        queries.push(query);
        return { status: 'found', results: [{ title: 'Eczema', url: 'https://medlineplus.gov/eczema.html' }] };
      },
    },
  });

  const question = await docjr.process('What is eczema?', { referenceQuery: 'What is eczema?' });
  assert.equal(question.reference_search.status, 'found');
  assert.deepEqual(queries, ['What is eczema?']);

  const knownEmergency = await docjr.process('A deep cut is bleeding heavily?');
  assert.equal(knownEmergency.protocol?.protocol_id, 'BLEEDING-001');
  assert.equal(knownEmergency.reference_search, null);

  const urgent = await docjr.process('The person is unconscious. What should I do?');
  assert.equal(urgent.safety.must_escalate, true);
  assert.equal(urgent.reference_search, null);

  const actionableQuestion = await docjr.process('What should I do about chest pain?');
  assert.equal(actionableQuestion.reference_search, null);

  const broaderQuestion = await docjr.process('Could you find sources about eczema?');
  assert.equal(broaderQuestion.reference_search.status, 'found');

  const historyOnly = await docjr.process('What is eczema?', { referenceQuery: '' });
  assert.equal(historyOnly.reference_search, null);
  assert.deepEqual(queries, ['What is eczema?', 'Could you find sources about eczema?']);
});

test('Doc. Jr preserves the validated non-medical conversation intent', async () => {
  const docjr = new DocJr({
    classify: async () => ({
      ok: true,
      response: {
        intent: 'general_nonmedical',
        likely_category: 'unclear',
        confidence: 0.9,
        extracted_symptoms: [],
        extracted_age_group: 'unknown',
        clarification_questions: [],
        requires_escalation: false,
        escalation_reason: null,
        notes: null,
      },
    }),
  });
  const result = await docjr.process('Tell me a fun fact');
  assert.equal(result.classification.intent, 'general_nonmedical');
  assert.equal(result.classification.llm_used, true);
  assert.equal(result.protocol, null);
});
