import { cpSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const destination = path.join(root, 'dist');

cpSync(path.join(root, 'download'), path.join(destination, 'download'), {
  recursive: true,
  filter: (source) => !/[\\/]\.(?:[^\\/]+)\.generating$/.test(source),
});

const protocolSource = path.join(root, 'server', 'docjr', 'protocols');
const protocolDestination = path.join(destination, 'server', 'docjr', 'protocols');
mkdirSync(protocolDestination, { recursive: true });
cpSync(protocolSource, protocolDestination, { recursive: true });

const scenarioSource = path.join(root, 'server', 'docjr', 'scenarios');
const scenarioDestination = path.join(destination, 'server', 'docjr', 'scenarios');
mkdirSync(scenarioDestination, { recursive: true });
for (const name of [
  'eval_scenarios.jsonl',
  'nigerian_eval_scenarios.jsonl',
  'minor_eval_scenarios.jsonl',
]) {
  cpSync(path.join(scenarioSource, name), path.join(scenarioDestination, name));
}
cpSync(
  path.join(root, 'server', 'test', 'fixtures'),
  path.join(destination, 'server', 'test', 'fixtures'),
  { recursive: true },
);
