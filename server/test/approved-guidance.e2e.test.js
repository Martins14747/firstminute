import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createTestDatabaseDirectory, removeTestDatabaseDirectory } from './test-db.js';

const PORT = process.env.TEST_APPROVED_GUIDANCE_PORT || '9797';
const BASE = `http://localhost:${PORT}`;
const SERVER_PATH = fileURLToPath(new URL('../server.js', import.meta.url));
const FIXTURE_DIR = fileURLToPath(new URL('./fixtures/approved-protocols/', import.meta.url));
const DB_DIR = createTestDatabaseDirectory();

let serverProc;

before(async () => {
  serverProc = spawn(process.execPath, ['--import', 'tsx', SERVER_PATH], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DB_DIR,
      FIRSTMINUTE_PUBLIC_ORIGIN: `https://firstminute.test:${PORT}`,
      PORT,
      LOG_LEVEL: 'error',
      FIRSTMINUTE_DOCJR_USE_LLM: 'false',
      FIRSTMINUTE_REFERENCE_LOOKUP: 'false',
      FIRSTMINUTE_EMERGENCY_PROTOCOLS_DIR: FIXTURE_DIR,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error('fixture server did not start');
});

after(async () => {
  if (serverProc && serverProc.exitCode === null) {
    const exited = new Promise(resolve => serverProc.once('exit', resolve));
    serverProc.kill();
    await exited;
  }
  removeTestDatabaseDirectory(DB_DIR);
});

class FixtureElement {
  constructor() {
    this.children = [];
    this.classList = { toggle() {} };
    this.style = {};
    this.dataset = {};
    this.listeners = {};
  }

  set textContent(value) {
    this.children = [];
    this._textContent = String(value);
  }

  get textContent() {
    return (this._textContent || '') + this.children
      .map(child => typeof child === 'string' ? child : child.textContent || '')
      .join('');
  }

  set innerHTML(value) { this._innerHTML = value; }
  get innerHTML() { return this._innerHTML || ''; }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; this._textContent = ''; }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  setAttribute() {}
  focus() {}
  querySelector(selector) {
    const className = selector.startsWith('.') ? selector.slice(1) : selector;
    return this.findByClassName(className);
  }

  findByClassName(className) {
    if ((this.className || '').split(/\s+/).includes(className)) return this;
    for (const child of this.children) {
      const match = child.findByClassName?.(className);
      if (match) return match;
    }
    return null;
  }

  findByText(text) {
    if (this.textContent === text) return this;
    for (const child of this.children) {
      const match = child.findByText?.(text);
      if (match) return match;
    }
    return null;
  }
}

async function renderEmergencyFromPage(id, categories, html, videoStatus = {
  status: 'blocked',
  cleared: false,
  escalation: { message: 'Call 112 now or go to the nearest hospital.' },
}) {
  const detail = new FixtureElement();
  let resolveVideoLookup;
  let videoLookupStarted = false;
  const videoLookupComplete = new Promise(resolve => { resolveVideoLookup = resolve; });
  const document = {
    body: { classList: { toggle() {} } },
    createElement: () => new FixtureElement(),
    createTextNode: text => ({ textContent: String(text) }),
    getElementById: elementId => elementId === 'detailContent' ? detail : null,
  };
  const context = vm.createContext({
    document,
    window: { speechSynthesis: { cancel() {}, speak() {} }, SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } } },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    EMERGENCIES: categories,
    URL,
    console,
    encodeURIComponent,
    fetch: url => {
      if (videoStatus && url.startsWith('/api/video-status/')) {
        videoLookupStarted = true;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => videoStatus,
        }).finally(resolveVideoLookup);
      }
      return fetch(new URL(url, BASE));
    },
    go() {},
    emIcon: () => '',
    openVideoModal() {},
    checkVideoButton() {},
    prefillReport() {},
  });
  const start = html.indexOf('function appendEmergencyList(');
  const end = html.indexOf('function prefillReport(name){', start);
  assert.ok(start >= 0 && end > start, 'emergency renderer functions should exist in the page');
  vm.runInContext(html.slice(start, end), context);
  await context.openEmergency(id);
  const firstGuidancePage = detail.findByClassName('guidance-step');
  const firstStepText = firstGuidancePage?.textContent || '';
  const stepCount = detail.findByClassName('journey-status')?.textContent || '';
  const nextStep = detail.findByText('Next step');
  if (nextStep?.listeners.click) {
    nextStep.listeners.click();
  }
  if (videoLookupStarted) {
    await videoLookupComplete;
    await new Promise(resolve => setImmediate(resolve));
  }
  return {
    text: detail.textContent,
    firstStepText,
    stepCount,
    metronome: detail.findByClassName('cpr-metronome')?.textContent || null,
    videoButtonPresent: Boolean(detail.findByClassName('video-btn')),
    videoButtonText: detail.findByClassName('video-btn')?.textContent || '',
  };
}

test('approved fixture API response renders reviewer metadata; drafts and missing protocols withhold instructions', async () => {
  const catalogueResponse = await fetch(`${BASE}/api/emergencies`);
  assert.equal(catalogueResponse.status, 200);
  const catalogue = await catalogueResponse.json();
  const cpr = catalogue.emergencies.find(item => item.id === 'cpr');
  assert.equal(cpr.publication_status.status, 'approved');
  assert.equal(cpr.publication_status.reviewer, 'Fixture Reviewer, Test Clinician');
  assert.equal(cpr.publication_status.review_date, '2026-03-03');
  assert.equal(cpr.guidance_available, true);

  const approvedResponse = await fetch(`${BASE}/api/emergencies/cpr`);
  assert.equal(approvedResponse.status, 200);
  const approved = await approvedResponse.json();
  assert.equal(approved.guidance.ordered_instructions[0].instruction,
    'FIXTURE APPROVED INSTRUCTION — synthetic test text only.');
  assert.equal(approved.publication_status.reviewer, 'Fixture Reviewer, Test Clinician');
  assert.equal(approved.publication_status.review_date, '2026-03-03');

  const htmlResponse = await fetch(`${BASE}/firstminute.html`);
  assert.equal(htmlResponse.status, 200);
  const html = await htmlResponse.text();
  const approvedUi = await renderEmergencyFromPage('cpr', catalogue.emergencies, html);
  assert.match(approvedUi.text, /Reviewed by Fixture Reviewer, Test Clinician on 2026-03-03/);
  assert.match(approvedUi.firstStepText, /FIXTURE APPROVED INSTRUCTION/);
  assert.match(approvedUi.stepCount, /Step 1 — 1 of 2/);
  assert.match(approvedUi.metronome, /CPR compression timer/);
  assert.match(approvedUi.metronome, /100-120 bpm/);
  assert.doesNotMatch(approvedUi.metronome, /instruction|how to|step/i);
  assert.equal(approvedUi.videoButtonPresent, false, 'uncleared video controls stay hidden');
  const clearedVideoUi = await renderEmergencyFromPage('cpr', catalogue.emergencies, html, {
    status: 'ready',
    cleared: true,
    clearance: {
      reviewer: {
        name: 'Fixture Media Reviewer',
        credentials: 'Test-only',
        review_date: '2026-03-03',
      },
    },
  });
  assert.equal(clearedVideoUi.videoButtonPresent, true);
  assert.match(clearedVideoUi.videoButtonText, /Video reviewed by Fixture Media Reviewer \(Test-only\) on 2026-03-03/);

  const draftResponse = await fetch(`${BASE}/api/emergencies/bleeding`);
  const draft = await draftResponse.json();
  assert.equal(draft.guidance, null);
  const draftUi = await renderEmergencyFromPage('bleeding', catalogue.emergencies, html);
  assert.match(draftUi.text, /Call 112 now/);
  assert.doesNotMatch(draftUi.text, /FIXTURE DRAFT INSTRUCTION/);
  assert.equal(draftUi.metronome, null);

  const missingResponse = await fetch(`${BASE}/api/emergencies/head`);
  const missing = await missingResponse.json();
  assert.equal(missing.guidance, null);
  assert.equal(missing.publication_status.status, 'not_available');
  const missingUi = await renderEmergencyFromPage('head', catalogue.emergencies, html);
  assert.match(missingUi.text, /nearest hospital/i);
  assert.doesNotMatch(missingUi.text, /FIXTURE APPROVED INSTRUCTION|FIXTURE DRAFT INSTRUCTION/);
  assert.equal(missingUi.metronome, null);
});
