# Plan

Each step ends with something runnable and becomes one or two small commits.

| # | Step | Done when |
| --- | --- | --- |
| 0 | Spec and plan | `docs/SPEC.md` and this file are reviewed |
| 1 | Setup: TypeScript, tsx, Vitest, Docker Compose, `.env.example` | `docker compose up -d` starts the database and `npm test` runs |
| 2 | SQL schema and migration script | `npm run db:migrate` creates the table and indexes |
| 3 | Dataset of 150 fictional terms and validation | Schema test passes; acronyms are unique |
| 4 | Ingestion with Gemini embeddings | Two runs in a row: 150 rows and no API calls on the second |
| 5 | Text, vector and hybrid search | `npm run search -- "question" --mode hybrid` prints the top 5 |
| 6 | Agent with tool calling | `npm run ask -- "question"` answers with citations or "I don't know" |
| 7 | Evals (30 questions, Hit@5, MRR, faithfulness, abstention) | `npm run eval` writes `evals/results.json` |
| 8 | README with how to run and a results table | Someone can run it from scratch using only the README |
