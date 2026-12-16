import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLiveKitTokenService } from '../src/livekit.js';

function decodePayload(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

test('LiveKit tokens restrict device publishing and agency subscribing', async () => {
  const liveKit = createLiveKitTokenService({
    LIVEKIT_URL: 'wss://firstminute-test.livekit.cloud',
    LIVEKIT_API_KEY: 'test-key',
    LIVEKIT_API_SECRET: 'test-secret',
  });
  const device = decodePayload((await liveKit.createParticipantToken({
    alertId: 'alert-one',
    role: 'device',
  })).token);
  const agency = decodePayload((await liveKit.createParticipantToken({
    alertId: 'alert-one',
    role: 'agency',
  })).token);

  assert.equal(device.video.room, agency.video.room);
  assert.equal(device.video.canPublish, true);
  assert.equal(device.video.canSubscribe, false);
  assert.equal(device.video.canPublishData, false);
  assert.deepEqual(device.video.canPublishSources, ['camera', 'microphone']);
  assert.equal(agency.video.canPublish, false);
  assert.equal(agency.video.canSubscribe, true);
  assert.equal(agency.video.canPublishData, false);
  assert.equal(agency.video.canPublishSources, undefined);
});

test('LiveKit configuration is either absent or complete and secure', () => {
  assert.equal(createLiveKitTokenService({}), null);
  assert.throws(() => createLiveKitTokenService({
    LIVEKIT_URL: 'wss://firstminute-test.livekit.cloud',
  }), /must be configured together/);
  assert.throws(() => createLiveKitTokenService({
    LIVEKIT_URL: 'https://firstminute-test.livekit.cloud',
    LIVEKIT_API_KEY: 'test-key',
    LIVEKIT_API_SECRET: 'test-secret',
  }), /wss:\/\//);
});
