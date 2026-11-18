import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

if (process.env.FIRSTMINUTE_RUN_LLM_EVAL !== '1') {
  throw new Error('Set FIRSTMINUTE_RUN_LLM_EVAL=1 to opt in to provider-backed scoring.');
}
const baseUrl = process.env.ZAI_BASE_URL?.trim();
const apiKey = process.env.ZAI_API_KEY?.trim();
if (!baseUrl || !apiKey) {
  throw new Error('Set ZAI_BASE_URL and ZAI_API_KEY in the environment; credentials are never printed.');
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCJR_DIR = path.join(ROOT, 'server', 'docjr');
const REPORT_PATH = path.join(ROOT, 'CLASSIFICATION-LLM-EVALUATION.md');
const require = createRequire(import.meta.url);
const { evaluateScenarios, readScenarioFiles } = require(path.join(DOCJR_DIR, 'src', 'evaluation.cjs'));
const scenarios = readScenarioFiles([
  path.join(DOCJR_DIR, 'scenarios', 'eval_scenarios.jsonl'),
  path.join(DOCJR_DIR, 'scenarios', 'nigerian_eval_scenarios.jsonl'),
  path.join(DOCJR_DIR, 'scenarios', 'minor_eval_scenarios.jsonl'),
]);
const tempConfigDir = mkdtempSync(path.join(os.tmpdir(), 'firstminute-llm-eval-'));
const originalDirectory = process.cwd();

try {
  writeFileSync(path.join(tempConfigDir, '.z-ai-config'), JSON.stringify({ baseUrl, apiKey }), {
    encoding: 'utf8',
    flag: 'wx',
    mode: 0o600,
  });
  process.chdir(tempConfigDir);
  const { DocJr } = await import('../server/docjr/src/orchestrator.ts');
  const llm = require(path.join(DOCJR_DIR, 'src', 'llm_client.cjs'));
  const docjr = new DocJr({
    useLLM: true,
    classify: (text) => llm.classify(text, { maxRetries: 0 }),
  });
  const result = await evaluateScenarios(docjr, scenarios);
  const report = [
    '# LLM-enabled classification evaluation',
    '',
    `- Regression cases: ${result.total}`,
    `- Exact protocol matches: ${result.correct}/${result.total} (${result.accuracyPercent}%)`,
    `- Required emergency escalations: ${result.requiredEscalations}`,
    `- Missed escalations: ${result.missedEscalations.length}`,
    `- Non-required cases: ${result.nonRequiredEscalations}`,
    `- False escalations: ${result.falseEscalations.length} (${result.falseEscalationPercent}%)`,
    `- Requests with valid LLM classifications: ${result.llmUsed}/${result.llmAttempts}`,
    `- Provider classification failures/fallbacks: ${result.llmFailures}`,
    '',
    '## Confusion matrix',
    '',
    '```json',
    JSON.stringify(result.confusionMatrix, null, 2),
    '```',
    '',
    '## Escalation errors',
    '',
    `- Missed: ${result.missedEscalations.join(', ') || 'none'}`,
    `- False: ${result.falseEscalations.join(', ') || 'none'}`,
    '',
    'This opt-in report scores synthetic regression examples only. It is not clinical validation.',
    '',
  ].join('\n');
  writeFileSync(REPORT_PATH, report, 'utf8');
  console.log(`Wrote ${path.relative(ROOT, REPORT_PATH)}; valid LLM classifications ${result.llmUsed}/${result.llmAttempts}; provider credentials were not included.`);
} finally {
  process.chdir(originalDirectory);
  rmSync(tempConfigDir, { recursive: true, force: true });
}
