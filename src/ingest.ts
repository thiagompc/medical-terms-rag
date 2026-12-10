import { createHash } from 'node:crypto';
import type pg from 'pg';
import { createPool } from './db/pool.ts';
import { createGeminiEmbedder, EMBEDDING_DIMENSIONS, toVectorLiteral, type Embedder } from './embeddings.ts';
import { loadTerms, type Term } from './terms.ts';

export interface IngestStats {
  inserted: number;
  updated: number;
  unchanged: number;
  deleted: number;
}

/** The text that gets embedded for a term. Labels help the model tell the fields apart. */
export function documentText(term: Term): string {
  return [
    `Acronym: ${term.acronym}`,
    `Full name: ${term.full_name}`,
    `Category: ${term.category}`,
    `Definition: ${term.definition}`,
    `Example: ${term.usage_example}`,
  ].join('\n');
}

/**
 * Changes whenever the stored embedding would be different: the embedded text,
 * the model or the number of dimensions. Switching models therefore re-embeds
 * everything on the next run, without a manual reset.
 */
export function contentHash(term: Term, model: string): string {
  return createHash('sha256')
    .update(`${model}\n${EMBEDDING_DIMENSIONS}\n${documentText(term)}`)
    .digest('hex');
}

/**
 * Makes the `terms` table match `terms` exactly: inserts new terms, updates
 * changed ones, deletes those no longer in the list. Only new or changed terms
 * are embedded, so a second run with the same data makes no API calls.
 */
export async function ingest(pool: pg.Pool, terms: Term[], embedder: Embedder): Promise<IngestStats> {
  const { rows } = await pool.query<{ acronym: string; content_hash: string }>(
    'SELECT acronym, content_hash FROM terms',
  );
  const storedHashes = new Map(rows.map((row) => [row.acronym, row.content_hash]));

  const changed = terms
    .map((term) => ({ term, hash: contentHash(term, embedder.model) }))
    .filter(({ term, hash }) => storedHashes.get(term.acronym) !== hash);
  const wanted = new Set(terms.map((term) => term.acronym));
  const removed = [...storedHashes.keys()].filter((acronym) => !wanted.has(acronym));

  // Embed before opening the transaction: the API can take minutes when rate
  // limited, and a transaction should not stay open across network calls.
  const vectors = changed.length
    ? await embedder.embed(changed.map(({ term }) => documentText(term)), 'document')
    : [];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const [i, { term, hash }] of changed.entries()) {
      await client.query(
        `INSERT INTO terms (acronym, full_name, category, definition, usage_example, content_hash, embedding)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (acronym) DO UPDATE SET
           full_name     = EXCLUDED.full_name,
           category      = EXCLUDED.category,
           definition    = EXCLUDED.definition,
           usage_example = EXCLUDED.usage_example,
           content_hash  = EXCLUDED.content_hash,
           embedding     = EXCLUDED.embedding,
           updated_at    = now()`,
        [term.acronym, term.full_name, term.category, term.definition, term.usage_example, hash, toVectorLiteral(vectors[i]!)],
      );
    }
    if (removed.length) {
      await client.query('DELETE FROM terms WHERE acronym = ANY($1)', [removed]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  const updated = changed.filter(({ term }) => storedHashes.has(term.acronym)).length;
  return {
    inserted: changed.length - updated,
    updated,
    unchanged: terms.length - changed.length,
    deleted: removed.length,
  };
}

if (import.meta.main) {
  const pool = createPool();
  try {
    const started = performance.now();
    const stats = await ingest(pool, await loadTerms(), createGeminiEmbedder());
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(
      `Inserted ${stats.inserted}, updated ${stats.updated}, unchanged ${stats.unchanged}, deleted ${stats.deleted} (${seconds}s)`,
    );
  } finally {
    await pool.end();
  }
}
