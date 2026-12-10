# Spec: medical-terms-rag

## Goal

Answer questions about medical acronyms and terms using **only** a custom dictionary, through an agent that searches, cites its sources, and says "I don't know" when the dictionary does not cover the question. This is a standalone proof of concept: it uses no code or data from any company.

The dictionary is **fictional** on purpose. With real terms, the model could answer from what it already knows, and we could not tell whether the answer came from the knowledge base. With invented terms, a correct answer is only possible if retrieval worked.

## Out of scope

- Web UI (interaction is through the command line).
- Authentication, multi-user support and deployment.
- Incremental ingestion per file: ingestion always reads the whole JSON.

## Stack

| Piece | Choice | Why |
| --- | --- | --- |
| Language | TypeScript (Node 24, ESM) | Project requirement |
| Runtime | Node's built-in type stripping | Node 24 runs `.ts` files directly: no build step and no extra dependency. Only erasable syntax is allowed (no `enum`, no parameter properties) |
| Database | Postgres 16 + `pgvector` (Docker Compose) | Full-text and vector search in the same database and the same query |
| Database access | `pg` with hand-written SQL | Search is the core of the project; an ORM would hide exactly what we want to show |
| Validation | `zod` | One schema validates both the dataset and the tool arguments |
| LLM and embeddings | Gemini via `@google/genai` | Project requirement; model names live in `.env` |
| Tests and evals | Vitest | Project requirement |

## Data model

Table `terms`:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `serial` PK | |
| `acronym` | `text` UNIQUE | Natural key, used for upserts and citations |
| `full_name` | `text` | |
| `category` | `text` | E.g. cardiology, lab tests, pharmacology |
| `definition` | `text` | |
| `usage_example` | `text` | |
| `content_hash` | `text` | Hash of the content; avoids recomputing unchanged embeddings |
| `embedding` | `vector(768)` | |
| `search_tsv` | generated `tsvector` | Weights: acronym and full name (A), definition (B), category and example (C); `english` config |

Indexes: HNSW on `embedding` with `vector_cosine_ops`, and GIN on `search_tsv`.

## Ingestion

1. Read `data/terms.json` and validate it with zod.
2. Compute each term's `content_hash`.
3. Embed only new or changed terms (`taskType: RETRIEVAL_DOCUMENT`, `outputDimensionality: 768`, normalized vector).
4. Write with `INSERT ... ON CONFLICT (acronym) DO UPDATE`.

Acceptance: running it twice in a row creates no duplicate rows, and the second run makes no embedding API calls.

## Search

Shared signature: `search(query, { mode: 'text' | 'vector' | 'hybrid', limit = 5 })`, returning `{ acronym, full_name, score }[]`.

The ranking lives in Postgres functions (`search_text`, `search_vector`, `search_hybrid` in `migrations/002_search_functions.sql`), so each query is written once, in full, and can be run directly from `psql`. The TypeScript side only embeds the question and calls the right function.

- **Text:** the question's lexemes (english config: stemming, stop words removed) joined with OR and ranked with `ts_rank_cd`. `websearch_to_tsquery` is not used because it ANDs every word, so a natural-language question would rarely match. A term whose acronym appears as a token of the question is boosted to the top.
- **Vector:** embed the query (`taskType: RETRIEVAL_QUERY`) and order by cosine distance (`<=>`).
- **Hybrid:** Reciprocal Rank Fusion (k = 60) of both lists, in a single SQL query with CTEs.

## Agent

- Tools:
  - `search_terms(query: string, limit?: number)`: hybrid search; returns acronym, full name and a definition snippet.
  - `get_term_details(acronym: string)`: returns the full term, or an error if the acronym does not exist.
- Chat model: `gemini-3.5-flash`, temperature 0. Tool argument schemas are generated from the same zod schemas that validate the calls; an invalid call or unknown tool goes back to the model as an `error` response instead of failing the run.
- Limit of **5 steps** (model calls). If it is exceeded, the answer is "I don't know".
- The answer cites the acronyms it used as `[ACRONYM]`, and every citation must come from a tool result in the same conversation.
- If no tool returns enough grounding, the answer is "I don't know: the dictionary has no information about this."
- Grounding is enforced in code, not only asked for in the prompt: a final answer with no citations, or citing a term no tool returned, is replaced by "I don't know". Each run reports an outcome (`answer`, `abstained`, `ungrounded`, `step_limit`) and keeps the model's original draft for the evals.

## Evaluation

`evals/questions.json` holds 30 questions:

- about 24 answerable, each with `expected_acronyms` and `expected_answer`;
- about 6 with no answer in the dictionary, which must get "I don't know".

Metrics:

| Metric | How it is measured |
| --- | --- |
| Hit@5 per mode (text, vector, hybrid) | Share of answerable questions with at least one expected acronym in the top 5 |
| MRR@5 per mode | Mean of 1/rank of the first expected acronym |
| Faithfulness | LLM judge: is every claim in the answer supported by the terms the tools returned? (0 or 1) |
| Correctness | LLM judge: does the answer match `expected_answer`? (0 or 1) |
| Abstention | Share of unanswerable questions where the agent said "I don't know" |

Evals call the API, so they run as a separate command (`npm run eval`) and are not part of `npm test`. Results go to `evals/results.json` and to the README table.

## Configuration (`.env`)

```
DATABASE_URL=postgres://rag:rag@localhost:5432/medical_terms
GEMINI_API_KEY=
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
GEMINI_CHAT_MODEL=gemini-3.5-flash
```
