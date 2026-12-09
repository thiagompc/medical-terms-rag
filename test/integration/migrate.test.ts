import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.ts';
import { createTestDatabase, type TestDatabase } from './test-database.ts';

describe('migrate', () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
  });

  afterAll(async () => {
    await db?.drop();
  });

  it('applies every migration on an empty database, then nothing on a second run', async () => {
    expect(await migrate(db.pool)).toContain('001_create_terms.sql');
    expect(await migrate(db.pool)).toEqual([]);
  });

  it('enables pgvector', async () => {
    const { rows } = await db.pool.query("SELECT 1 FROM pg_extension WHERE extname = 'vector'");
    expect(rows).toHaveLength(1);
  });

  it('creates the HNSW and GIN indexes', async () => {
    const { rows } = await db.pool.query<{ indexdef: string }>(
      "SELECT indexdef FROM pg_indexes WHERE tablename = 'terms'",
    );
    const defs = rows.map((row) => row.indexdef).join('\n');
    expect(defs).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
    expect(defs).toMatch(/USING gin \(search_tsv\)/);
  });

  it('fills search_tsv automatically and rejects a wrong embedding size', async () => {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const embedding = `[${Array(768).fill(0.1).join(',')}]`;
      await client.query(
        `INSERT INTO terms (acronym, full_name, category, definition, usage_example, content_hash, embedding)
         VALUES ('XQR', 'Xylo Quartz Reflex', 'neurology', 'A reflex triggered by infections.', 'XQR was absent.', 'h', $1)`,
        [embedding],
      );

      // "infection" matches "infections" because the english config stems both to "infect".
      const { rows } = await client.query(
        "SELECT acronym FROM terms WHERE search_tsv @@ websearch_to_tsquery('english', 'infection')",
      );
      expect(rows).toEqual([{ acronym: 'XQR' }]);

      await expect(
        client.query(
          `INSERT INTO terms (acronym, full_name, category, definition, usage_example, content_hash, embedding)
           VALUES ('BAD', 'x', 'x', 'x', 'x', 'h', '[1,2,3]')`,
        ),
      ).rejects.toThrow(/expected 768 dimensions/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
