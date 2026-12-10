-- The three search modes, as SQL functions. Each one can be called directly
-- from psql to try it out, for example:
--
--   SELECT * FROM search_text('chest pain after cold drinks', 5);
--
-- BEGIN ATOMIC bodies are parsed when the function is created, so a typo fails
-- the migration instead of the first search, and Postgres records that
-- search_hybrid depends on the other two.


-- Turns a natural-language question into a full-text query that matches ANY of
-- its words. websearch_to_tsquery would require ALL of them, and a question like
-- "what treats chest pain from cold drinks?" would match almost nothing.
--
--   question_tsquery('What treats chest pain?')  ->  'chest' | 'pain' | 'treat'
--
-- The english config stems the words and drops stop words, the same way the
-- search_tsv column was built. Returns NULL if only stop words are left.
CREATE FUNCTION question_tsquery(question text) RETURNS tsquery
LANGUAGE sql IMMUTABLE
BEGIN ATOMIC
  SELECT string_agg(quote_literal(lexeme), ' | ')::tsquery
  FROM unnest(tsvector_to_array(to_tsvector('english'::regconfig, question))) AS lexeme;
END;


-- The question split into upper-case tokens, to spot acronyms it mentions.
--
--   question_tokens('What does hmr-2 mean?')  ->  {WHAT, DOES, HMR-2, MEAN, ""}
CREATE FUNCTION question_tokens(question text) RETURNS text[]
LANGUAGE sql IMMUTABLE
RETURN regexp_split_to_array(upper(question), '[^A-Z0-9-]+');


-- Full-text search. Score = ts_rank_cd normalized to [0, 1), plus 1 when the
-- question names the term's acronym, so a named acronym always comes first.
CREATE FUNCTION search_text(question text, max_results integer DEFAULT 5)
RETURNS TABLE (acronym text, full_name text, score double precision)
LANGUAGE sql STABLE
BEGIN ATOMIC
  SELECT
    t.acronym,
    t.full_name,
    COALESCE(ts_rank_cd(t.search_tsv, q, 32), 0)
      + CASE WHEN t.acronym = ANY (question_tokens(question)) THEN 1 ELSE 0 END
  FROM terms AS t, question_tsquery(question) AS q
  WHERE t.search_tsv @@ q
     OR t.acronym = ANY (question_tokens(question))
  ORDER BY 3 DESC, 1
  LIMIT max_results;
END;


-- Vector search. Score = cosine similarity (1 - cosine distance), higher is
-- better. Ordering by the bare distance expression is what lets the HNSW index
-- answer the query.
CREATE FUNCTION search_vector(question_embedding vector, max_results integer DEFAULT 5)
RETURNS TABLE (acronym text, full_name text, score double precision)
LANGUAGE sql STABLE
BEGIN ATOMIC
  SELECT
    t.acronym,
    t.full_name,
    1 - (t.embedding <=> question_embedding)
  FROM terms AS t
  ORDER BY t.embedding <=> question_embedding
  LIMIT max_results;
END;


-- Hybrid search with Reciprocal Rank Fusion:
--   1. take the top `candidates` of each search;
--   2. each list gives every term it found 1 / (rrf_k + its position);
--   3. add the two votes and sort.
-- It only looks at positions, never at the scores, so there is nothing to tune
-- between ts_rank and cosine similarity, which live on unrelated scales.
-- WITH ORDINALITY numbers the rows in the order each function returned them,
-- which is its ranking. FULL OUTER JOIN keeps terms found by only one list.
CREATE FUNCTION search_hybrid(
  question text,
  question_embedding vector,
  max_results integer DEFAULT 5,
  candidates integer DEFAULT 20,
  rrf_k integer DEFAULT 60
)
RETURNS TABLE (acronym text, full_name text, score double precision)
LANGUAGE sql STABLE
BEGIN ATOMIC
  SELECT
    COALESCE(by_text.acronym, by_vector.acronym),
    COALESCE(by_text.full_name, by_vector.full_name),
    COALESCE(1.0 / (rrf_k + by_text.position), 0)
      + COALESCE(1.0 / (rrf_k + by_vector.position), 0)
  FROM search_text(question, GREATEST(candidates, max_results))
         WITH ORDINALITY AS by_text (acronym, full_name, score, position)
  FULL OUTER JOIN search_vector(question_embedding, GREATEST(candidates, max_results))
         WITH ORDINALITY AS by_vector (acronym, full_name, score, position)
    ON by_text.acronym = by_vector.acronym
  ORDER BY 3 DESC, 1
  LIMIT max_results;
END;
