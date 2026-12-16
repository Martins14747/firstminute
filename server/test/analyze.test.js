import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isVisionConfigurationError,
  isValidImageDataUrl,
  normalizeVisionDescription,
  withVisionTimeout,
} from '../routes/analyze.js';
import { AIConfigurationError, getAIErrorKind } from '../lib/ai.js';
import { config } from '../config.ts';

test('vision configuration errors are identified without exposing provider details', () => {
  assert.equal(isVisionConfigurationError(new AIConfigurationError('GEMINI_API_KEY is not configured')), true);
  assert.equal(isVisionConfigurationError({ status: 401 }), false);
  assert.equal(isVisionConfigurationError(new Error('upstream request timed out')), false);
});

test('Gemini errors are classified for safe route responses', () => {
  assert.equal(getAIErrorKind({ status: 401 }), 'credentials');
  assert.equal(getAIErrorKind({ status: 429 }), 'rate_limit');
  assert.equal(getAIErrorKind({ name: 'APIConnectionTimeoutError' }), 'timeout');
  assert.equal(getAIErrorKind({ name: 'APIConnectionError' }), 'network');
});

test('vision descriptions reject empty, non-text, and excessive model output', () => {
  const valid = 'Visible details: a small red mark.\nCannot tell from this image: its cause or depth.\nImage quality: usable';
  assert.equal(normalizeVisionDescription(`  ${valid}  `), valid);
  assert.equal(normalizeVisionDescription('  '), null);
  assert.equal(normalizeVisionDescription(null), null);
  assert.equal(normalizeVisionDescription('x'.repeat(1201)), null);
});

test('vision descriptions reject malformed formats and diagnostic or treatment claims', () => {
  assert.equal(normalizeVisionDescription('Visible details: small red mark.'), null);
  assert.equal(normalizeVisionDescription('Visible details: small red mark.\nCannot tell from this image: cause.\nImage quality: blurry'), null);
  assert.equal(normalizeVisionDescription('Visible details: this is infected.\nCannot tell from this image: cause.\nImage quality: usable'), null);
  assert.equal(normalizeVisionDescription('Visible details: apply antibiotic cream.\nCannot tell from this image: cause.\nImage quality: usable'), null);
  assert.equal(normalizeVisionDescription(`Visible details: ${'clear '.repeat(80)}.\nCannot tell from this image: cause.\nImage quality: usable`), null);
});

test('vision requests fail with a timeout instead of waiting indefinitely', async () => {
  await assert.rejects(withVisionTimeout(new Promise(() => {}), 5), {
    code: 'VISION_TIMEOUT',
    message: 'vision request timed out',
  });
});

test('vision input accepts only size-bounded JPEG, PNG, and WebP data URLs', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString('base64');
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64');
  const webp = Buffer.from('RIFF0000WEBP').toString('base64');
  assert.equal(isValidImageDataUrl(`data:image/jpeg;base64,${jpeg}`), true);
  assert.equal(isValidImageDataUrl(`data:image/png;base64,${png}`), true);
  assert.equal(isValidImageDataUrl(`data:image/webp;base64,${webp}`), true);
  assert.equal(isValidImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
  assert.equal(isValidImageDataUrl(`data:image/png;base64,${jpeg}`), false);
  assert.equal(isValidImageDataUrl('https://example.com/image.jpg'), false);
});

test('vision image payload permits exactly 12 MiB and rejects larger decoded data', () => {
  const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const atLimit = Buffer.alloc(config.maxImageBytes);
  pngHeader.copy(atLimit);
  const overLimit = Buffer.alloc(config.maxImageBytes + 1);
  pngHeader.copy(overLimit);
  assert.equal(isValidImageDataUrl(`data:image/png;base64,${atLimit.toString('base64')}`), true);
  assert.equal(isValidImageDataUrl(`data:image/png;base64,${overLimit.toString('base64')}`), false);
});
