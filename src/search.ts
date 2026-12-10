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

/** Reciprocal Rank Fusion constant; 60 is the value from the original paper and the usual default. */
const RRF_K = 60;
/** How many candidates each list contributes to the hybrid fusion. */
const HYBRID_CANDIDATES = 20;

// Full-text query with OR semantics. websearch_to_tsquery would AND every word,
// so a natural question ("what treats chest pain from cold drinks?") would only
// match a term containing all of them. Instead, the question is normalized with
// the same english config as the column (stemming, stop words), and its lexemes
// are joined with |. ts_rank_cd then ranks terms that cover more of them higher.
// If the question has only stop words this is NULL, and nothing matches.
const TEXT_QUERY = `(
  SELECT string_agg(quote_literal(lexeme), ' | ')::tsquery AS q
  FROM unnest(tsvector_to_array(to_tsvector('english', $1))) AS lexeme
)`;

// Acronyms are short and easy to miss among the other words, so a term whose
// acronym appears as a token of the question gets +1. ts_rank_cd with
// normalization 32 is in [0, 1), so an acronym hit always ranks first.
const TEXT_SCORE = `
  COALESCE(ts_rank_cd(search_tsv, q, 32), 0)
  + CASE WHEN upper(acronym) = ANY (regexp_split_to_array(upper($1), '[^A-Z0-9-]+')) THEN 1 ELSE 0 END`;

const TEXT_MATCHES = `
  FROM terms, ${TEXT_QUERY} AS text_query
  WHERE search_tsv @@ q
     OR upper(acronym) = ANY (regexp_split_to_array(upper($1), '[^A-Z0-9-]+'))`;

const TEXT_SQL = `
  SELECT acronym, full_name, ${TEXT_SCORE} AS score
  ${TEXT_MATCHES}
  ORDER BY score DESC, acronym
  LIMIT $2`;

// Cosine distance is in [0, 2]; 1 - distance gives a similarity where higher is
// better. ORDER BY the bare distance expression is what lets the HNSW index serve it.
const VECTOR_SQL = `
  SELECT acronym, full_name, 1 - (embedding <=> $1::vector) AS score
  FROM terms
  ORDER BY embedding <=> $1::vector
  LIMIT $2`;

// Reciprocal Rank Fusion: each list votes 1 / (k + rank) for its candidates,
// and the votes are summed. It only uses positions, so it needs no tuning to
// combine ts_rank and cosine similarity, which live on unrelated scales.
// A term found by one list only still gets that list's vote (FULL OUTER JOIN).
const HYBRID_SQL = `
  WITH text_ranked AS (
    SELECT id, row_number() OVER (ORDER BY score DESC, acronym) AS rank
    FROM (
      SELECT id, acronym, ${TEXT_SCORE} AS score
      ${TEXT_MATCHES}
      ORDER BY score DESC, acronym
      LIMIT $4
    ) AS candidates
  ),
  vector_ranked AS (
    SELECT id, row_number() OVER (ORDER BY distance) AS rank
    FROM (
      SELECT id, embedding <=> $2::vector AS distance
      FROM terms
      ORDER BY embedding <=> $2::vector
      LIMIT $4
    ) AS candidates
  )
  SELECT t.acronym, t.full_name,
         COALESCE(1.0 / (${RRF_K} + tr.rank), 0) + COALESCE(1.0 / (${RRF_K} + vr.rank), 0) AS score
  FROM text_ranked tr
  FULL OUTER JOIN vector_ranked vr USING (id)
  JOIN terms t USING (id)
  ORDER BY score DESC, t.acronym
  LIMIT $3`;

/**
 * Finds the terms most relevant to `query`. Text mode needs no embedder;
 * vector and hybrid embed the query once with the `query` task type.
 */
export async function search(
  pool: pg.Pool,
  embedder: Embedder | undefined,
  query: string,
  { mode = 'hybrid', limit = 5 }: SearchOptions = {},
): Promise<SearchResult[]> {
  if (!query.trim()) return [];

  if (mode === 'text') {
    return rows(await pool.query(TEXT_SQL, [query, limit]));
  }

  if (!embedder) throw new Error(`${mode} search needs an embedder`);
  const [vector] = await embedder.embed([query], 'query');
  const literal = toVectorLiteral(vector!);

  if (mode === 'vector') {
    return rows(await pool.query(VECTOR_SQL, [literal, limit]));
  }
  return rows(await pool.query(HYBRID_SQL, [query, literal, limit, Math.max(HYBRID_CANDIDATES, limit)]));
}

// pg returns numeric expressions as strings to avoid losing precision; scores
// are small floats, so Number() is safe.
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
