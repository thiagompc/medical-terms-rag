CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE terms (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  acronym        text NOT NULL UNIQUE,
  full_name      text NOT NULL,
  category       text NOT NULL,
  definition     text NOT NULL,
  usage_example  text NOT NULL,

  -- Hash of the fields that feed the embedding. Ingestion compares it to skip
  -- terms whose content did not change, so re-runs make no API calls.
  content_hash   text NOT NULL,

  -- gemini-embedding-001 with outputDimensionality = 768.
  embedding      vector(768) NOT NULL,

  -- Full-text document, kept in sync by Postgres itself. The text search
  -- config is cast to regconfig so the expression is immutable, which a
  -- generated column requires.
  search_tsv     tsvector GENERATED ALWAYS AS (
                   setweight(to_tsvector('english'::regconfig, acronym), 'A') ||
                   setweight(to_tsvector('english'::regconfig, full_name), 'A') ||
                   setweight(to_tsvector('english'::regconfig, definition), 'B') ||
                   setweight(to_tsvector('english'::regconfig, category || ' ' || usage_example), 'C')
                 ) STORED,

  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Approximate nearest-neighbour index for cosine distance (the <=> operator).
-- Defaults (m = 16, ef_construction = 64) are plenty for a few hundred rows.
CREATE INDEX terms_embedding_hnsw_idx ON terms USING hnsw (embedding vector_cosine_ops);

-- Inverted index for @@ queries against the full-text document.
CREATE INDEX terms_search_tsv_gin_idx ON terms USING gin (search_tsv);
