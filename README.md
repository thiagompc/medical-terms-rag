# medical-terms-rag

A retrieval-augmented agent that answers questions about medical acronyms and terms using **only** its own dictionary. It searches, cites the terms it used, and says "I don't know" when the dictionary does not cover the question. A small evaluation suite measures how well it does that.

> **Status:** work in progress. The design is in [docs/SPEC.md](docs/SPEC.md) and the step-by-step plan is in [docs/PLAN.md](docs/PLAN.md). Commands and results below are filled in as each step lands.

## Why a fictional dictionary?

All 150 terms are made up on purpose. If they were real, the model could answer from what it already knows, and a correct answer would prove nothing about retrieval. With invented terms, the only way to get an answer right is to find it in the database, so the evaluation measures the RAG pipeline and not the model's memory.

## How it works

```
question ──> agent (Gemini, tool calling, max 5 steps)
               │
               ├── search_terms(query)        ──> hybrid search ──┐
               └── get_term_details(acronym)  ──> lookup ─────────┤
                                                                   ▼
                                               Postgres + pgvector
                                               ├── full-text index (GIN, tsvector)
                                               └── vector index (HNSW, 768 dims)
               │
               ▼
answer with [ACRONYM] citations, or "I don't know"
```

- **Ingestion:** reads `data/terms.json`, embeds each term with the Gemini API and upserts it into Postgres. A content hash skips terms that did not change, so re-running it creates no duplicates and makes no extra API calls.
- **Search:** three modes over the same table: full-text (`tsvector`), vector (cosine distance with pgvector), and hybrid, which merges both rankings with Reciprocal Rank Fusion in a single SQL query.
- **Agent:** a tool-calling loop with a step limit. Every citation must come from a tool result, and the agent abstains when the tools return nothing relevant.
- **Evals:** 30 questions (answerable ones and some the dictionary cannot answer), run with Vitest.

## Stack

TypeScript run directly by Node 24 (no build step), Postgres 16 + pgvector (Docker Compose), `pg` with hand-written SQL, zod, Gemini (`@google/genai`), Vitest.

## Running it

_Coming in step 1 of the plan._

## Results

_Filled in by `npm run eval` in step 7._

| Metric | Text | Vector | Hybrid |
| --- | --- | --- | --- |
| Hit@5 | – | – | – |
| MRR@5 | – | – | – |

| Agent metric | Score |
| --- | --- |
| Faithfulness | – |
| Correctness | – |
| Abstention | – |

## License

[MIT](LICENSE)
