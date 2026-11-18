import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTapCount } from '../../../services/alert-api/src/service.js';

test('three taps route to security and four taps route to medical only', () => {
  assert.equal(classifyTapCount(3), 'security');
  assert.equal(classifyTapCount(4), 'medical');
  assert.throws(() => classifyTapCount(2), TypeError);
  assert.throws(() => classifyTapCount(5), TypeError);
});
