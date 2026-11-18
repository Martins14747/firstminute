import { Pool } from 'pg';
import { migrate } from './migrations.js';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
try {
  await migrate(pool);
} finally {
  await pool.end();
}
