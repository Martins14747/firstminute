import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isVisionConfigurationError,
  isValidImageDataUrl,
  normalizeVisionDescription,
  withVisionTimeout,
} from '../routes/analyze.js';
import { config } from '../config.ts';

test('vision configuration errors are identified without exposing provider details', () => {
  assert.equal(isVisionConfigurationError(new Error('Configuration file not found or invalid.')), true);
  assert.equal(isVisionConfigurationError('ZAI_BASE_URL and ZAI_API_KEY must both be set'), true);
  assert.equal(isVisionConfigurationError(new Error('upstream request timed out')), false);
});

test('vision descriptions reject empty, non-text, and excessive model output', () => {
  assert.equal(normalizeVisionDescription('  Visible details: small red mark.  '), 'Visible details: small red mark.');
  assert.equal(normalizeVisionDescription('  '), null);
  assert.equal(normalizeVisionDescription(null), null);
  assert.equal(normalizeVisionDescription('x'.repeat(1201)), null);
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
