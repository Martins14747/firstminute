// test/data.test.js — Unit tests for the data layer (emergencies, hospitals, prompts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EMERGENCIES, EMERGENCY_IDS, getEmergency, searchEmergencies } from '../data/emergencies.js';
import { HOSPITALS, HOSPITAL_IDS, getHospital, listHospitals, listStates } from '../data/hospitals.js';
import { VIDEO_PROMPTS, VIDEO_CAPTIONS, VIDEO_IDS, getVideoPrompt, getVideoCaption } from '../data/video-prompts.js';
import { DOCTOR_SYSTEM, VISION_BASE, DEFAULT_VISION_QUESTION } from '../data/prompts.js';

test('emergencies: 13 categories with core structure', () => {
  assert.equal(EMERGENCIES.length, 13);
  assert.equal(EMERGENCY_IDS.length, 13);
  for (const e of EMERGENCIES) {
    assert.ok(e.id, 'has id');
    assert.ok(e.name, 'has name');
    assert.ok(e.icon, 'has icon');
    assert.ok(['high', 'med', 'low'].includes(e.sev), 'valid severity');
    assert.ok(Array.isArray(e.tags) && e.tags.length > 0, 'has tags');
    assert.ok(Array.isArray(e.steps), 'has steps');
    assert.ok(Array.isArray(e.alts), 'has alternatives');
    if (e.id !== 'allergy') {
      assert.ok(e.steps.length >= 6, 'has ≥6 steps');
      assert.ok(e.alts.length >= 3, 'has ≥3 alternatives');
    }
    assert.ok(e.what, 'has description');
    assert.ok(e.danger, 'has danger signs');
  }
});

test('emergencies: getEmergency returns by id', () => {
  assert.equal(getEmergency('cpr').name, 'Cardiac Arrest / CPR');
  assert.equal(getEmergency('snake').name, 'Snake Bite');
  assert.equal(getEmergency('allergy').name, 'Severe Allergic Reaction');
  assert.equal(getEmergency('nonexistent'), null);
});

test('emergencies: searchEmergencies matches name + tags', () => {
  assert.equal(searchEmergencies('snake').length, 1);
  assert.equal(searchEmergencies('burn').length, 1);
  assert.equal(searchEmergencies('cpr').length, 1);
  assert.equal(searchEmergencies('allergy').length, 1);
  assert.equal(searchEmergencies('').length, 13);
  assert.equal(searchEmergencies('xyznotreal').length, 0);
});

test('hospitals: 38 hospitals with coordinates and contact fields', () => {
  assert.equal(HOSPITALS.length, 38);
  for (const h of HOSPITALS) {
    assert.ok(h.id, 'has id');
    assert.ok(h.n, 'has name');
    assert.ok(h.s, 'has state');
    assert.equal(typeof h.t, 'string', 'emergency number is a string');
    assert.equal(typeof h.p, 'string', 'phone is a string');
    assert.equal(typeof h.lat, 'number');
    assert.equal(typeof h.lng, 'number');
    assert.ok(h.lat >= 4 && h.lat <= 14, 'lat in Nigeria range');
    assert.ok(h.lng >= 3 && h.lng <= 15, 'lng in Nigeria range');
  }
  for (const id of ['atbuth', 'fetha', 'bsuth', 'ucth', 'lautech-osogbo', 'buth', 'mauth-yola', 'fmc-umuahia']) {
    assert.ok(getHospital(id), `includes added facility ${id}`);
  }
  assert.ok(HOSPITALS.every((hospital) => hospital.p === ''), 'unverified illustrative phone numbers are not stored in the public dataset');
  assert.ok(HOSPITALS.every((hospital) => hospital.phone_verified !== true), 'illustrative phone numbers are never treated as verified');
});

test('hospital finder UI does not embed unverified phone numbers or render their call links', () => {
  const html = fs.readFileSync(new URL('../../download/firstminute.html', import.meta.url), 'utf8');
  const start = html.indexOf('const HOSPITALS = [');
  const end = html.indexOf('];', start);
  assert.ok(start >= 0 && end > start, 'hospital directory data exists');
  const directory = html.slice(start, end);
  assert.doesNotMatch(directory, /p:\\s*['\"]\\+234/);
  assert.match(html, /h\\.phone_verified === true && phone/);
});

test('hospitals: public lookup omits unverified phone numbers', () => {
  assert.ok(listHospitals().every((hospital) => hospital.p === ''));
  assert.equal(getHospital('luth').p, '');
  assert.equal(getHospital('luth').phone_verified, undefined);
});

test('hospitals: listHospitals sorts by distance', () => {
  const list = listHospitals({ lat: 9.076, lng: 7.484, limit: 3 }); // Abuja
  assert.equal(list.length, 3);
  assert.ok(list[0].distanceKm <= list[1].distanceKm, 'sorted ascending');
  assert.ok(list[0].n.includes('Abuja'), 'nearest is Abuja');
});

test('hospitals: added OpenStreetMap facility can be nearest in its area', () => {
  const nearest = listHospitals({ lat: 4.9553, lng: 8.3510, limit: 1 });
  assert.equal(nearest[0].id, 'ucth');
  assert.ok(nearest[0].distanceKm < 0.1);
});

test('hospitals: listHospitals filters by state', () => {
  const lagos = listHospitals({ state: 'Lagos' });
  assert.equal(lagos.length, 4);
  assert.ok(lagos.every((h) => h.s === 'Lagos'));
});

test('hospitals: getHospital + listStates', () => {
  assert.ok(getHospital('luth'));
  assert.equal(getHospital('luth').s, 'Lagos');
  assert.equal(getHospital('nope'), null);
  const states = listStates();
  assert.ok(states.length >= 20);
  assert.ok(states.includes('Lagos'));
  assert.ok(states.includes('FCT'));
});

test('video prompts: 12 prompts with matching captions', () => {
  assert.equal(VIDEO_IDS.length, 12);
  assert.equal(Object.keys(VIDEO_PROMPTS).length, 12);
  assert.equal(Object.keys(VIDEO_CAPTIONS).length, 12);
  for (const id of VIDEO_IDS) {
    assert.ok(VIDEO_PROMPTS[id], `prompt for ${id}`);
    assert.ok(VIDEO_CAPTIONS[id], `caption for ${id}`);
    // Every emergency has a video prompt
    assert.ok(EMERGENCY_IDS.includes(id), `${id} matches an emergency`);
  }
});

test('video prompts: clinical tone — no gore depictions', () => {
  // Banned as depictions (prompts must NOT ask the model to show these).
  // The word "blood" may appear in a negation like "no blood shown".
  const bannedPhrases = ['show blood', 'graphic injury', 'severed', 'mutilated', 'real wound', 'bleeding wound', 'gore'];
  for (const [id, prompt] of Object.entries(VIDEO_PROMPTS)) {
    const lower = prompt.toLowerCase();
    for (const phrase of bannedPhrases) {
      assert.ok(!lower.includes(phrase), `${id} prompt must not depict "${phrase}"`);
    }
    // Every prompt must be explicitly clinical / instructional
    assert.ok(
      lower.includes('clinical') || lower.includes('instructional') || lower.includes('training') || lower.includes('manikin') || lower.includes('prop') || lower.includes('clean') || lower.includes('calm'),
      `${id} prompt sets a clinical tone`
    );
  }
});

test('prompts: doctor system prompt has safety rules', () => {
  assert.ok(DOCTOR_SYSTEM.includes('112'), 'mentions emergency number 112');
  assert.ok(DOCTOR_SYSTEM.includes('CALL 112 NOW'), 'has call-112 directive');
  assert.ok(DOCTOR_SYSTEM.includes('not a replacement'), 'has disclaimer');
  assert.ok(DOCTOR_SYSTEM.includes('Never recommend'), 'has safety rules');
  assert.ok(DOCTOR_SYSTEM.length > 500, 'substantial prompt');
});

test('prompts: vision base has no-diagnosis rule', () => {
  assert.ok(VISION_BASE.includes('NOT a doctor'));
  assert.ok(VISION_BASE.includes('must NOT diagnose'));
  assert.ok(VISION_BASE.includes('rashes'));
  assert.ok(VISION_BASE.includes('eye redness'));
  assert.ok(VISION_BASE.includes('Prefer "unclear" to guessing'));
  assert.ok(VISION_BASE.includes('Cannot tell from this image'));
  assert.ok(VISION_BASE.includes('Image quality: [usable or retake]'));
  assert.ok(VISION_BASE.includes('call 112'));
  assert.ok(!VISION_BASE.includes('suggest a likely first-aid category'));
  assert.ok(DEFAULT_VISION_QUESTION.length > 50);
});
