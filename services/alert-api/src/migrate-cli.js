import {
  assertSafeTestDatabaseUrl, createDirectPostgresPool, getAlertApiDirectDatabaseUrl,
} from './postgres-config.js';
import { migrate } from './migrations.js';

const testBranch = process.argv.includes('--test');
const connectionString = testBranch
  ? assertSafeTestDatabaseUrl(process.env.ALERT_API_TEST_DATABASE_URL)
  : getAlertApiDirectDatabaseUrl();
const pool = createDirectPostgresPool(connectionString);
try {
  await migrate(pool);
} finally {
  await pool.end();
}
