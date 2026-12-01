import { createHash, sign, verify } from 'node:crypto';

function requestMessage({ method, path, body, timestamp, nonce }) {
  const bodyHash = createHash('sha256').update(body || '').digest('hex');
  return `${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`;
}

export function signDeviceRequest(privateKey, request) {
  return sign('sha256', Buffer.from(requestMessage(request)), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
}

export function verifyDeviceRequest(publicKey, request, signature, now = Date.now(), maxSkewMs = 60_000) {
  if (!Number.isSafeInteger(request.timestamp)
      || Math.abs(now - request.timestamp) > maxSkewMs
      || !/^[A-Za-z0-9_-]{16,80}$/.test(request.nonce)
      || typeof signature !== 'string'
      || !/^[A-Za-z0-9_-]{80,100}$/.test(signature)) {
    return false;
  }
  try {
    return verify('sha256', Buffer.from(requestMessage(request)), {
      key: publicKey,
      dsaEncoding: 'ieee-p1363',
    }, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}
