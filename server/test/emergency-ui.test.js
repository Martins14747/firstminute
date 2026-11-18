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
  assert.match(html, /class="tile-icon" aria-hidden="true"/);
  assert.match(html, /Tap a tile; no typing/);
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

test('inline frontend JavaScript remains syntactically valid', () => {
  const script = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
    .find(match => match[1].trim());
  assert.ok(script, 'inline frontend script should exist');
  assert.doesNotThrow(() => new Function(script[1]));
});
