import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadDbConfig } from '../../src/config.ts';

export interface TestDatabase {
  pool: pg.Pool;
  drop(): Promise<void>;
}

/**
 * Creates an empty, uniquely named database next to the one in DATABASE_URL,
 * so integration tests start from scratch and never touch development data.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const { DATABASE_URL } = loadDbConfig();
  const name = `test_${randomBytes(4).toString('hex')}`;

  const admin = new pg.Client({ connectionString: DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(DATABASE_URL);
  url.pathname = `/${name}`;
  const pool = new pg.Pool({ connectionString: url.toString(), max: 2 });

  return {
    pool,
    async drop() {
      await pool.end();
      const client = new pg.Client({ connectionString: DATABASE_URL });
      await client.connect();
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await client.end();
    },
  };
}
