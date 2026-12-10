import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.ts';
import { documentText, ingest } from '../../src/ingest.ts';
import { search } from '../../src/search.ts';
import { loadTerms, type Term } from '../../src/terms.ts';
import { createFakeEmbedder } from '../fake-embedder.ts';
import { createTestDatabase, type TestDatabase } from './test-database.ts';

// The fake embedder maps equal texts to equal vectors and anything else to an
// unrelated one. That is enough to test the SQL deterministically: a query equal
// to a term's document text must come back first in vector search.
const embedder = createFakeEmbedder();

describe('search', () => {
  let db: TestDatabase;
  let terms: Term[];
  const byAcronym = (acronym: string) => terms.find((term) => term.acronym === acronym)!;
  const acronyms = (results: { acronym: string }[]) => results.map((result) => result.acronym);

  beforeAll(async () => {
    db = await createTestDatabase();
    await migrate(db.pool);
    terms = await loadTerms();
    await ingest(db.pool, terms, embedder);
  });

  afterAll(async () => {
    await db?.drop();
  });

  describe('text', () => {
    it('matches any word of a natural-language question, not all of them', async () => {
      const results = await search(db.pool, undefined, 'why does my chest tighten after cold drinks?', { mode: 'text' });
      expect(acronyms(results)).toContain('PCL');
    });

    it('stems words, so plural and singular match', async () => {
      const results = await search(db.pool, undefined, 'stress fracture', { mode: 'text' });
      expect(acronyms(results)[0]).toBe('BPV'); // definition says "stress fractures"
    });

    it('puts a term first when the question names its acronym', async () => {
      const results = await search(db.pool, undefined, 'What does hmr-2 mean?', { mode: 'text' });
      expect(acronyms(results)[0]).toBe('HMR-2');
    });

    it('returns nothing for a question made only of stop words', async () => {
      expect(await search(db.pool, undefined, 'what is the', { mode: 'text' })).toEqual([]);
    });

    it('needs no embedder', async () => {
      await expect(search(db.pool, undefined, 'fever', { mode: 'text' })).resolves.toBeDefined();
    });
  });

  describe('vector', () => {
    it('returns the term whose embedding is closest, with similarity 1 for an identical text', async () => {
      const [first] = await search(db.pool, embedder, documentText(byAcronym('VRS')), { mode: 'vector' });
      expect(first?.acronym).toBe('VRS');
      expect(first?.score).toBeCloseTo(1, 5);
    });

    it('always returns `limit` results, even with no word in common', async () => {
      expect(await search(db.pool, embedder, 'zzz', { mode: 'vector', limit: 3 })).toHaveLength(3);
    });

    it('refuses to run without an embedder', async () => {
      await expect(search(db.pool, undefined, 'fever', { mode: 'vector' })).rejects.toThrow(/needs an embedder/);
    });
  });

  describe('hybrid', () => {
    it('ranks first a term that both lists rank first', async () => {
      // Exact document text: first in vector search, and its acronym is in the text.
      const results = await search(db.pool, embedder, documentText(byAcronym('PCL')), { mode: 'hybrid' });
      expect(acronyms(results)[0]).toBe('PCL');
      expect(results[0]?.score).toBeCloseTo(2 / 61, 6); // 1/(60+1) from each list
    });

    it('keeps terms found by only one of the lists', async () => {
      // "zzz" matches no word, so every result comes from vector search alone.
      const results = await search(db.pool, embedder, 'zzz', { mode: 'hybrid', limit: 5 });
      expect(results).toHaveLength(5);
      expect(results[0]?.score).toBeCloseTo(1 / 61, 6);
    });

    it('returns scores in descending order', async () => {
      const results = await search(db.pool, embedder, 'chest pain cold drink', { mode: 'hybrid', limit: 10 });
      const scores = results.map((result) => result.score);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
    });
  });

  it('returns nothing for an empty query in every mode', async () => {
    for (const mode of ['text', 'vector', 'hybrid'] as const) {
      expect(await search(db.pool, embedder, '   ', { mode })).toEqual([]);
    }
  });
});
