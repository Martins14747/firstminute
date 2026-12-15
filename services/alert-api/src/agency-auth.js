import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(secret) {
  let bits = '';
  for (const character of secret.replace(/=+$/g, '').toUpperCase()) {
    const value = BASE32.indexOf(character);
    if (value < 0) throw new TypeError('invalid TOTP secret');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(parseInt(bits.slice(offset, offset + 8), 2));
  }
  return Buffer.from(bytes);
}

export function generateTotp(secret, now = Date.now()) {
  const counter = Math.floor(now / 30_000);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', decodeBase32(secret)).update(message).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 1_000_000).padStart(6, '0');
}

export function matchingTotpCounter(secret, code, now = Date.now(), window = 1) {
  if (!/^\d{6}$/.test(String(code))) return null;
  const current = Math.floor(now / 30_000);
  for (let drift = -window; drift <= window; drift++) {
    const counter = current + drift;
    const candidate = generateTotp(secret, counter * 30_000);
    const left = Buffer.from(candidate);
    const right = Buffer.from(String(code));
    if (left.length === right.length && timingSafeEqual(left, right)) return counter;
  }
  return null;
}

export function verifyTotp(secret, code, now = Date.now(), lastCounter = -1) {
  const counter = matchingTotpCounter(secret, code, now);
  return counter !== null && counter > lastCounter;
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 64).toString('hex')}`;
}

export function verifyPassword(password, encoded) {
  const [saltHex, hashHex] = String(encoded || '').split(':');
  if (!saltHex || !hashHex || !/^[a-f0-9]{32}$/.test(saltHex) || !/^[a-f0-9]{128}$/.test(hashHex)) {
    return false;
  }
  const expected = Buffer.from(hashHex, 'hex');
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), 64);
  return timingSafeEqual(actual, expected);
}

export function issueAgencyToken(principal, secret, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({
    sub: principal.userId,
    agency: principal.agencyId,
    role: principal.role,
    iat: Math.floor(now / 1000),
    exp: Math.floor(now / 1000) + 60 * 60 * 8,
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyAgencyToken(token, secret, now = Date.now()) {
  const [payload, signature, extra] = String(token || '').split('.');
  if (!payload || !signature || extra || !/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof claims.sub !== 'string' || typeof claims.agency !== 'string'
        || !['dispatcher', 'supervisor', 'admin'].includes(claims.role)
        || !Number.isSafeInteger(claims.exp) || claims.exp <= Math.floor(now / 1000)) return null;
    return { userId: claims.sub, agencyId: claims.agency, role: claims.role };
  } catch {
    return null;
  }
}

export function issuePlatformToken(principal, secret, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({
    sub: principal.userId,
    scope: 'platform',
    role: 'superadmin',
    iat: Math.floor(now / 1000),
    exp: Math.floor(now / 1000) + 60 * 60 * 8,
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyPlatformToken(token, secret, now = Date.now()) {
  const [payload, signature, extra] = String(token || '').split('.');
  if (!payload || !signature || extra || !/^[A-Za-z0-9_-]+$/.test(payload)) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  let actual;
  try { actual = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof claims.sub !== 'string' || claims.scope !== 'platform'
        || claims.role !== 'superadmin' || !Number.isSafeInteger(claims.exp)
        || claims.exp <= Math.floor(now / 1000)) return null;
    return { userId: claims.sub, role: 'superadmin' };
  } catch {
    return null;
  }
}

export function createTotpSecret(bytes = randomBytes(20)) {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  let secret = '';
  for (let offset = 0; offset < bits.length; offset += 5) {
    secret += BASE32[parseInt(bits.slice(offset, offset + 5).padEnd(5, '0'), 2)];
  }
  return secret;
}

export function roleAllows(role, action) {
  const permissions = {
    dispatcher: new Set(['read-alerts', 'accept', 'close', 'media-token']),
    supervisor: new Set(['read-alerts', 'accept', 'close', 'media-token', 'view-audit']),
    admin: new Set(['read-alerts', 'accept', 'close', 'media-token', 'view-audit', 'manage-users']),
  };
  return permissions[role]?.has(action) || false;
}
