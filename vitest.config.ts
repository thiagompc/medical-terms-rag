import { existsSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Integration tests read DATABASE_URL; load .env the same way the scripts do.
if (existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
  },
});
