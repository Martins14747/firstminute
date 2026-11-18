import { isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';

function normalizeIp(address: string | undefined): string | null {
  if (typeof address !== 'string') return null;
  const candidate = address.trim().toLowerCase();
  if (isIP(candidate) === 0) return null;
  if (candidate.startsWith('::ffff:') && isIP(candidate.slice(7)) === 4) {
    return candidate.slice(7);
  }
  return candidate;
}

export function getClientIp(req: IncomingMessage, trustedProxyIps: string[] = []): string {
  const peerIp = normalizeIp(req.socket.remoteAddress) || 'unknown';
  const trustedProxies = new Set(trustedProxyIps.map((address) => {
    const normalized = normalizeIp(address);
    if (!normalized) throw new TypeError('trusted proxy addresses must be IP literals');
    return normalized;
  }));
  if (!trustedProxies.has(peerIp)) return peerIp;

  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded !== 'string' || forwarded.length > 1024) return peerIp;
  const chain = forwarded.split(',').map(normalizeIp);
  if (chain.length === 0 || chain.some((address) => !address)) return peerIp;

  for (let index = chain.length - 1; index >= 0; index--) {
    const address = chain[index];
    if (address && !trustedProxies.has(address)) return address;
  }
  return peerIp;
}
