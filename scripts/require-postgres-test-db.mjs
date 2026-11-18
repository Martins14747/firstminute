const value = process.env.ALERT_API_TEST_DATABASE_URL;
if (!value) {
  throw new Error('Set ALERT_API_TEST_DATABASE_URL to the isolated PostgreSQL _test database');
}

let databaseName;
try {
  databaseName = decodeURIComponent(new URL(value).pathname.slice(1));
} catch {
  throw new Error('ALERT_API_TEST_DATABASE_URL must be a valid PostgreSQL URL');
}

const host = new URL(value).hostname.replace(/^\[|\]$/g, '').toLowerCase();
if (!['postgres:', 'postgresql:'].includes(new URL(value).protocol)
    || databaseName !== 'firstminute_test'
    || !['localhost', '127.0.0.1', '::1', 'postgres-test'].includes(host)) {
  throw new Error('ALERT_API_TEST_DATABASE_URL must target the isolated local firstminute_test database');
}
