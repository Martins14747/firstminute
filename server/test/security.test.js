import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../lib/rateLimiter.ts';
import { getClientIp } from '../lib/clientIp.ts';

test('rate limiter rejects requests after the per-IP bucket is exhausted', () => {
  const limiter = new RateLimiter({ windowMs: 1000 });

  assert.equal(limiter.consume('ip-a', 'api', 2, 1000).allowed, true);
  assert.equal(limiter.consume('ip-a', 'api', 2, 1100).allowed, true);
  const limited = limiter.consume('ip-a', 'api', 2, 1200);
  assert.equal(limited.allowed, false);
  assert.ok(limited.retryAfterMs > 0);

  assert.equal(limiter.consume('ip-b', 'api', 2, 1200).allowed, true);
  assert.equal(limiter.consume('ip-a', 'api', 2, 2000).allowed, true);
});

test('client IP uses X-Forwarded-For only when the direct peer is trusted', () => {
  const trusted = ['10.0.0.1'];
  const trustedRequest = {
    socket: { remoteAddress: '10.0.0.1' },
    headers: { 'x-forwarded-for': '198.51.100.12' },
  };
  const untrustedRequest = {
    socket: { remoteAddress: '198.51.100.20' },
    headers: { 'x-forwarded-for': '198.51.100.12' },
  };

  assert.equal(getClientIp(trustedRequest, trusted), '198.51.100.12');
  assert.equal(getClientIp(untrustedRequest, trusted), '198.51.100.20');
});

test('client IP walks a trusted proxy chain from the nearest peer', () => {
  const request = {
    socket: { remoteAddress: '10.0.0.2' },
    headers: { 'x-forwarded-for': '203.0.113.8, 10.0.0.1' },
  };

  assert.equal(getClientIp(request, ['10.0.0.1', '10.0.0.2']), '203.0.113.8');
});

test('client IP ignores malformed forwarded chains', () => {
  const request = {
    socket: { remoteAddress: '10.0.0.1' },
    headers: { 'x-forwarded-for': '198.51.100.4, not-an-ip' },
  };

  assert.equal(getClientIp(request, ['10.0.0.1']), '10.0.0.1');
});
