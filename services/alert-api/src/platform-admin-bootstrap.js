import { randomUUID } from 'node:crypto';
import { hashPassword } from './agency-auth.js';

export async function bootstrapPlatformSuperadmin(repository, env = process.env) {
  const rawUsername = env.PLATFORM_SUPERADMIN_USERNAME?.trim() || '';
  const rawEmail = env.PLATFORM_SUPERADMIN_EMAIL?.trim() || '';
  const displayName = env.PLATFORM_SUPERADMIN_NAME?.trim() || '';
  const password = env.PLATFORM_SUPERADMIN_PASSWORD?.trim() || '';
  const rawSecret = env.PLATFORM_SUPERADMIN_TOTP_SECRET?.trim() || '';
  if ([rawUsername, rawEmail, displayName, password, rawSecret].every((value) => !value)) return false;

  if (rawEmail && rawUsername) {
    throw new Error('Configure either PLATFORM_SUPERADMIN_EMAIL or legacy PLATFORM_SUPERADMIN_USERNAME, not both');
  }
  if (rawEmail && !displayName) {
    throw new Error('PLATFORM_SUPERADMIN_NAME is required with PLATFORM_SUPERADMIN_EMAIL');
  }
  if (rawUsername && displayName) {
    throw new Error('PLATFORM_SUPERADMIN_NAME requires PLATFORM_SUPERADMIN_EMAIL');
  }
  const loginId = rawEmail || rawUsername;
  if (!loginId || !password || !rawSecret) {
    throw new Error('Configure a superadmin email (or legacy username), password, and TOTP secret together');
  }

  const username = loginId.toLowerCase();
  const email = rawEmail ? username : null;
  const totpSecret = rawSecret.toUpperCase();
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw new Error('PLATFORM_SUPERADMIN_EMAIL must be a valid email address');
  }
  if (!email && !/^[a-z0-9._-]{3,64}$/.test(username)) {
    throw new Error('PLATFORM_SUPERADMIN_USERNAME must be 3-64 letters, numbers, dots, underscores, or hyphens');
  }
  if (displayName.length > 80 || /[\u0000-\u001f\u007f]/.test(displayName)) {
    throw new Error('PLATFORM_SUPERADMIN_NAME must be at most 80 printable characters');
  }
  if (password.length < 12 || password.length > 256) {
    throw new Error('PLATFORM_SUPERADMIN_PASSWORD must be between 12 and 256 characters');
  }
  if (!/^[A-Z2-7]{16,64}$/.test(totpSecret)) {
    throw new Error('PLATFORM_SUPERADMIN_TOTP_SECRET must be a 16-64 character Base32 secret');
  }
  if (await repository.getAgencyUser(username)) {
    throw new Error('Platform superadmin username is already used by an agency account');
  }
  if (await repository.getPlatformUser(username)) return false;

  try {
    await repository.createPlatformUser({
      id: randomUUID(),
      username,
      email,
      displayName: displayName || null,
      passwordHash: hashPassword(password),
      totpSecret,
    });
  } catch (error) {
    if (error.code === '23505' && await repository.getPlatformUser(username)) return false;
    throw error;
  }
  return true;
}
