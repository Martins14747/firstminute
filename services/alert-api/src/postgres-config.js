import { Pool } from 'pg';

export function normalizePostgresUrl(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('PostgreSQL connection URL must be valid');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('PostgreSQL connection URL must use postgres or postgresql');
  }
  const sslMode = url.searchParams.get('sslmode');
  if (sslMode && sslMode.toLowerCase() !== 'require') {
    throw new Error('PostgreSQL connection URL must use sslmode=require');
  }
  url.searchParams.set('sslmode', 'require');
  return url.toString();
}

export function normalizeDirectPostgresUrl(connectionString) {
  const url = new URL(normalizePostgresUrl(connectionString));
  if (/(^|\.)[^.]*-pooler\./i.test(url.hostname)) {
    throw new Error('PostgreSQL connection URL must use a direct, non-pooled endpoint');
  }
  return url.toString();
}

export function getPostgresSslOptions(env = process.env) {
  return env.ALERT_API_DATABASE_SSL_REJECT_UNAUTHORIZED === 'false'
    ? { rejectUnauthorized: false }
    : undefined;
}

export function normalizePostgresPoolUrl(connectionString, env = process.env) {
  const url = new URL(normalizePostgresUrl(connectionString));
  if (getPostgresSslOptions(env)) url.searchParams.delete('sslmode');
  return url.toString();
}

export function createPostgresPool(connectionString, options = {}) {
  const ssl = getPostgresSslOptions();
  return new Pool({
    connectionString: normalizePostgresPoolUrl(connectionString),
    ...(ssl ? { ssl } : {}),
    ...options,
  });
}

export function createDirectPostgresPool(connectionString, options = {}) {
  const ssl = getPostgresSslOptions();
  const normalized = new URL(normalizeDirectPostgresUrl(connectionString));
  if (ssl) normalized.searchParams.delete('sslmode');
  return new Pool({
    connectionString: normalized.toString(),
    ...(ssl ? { ssl } : {}),
    ...options,
  });
}

export function getAlertApiDatabaseUrl(env = process.env) {
  const connectionString = env.ALERT_API_DATABASE_URL || env.DATABASE_URL;
  if (typeof connectionString !== 'string' || !connectionString.trim()) {
    throw new Error('ALERT_API_DATABASE_URL is required');
  }
  return connectionString;
}

export function getAlertApiDirectDatabaseUrl(env = process.env) {
  const connectionString = env.ALERT_API_DATABASE_URL_UNPOOLED
    || env.DATABASE_URL_UNPOOLED
    || env.ALERT_API_DATABASE_URL
    || env.DATABASE_URL;
  if (typeof connectionString !== 'string' || !connectionString.trim()) {
    throw new Error('ALERT_API_DATABASE_URL or ALERT_API_DATABASE_URL_UNPOOLED is required');
  }
  return normalizeDirectPostgresUrl(connectionString);
}

export function assertSafeTestDatabaseUrl(connectionString, env = process.env) {
  if (typeof connectionString !== 'string' || !connectionString.trim()) {
    throw new Error('ALERT_API_TEST_DATABASE_URL is required');
  }
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('ALERT_API_TEST_DATABASE_URL must be a valid PostgreSQL URL');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('ALERT_API_TEST_DATABASE_URL must use postgres or postgresql');
  }
  if (/(^|\.)[^.]*-pooler\./i.test(url.hostname)) {
    throw new Error('ALERT_API_TEST_DATABASE_URL must use a direct, non-pooled endpoint');
  }

  let databaseName;
  try {
    databaseName = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new Error('ALERT_API_TEST_DATABASE_URL must have a valid database name');
  }
  const branchName = url.searchParams.get('branch')
    || url.searchParams.get('branch_name')
    || '';
  const identity = `${url.hostname} ${databaseName} ${branchName}`;
  if (/(^|[^a-z0-9])(prod(?:uction)?|live|primary|main)([^a-z0-9]|$)/i.test(identity)) {
    throw new Error('ALERT_API_TEST_DATABASE_URL must not point to a production-looking database or branch');
  }
  if (!/(^|[^a-z0-9])test([^a-z0-9]|$)/i.test(identity)) {
    throw new Error('ALERT_API_TEST_DATABASE_URL must identify a test database or branch');
  }

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isLocal = ['localhost', '127.0.0.1', '::1', 'postgres-test'].includes(host);
  if (!isLocal && env.ALERT_API_TEST_ALLOW_REMOTE !== 'true') {
    throw new Error('Remote PostgreSQL tests require ALERT_API_TEST_ALLOW_REMOTE=true');
  }
  return normalizeDirectPostgresUrl(connectionString);
}
