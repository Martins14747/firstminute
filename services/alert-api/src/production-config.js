import {
  assertHttpsUrl, assertStrongSecret,
} from '@firstminute/shared/server-security';

export function assertAlertApiProductionConfig(env) {
  if (env.NODE_ENV !== 'production') return;
  const secretNames = ['DASHBOARD_SERVICE_KEY', 'AGENCY_TOKEN_SECRET', 'MEDIA_TOKEN_SECRET'];
  for (const name of secretNames) {
    assertStrongSecret(name, env[name]);
  }
  if (new Set(secretNames.map((name) => env[name])).size !== secretNames.length) {
    throw new Error('Production alert-api service secrets must be distinct');
  }
  if (typeof env.DATABASE_URL !== 'string' || !env.DATABASE_URL.trim()) {
    throw new Error('DATABASE_URL is required in production');
  }
  const userWebUrl = assertHttpsUrl('USER_WEB_PUBLIC_URL', env.USER_WEB_PUBLIC_URL);
  const allowedOrigins = (env.ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim());
  if (!allowedOrigins.includes(userWebUrl.origin)) {
    throw new Error('ALLOWED_ORIGINS must include USER_WEB_PUBLIC_URL');
  }
  for (const origin of allowedOrigins.filter(Boolean)) {
    assertHttpsUrl('ALLOWED_ORIGINS entry', origin);
  }
}
