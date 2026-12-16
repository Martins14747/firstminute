import { assertSafeTestDatabaseUrl } from '../services/alert-api/src/postgres-config.js';

assertSafeTestDatabaseUrl(process.env.ALERT_API_TEST_DATABASE_URL);
