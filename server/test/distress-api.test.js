import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTestDatabaseDirectory, removeTestDatabaseDirectory } from './test-db.js';

const PORT = process.env.TEST_DISTRESS_PORT || '9783';
const BASE = `http://localhost:${PORT}`;
const SERVER_PATH = fileURLToPath(new URL('../server.js', import.meta.url));
const DB_DIR = createTestDatabaseDirectory();
let serverProc;
let serverOutput = '';

before(async () => {
  serverProc = spawn(process.execPath, ['--import', 'tsx', SERVER_PATH], {
    env: {
      ...process.env,
      DB_DIR,
      NODE_ENV: 'production',
      PORT,
      LOG_LEVEL: 'error',
      FIRSTMINUTE_PUBLIC_ORIGIN: BASE,
      USER_WEB_URL: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (chunk) => { serverOutput += chunk.toString(); });
  serverProc.stderr.on('data', (chunk) => { serverOutput += chunk.toString(); });
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!ready) throw new Error(`test server did not start: ${serverOutput}`);
});

after(async () => {
  if (serverProc && serverProc.exitCode === null) {
    const exited = new Promise((resolve) => serverProc.once('exit', resolve));
    serverProc.kill();
    await exited;
  }
  removeTestDatabaseDirectory(DB_DIR);
});

test('alerts are hosted by the separate services while first-aid and 112 remain public', async () => {
  assert.equal((await fetch(`${BASE}/api/distress/setup`)).status, 404);
  assert.equal((await fetch(`${BASE}/api/agency/alerts`)).status, 404);
  assert.equal((await fetch(`${BASE}/dashboard`)).status, 404);
  const sos = await fetch(`${BASE}/sos`, { redirect: 'manual' });
  assert.equal(sos.status, 503);
  assert.equal(sos.headers.get('location'), null);
  const page = await fetch(`${BASE}/firstminute.html`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /href="tel:112"/);
  assert.match(html, /href="\/sos">Open SOS<\/a>/);
  assert.equal((await fetch(`${BASE}/api/emergencies`)).status, 200);
});
