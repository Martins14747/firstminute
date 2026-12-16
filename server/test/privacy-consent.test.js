import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CONSENT_SCRIPT = fileURLToPath(new URL('../../download/privacy-consent.js', import.meta.url));
const source = fs.readFileSync(CONSENT_SCRIPT, 'utf8');
const UI_SOURCE = fs.readFileSync(fileURLToPath(new URL('../../download/firstminute.html', import.meta.url)), 'utf8');

function createStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

function loadConsent(storage) {
  const window = { localStorage: storage };
  vm.runInNewContext(source, { window });
  return window.FirstMinutePrivacyConsent;
}

test('AI privacy consent is remembered locally and can be cleared', () => {
  const storage = createStorage();
  const firstPage = loadConsent(storage);

  assert.equal(firstPage.hasAccepted(), false);
  assert.equal(firstPage.accept(), true);
  assert.equal(firstPage.hasAccepted(), true);

  const nextPage = loadConsent(storage);
  assert.equal(nextPage.hasAccepted(), true);
  assert.equal(nextPage.forget(), true);
  assert.equal(loadConsent(storage).hasAccepted(), false);
});

test('updated voice-input notice requires fresh consent from previous AI users', () => {
  const values = new Map([['firstminute_ai_privacy_consent_v1', 'accepted']]);
  const storage = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const consent = loadConsent(storage);

  assert.equal(consent.hasAccepted(), false);
  assert.equal(consent.accept(), true);
  assert.equal(consent.hasAccepted(), true);
});

test('AI privacy consent remains usable for the current page when storage is unavailable', () => {
  const consent = loadConsent({
    getItem() { throw new Error('storage disabled'); },
    setItem() { throw new Error('storage disabled'); },
    removeItem() { throw new Error('storage disabled'); },
  });

  assert.equal(consent.hasAccepted(), false);
  assert.equal(consent.accept(), false);
  assert.equal(consent.hasAccepted(), true);
  assert.equal(consent.forget(), false);
  assert.equal(consent.hasAccepted(), false);
});

test('doctor chat and image analysis both check consent before making their API request', () => {
  assert.match(UI_SOURCE, /if\(!requireAiPrivacyConsent\('doctorPrivacyNotice', 'doctorPrivacyAck'\)\) return;/);
  assert.match(UI_SOURCE, /if\(!requireAiPrivacyConsent\('cameraPrivacyNotice', 'cameraPrivacyAck'\)\) return;/);
});
