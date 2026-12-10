import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.ts';
import { ingest } from '../../src/ingest.ts';
import { loadTerms, type Term } from '../../src/terms.ts';
import { createFakeEmbedder } from '../fake-embedder.ts';
import { createTestDatabase, type TestDatabase } from './test-database.ts';

describe('ingest', () => {
  let db: TestDatabase;
  let terms: Term[];

  beforeAll(async () => {
    db = await createTestDatabase();
    await migrate(db.pool);
    terms = await loadTerms();
  });

  afterAll(async () => {
    await db?.drop();
  });

  async function count(): Promise<number> {
    const { rows } = await db.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM terms');
    return rows[0]!.n;
  }

  it('inserts every term on the first run', async () => {
    const embedder = createFakeEmbedder();
    const stats = await ingest(db.pool, terms, embedder);
    expect(stats).toEqual({ inserted: 150, updated: 0, unchanged: 0, deleted: 0 });
    expect(embedder.embedded).toHaveLength(150);
    expect(await count()).toBe(150);
  });

  it('changes nothing and embeds nothing on a second run', async () => {
    const embedder = createFakeEmbedder();
    const stats = await ingest(db.pool, terms, embedder);
    expect(stats).toEqual({ inserted: 0, updated: 0, unchanged: 150, deleted: 0 });
    expect(embedder.embedded).toHaveLength(0);
    expect(await count()).toBe(150);
  });

  it('re-embeds only the edited term, and deletes terms removed from the list', async () => {
    const [first, ...rest] = terms;
    const edited = { ...first!, definition: `${first!.definition} Edited for the test.` };
    const embedder = createFakeEmbedder();

    const stats = await ingest(db.pool, [edited, ...rest.slice(1)], embedder);

    expect(stats).toEqual({ inserted: 0, updated: 1, unchanged: 148, deleted: 1 });
    expect(embedder.embedded).toEqual([expect.stringContaining('Edited for the test.')]);
    const { rows } = await db.pool.query('SELECT definition FROM terms WHERE acronym = $1', [first!.acronym]);
    expect(rows[0].definition).toContain('Edited for the test.');
    expect(await count()).toBe(149);
  });

  it('re-embeds everything when the embedding model changes', async () => {
    const embedder = createFakeEmbedder('another-model');
    const stats = await ingest(db.pool, terms, embedder);
    expect(stats.updated + stats.inserted).toBe(150);
    expect(embedder.embedded).toHaveLength(150);
  });
});
