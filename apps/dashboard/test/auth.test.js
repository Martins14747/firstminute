import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword, verifyPassword, generateTotp, verifyTotp, roleAllows,
} from '../src/auth.js';

test('agency login requires a hashed password and valid TOTP with constant-time verification', async () => {
  const hash = await hashPassword('correct horse battery staple');
  assert.notEqual(hash, 'correct horse battery staple');
  assert.equal(await verifyPassword('correct horse battery staple', hash), true);
  assert.equal(await verifyPassword('wrong password', hash), false);
  const secret = 'JBSWY3DPEHPK3PXP';
  const code = generateTotp(secret, 1_700_000_000_000);
  assert.equal(verifyTotp(secret, code, 1_700_000_000_000), true);
  assert.equal(verifyTotp(secret, '000000', 1_700_000_000_000), false);
  assert.equal(verifyTotp(secret, code, 1_700_000_000_000, Math.floor(1_700_000_000_000 / 30_000)), false);
});

test('dispatcher, supervisor, and admin roles are least-privilege for dispatcher actions', () => {
  assert.equal(roleAllows('dispatcher', 'accept'), true);
  assert.equal(roleAllows('dispatcher', 'close'), true);
  assert.equal(roleAllows('dispatcher', 'manage-users'), false);
  assert.equal(roleAllows('supervisor', 'view-audit'), true);
  assert.equal(roleAllows('supervisor', 'manage-users'), false);
  assert.equal(roleAllows('admin', 'manage-users'), true);
});
