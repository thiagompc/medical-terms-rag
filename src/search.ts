import type pg from 'pg';
import { toVectorLiteral, type Embedder } from './embeddings.ts';

export const SEARCH_MODES = ['text', 'vector', 'hybrid'] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export interface SearchResult {
  acronym: string;
  full_name: string;
  /** Higher is better. The scale depends on the mode, so only compare scores within one mode. */
  score: number;
}

export interface SearchOptions {
  mode?: SearchMode;
  limit?: number;
}

/**
 * Finds the terms most relevant to `query`. The ranking itself lives in the
 * SQL functions of migrations/002_search_functions.sql; this only embeds the
 * question when needed and calls the right one. Text mode needs no embedder;
 * vector and hybrid embed the question once, with the `query` task type.
 */
export async function search(
  pool: pg.Pool,
  embedder: Embedder | undefined,
  query: string,
  { mode = 'hybrid', limit = 5 }: SearchOptions = {},
): Promise<SearchResult[]> {
  if (!query.trim()) return [];

  if (mode === 'text') {
    return rows(await pool.query('SELECT * FROM search_text($1, $2)', [query, limit]));
  }

  if (!embedder) throw new Error(`${mode} search needs an embedder`);
  const [vector] = await embedder.embed([query], 'query');
  const embedding = toVectorLiteral(vector!);

  if (mode === 'vector') {
    return rows(await pool.query('SELECT * FROM search_vector($1, $2)', [embedding, limit]));
  }
  return rows(await pool.query('SELECT * FROM search_hybrid($1, $2, $3)', [query, embedding, limit]));
}

function rows(result: pg.QueryResult): SearchResult[] {
  return result.rows.map((row) => ({ acronym: row.acronym, full_name: row.full_name, score: Number(row.score) }));
}

if (import.meta.main) {
  const { parseArgs } = await import('node:util');
  const { createPool } = await import('./db/pool.ts');
  const { createGeminiEmbedder } = await import('./embeddings.ts');

  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { mode: { type: 'string' }, limit: { type: 'string', default: '5' } },
  });
  const query = positionals.join(' ');
  const modes = values.mode ? [values.mode] : SEARCH_MODES;
  if (!query || !modes.every((m): m is SearchMode => (SEARCH_MODES as readonly string[]).includes(m))) {
    console.error('Usage: npm run search -- "question" [--mode text|vector|hybrid] [--limit 5]');
    process.exit(1);
  }

  const pool = createPool();
  try {
    const embedder = modes.some((m) => m !== 'text') ? createGeminiEmbedder() : undefined;
    for (const mode of modes) {
      const results = await search(pool, embedder, query, { mode, limit: Number(values.limit) });
      console.log(`\n${mode}`);
      if (!results.length) console.log('  (no results)');
      results.forEach((r, i) => console.log(`  ${i + 1}. ${r.acronym.padEnd(7)} ${r.score.toFixed(4)}  ${r.full_name}`));
    }
  } finally {
    await pool.end();
  }
}
