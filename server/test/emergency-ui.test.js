import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HTML_PATH = fileURLToPath(new URL('../../download/firstminute.html', import.meta.url));
const html = readFileSync(HTML_PATH, 'utf8');

test('home provides keyboard-accessible quick picks for every available emergency protocol', () => {
  const tileIds = [...html.matchAll(/class="quick-emergency"[^>]*data-emergency-id="([^"]+)"/g)]
    .map(match => match[1]);
  assert.deepEqual(tileIds, [
    'cpr', 'bleeding', 'choking', 'burns', 'head',
    'fracture', 'poisoning', 'snake', 'seizure', 'scorpion',
  ]);
  assert.equal(new Set(tileIds).size, tileIds.length);
  assert.doesNotMatch(html, /Emergency Categories/);
  assert.doesNotMatch(html, /id="catGrid"/);
  assert.match(html, /class="tile-icon" aria-hidden="true"/);
  assert.match(html, /Tap a tile; no typing/);
});

test('camera supports broader medical image review categories', () => {
  assert.match(html, /What would you like to review\?/);
  assert.match(html, /value="wound">Wound or injury/);
  assert.match(html, /value="burn">Burn or heat injury/);
  assert.match(html, /value="skin">Skin rash or colour change/);
  assert.match(html, /value="swelling">Swelling or lump/);
  assert.match(html, /value="eye">Eye concern/);
  assert.match(html, /value="ear">Ear concern/);
  assert.match(html, /Do not diagnose, assess severity, guess the cause, or give treatment instructions/);
  assert.match(html, /This is not a diagnosis/);
});

test('emergency guide includes persistent 112, step controls, speech and accessible progress', () => {
  assert.match(html, /class="emergency-call-floating" href="tel:112" aria-label="Call emergency services on 112"/);
  assert.match(html, /Read this step aloud/);
  assert.match(html, /Mute read-aloud/);
  assert.match(html, /Large-step mode/);
  assert.match(html, /role', 'progressbar'/);
  assert.match(html, /aria-valuetext/);
  assert.match(html, /pageTitle\.tabIndex = -1/);
  assert.match(html, /window\.speechSynthesis\.speak/);
  assert.match(html, /\.btn,\.nav button\{ min-height:48px; \}/);
  assert.match(html, /#screen-detail\.active \.emergency-call-floating\{[\s\S]*position:fixed/);
  assert.match(html, /@media \(prefers-reduced-motion:reduce\)/);
});

test('unapproved and unavailable guides retain calm escalation and hospital navigation', () => {
  assert.match(html, /This guide has not been approved for use yet\. Call 112 now or go to the nearest hospital/i);
  assert.match(html, /Find nearest hospital/);
  assert.match(html, /I cannot show an approved action step for this guide/);
});

test('hospital finder embeds OpenFreeMap and focuses hospitals from the list', () => {
  assert.match(html, /maplibre-gl@6\.19\.0\/dist\/maplibre-gl\.css/);
  assert.match(html, /tiles\.openfreemap\.org\/styles\/liberty/);
  assert.match(html, /new LngLatBounds\(\)/);
  assert.match(html, /hospitalMap\.flyTo\(\{center:\[lng, lat\], zoom:14\}\)/);
  assert.match(html, /data-map-lat="\$\{h\.lat\}" data-map-lng="\$\{h\.lng\}"/);
  assert.match(html, /openstreetmap\.org\/copyright/);
  assert.doesNotMatch(html, /google\.com\/maps\/search/);
});

test('hospital finder shows static mapped facilities and sorts the closest listed hospital', () => {
  const listedFacilities = [...html.matchAll(/\{n:'[^']+', s:'[^']+'/g)];
  assert.equal(listedFacilities.length, 38);
  assert.match(html, /list = list\.map\(h => \(\{\.\.\.h, _d:haversine/);
  assert.match(html, /h\._d\.toFixed\(1\)/);
  assert.match(html, /Closest listed/);
  assert.doesNotMatch(html, /NHFR|\/api\/nhfr\//);
  assert.match(html, /Bowen University Teaching Hospital, Ogbomoso/);
  assert.match(html, /38 Nigerian hospitals/);
  assert.match(html, /openstreetmap\.org\/copyright/);
});

test('AI Doctor voice input is explicit, consent-gated, and disclosed', () => {
  assert.match(html, /id="doctorVoiceBtn"[^>]*aria-label="Speak your question"/);
  assert.match(html, /Voice input is optional[\s\S]{0,100}browser's speech-recognition service may process audio/i);
  const voiceHandler = html.match(/doctorVoiceBtn\.addEventListener\('click',[\s\S]*?\n\}\);/);
  assert.ok(voiceHandler, 'voice input should have an explicit click handler');
  assert.ok(voiceHandler[0].indexOf('requireAiPrivacyConsent') < voiceHandler[0].indexOf('doctorRecognition.start'));
});

test('inline frontend JavaScript remains syntactically valid', () => {
  const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .find(match => match[1].trim());
  assert.ok(script, 'inline frontend script should exist');
  assert.doesNotThrow(() => new Function(script[1]));
});
