import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocJr } from '../server/docjr/src/orchestrator.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCJR_DIR = path.join(ROOT, 'server', 'docjr');
const require = createRequire(import.meta.url);
const { evaluateScenarios, readScenarioFiles } = require(path.join(DOCJR_DIR, 'src', 'evaluation.cjs'));
const dataset = process.argv[2];

if (dataset !== 'regression' && dataset !== 'heldout') {
  throw new Error('Usage: node scripts/evaluate-classification.mjs regression|heldout');
}

let files;
let requireClinicalReview = false;
if (dataset === 'regression') {
  files = [
    path.join(DOCJR_DIR, 'scenarios', 'eval_scenarios.jsonl'),
    path.join(DOCJR_DIR, 'scenarios', 'nigerian_eval_scenarios.jsonl'),
    path.join(DOCJR_DIR, 'scenarios', 'minor_eval_scenarios.jsonl'),
  ];
} else {
  const heldoutDir = path.join(DOCJR_DIR, 'scenarios', 'heldout');
  files = (await import('node:fs')).readdirSync(heldoutDir)
    .filter((name) => name.endsWith('.jsonl'))
    .sort()
    .map((name) => path.join(heldoutDir, name));
  if (!files.length) throw new Error(`No clinician-labeled .jsonl files found in ${heldoutDir}`);
  requireClinicalReview = true;
}

const scenarios = readScenarioFiles(files, { requireClinicalReview });
if (!scenarios.length) throw new Error(`No scenarios found for the ${dataset} dataset`);
const result = await evaluateScenarios(new DocJr({ useLLM: false }), scenarios);
console.log(JSON.stringify({ dataset, ...result }, null, 2));
