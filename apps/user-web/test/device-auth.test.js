import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { signDeviceRequest, verifyDeviceRequest } from '../../../services/alert-api/src/device-auth.js';

test('device registration and signed requests authenticate the method, path, body, timestamp, and nonce', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const request = {
    deviceId: 'device-1',
    method: 'POST',
    path: '/v1/alerts',
    body: JSON.stringify({ type: 'security', lat: 6.45, lng: 3.4 }),
    timestamp: 1_700_000_000_000,
    nonce: 'one-time-nonce-123456',
  };
  const signature = signDeviceRequest(privateKey, request);
  assert.equal(verifyDeviceRequest(publicKey, request, signature, request.timestamp), true);
  assert.equal(verifyDeviceRequest(
    publicKey, { ...request, path: '/v1/alerts/other' }, signature, request.timestamp,
  ), false);
  assert.equal(verifyDeviceRequest(
    publicKey, { ...request, nonce: 'replay-nonce-abcdef' }, signature, request.timestamp,
  ), false);
});
