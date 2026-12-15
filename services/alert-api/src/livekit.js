import { createHash, randomUUID } from 'node:crypto';
import { AccessToken, TrackSource } from 'livekit-server-sdk';

export function createLiveKitTokenService(env = process.env) {
  const serverUrl = env.LIVEKIT_URL?.trim();
  const apiKey = env.LIVEKIT_API_KEY?.trim();
  const apiSecret = env.LIVEKIT_API_SECRET?.trim();
  if (!serverUrl && !apiKey && !apiSecret) return null;
  if (!serverUrl || !apiKey || !apiSecret) {
    throw new Error('LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET must be configured together');
  }
  const endpoint = new URL(serverUrl);
  if (endpoint.protocol !== 'wss:' || !endpoint.hostname) {
    throw new Error('LIVEKIT_URL must be a secure wss:// URL');
  }

  return {
    serverUrl: endpoint.toString().replace(/\/$/, ''),
    async createParticipantToken({ alertId, role }) {
      if (!['device', 'agency'].includes(role)) throw new TypeError('invalid LiveKit participant role');
      const room = `fm-${createHash('sha256').update(alertId).digest('hex').slice(0, 32)}`;
      const token = new AccessToken(apiKey, apiSecret, {
        identity: `${role}-${randomUUID()}`,
        ttl: '5m',
      });
      token.addGrant({
        roomJoin: true,
        room,
        canPublish: role === 'device',
        canPublishData: false,
        canSubscribe: role === 'agency',
        ...(role === 'device' ? {
          canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
        } : {}),
      });
      return { serverUrl: this.serverUrl, token: await token.toJwt() };
    },
  };
}
