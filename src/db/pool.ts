import pg from 'pg';
import { loadDbConfig, type DbConfig } from '../config.ts';

export function createPool(config: DbConfig = loadDbConfig()): pg.Pool {
  return new pg.Pool({ connectionString: config.DATABASE_URL, max: 5 });
}
