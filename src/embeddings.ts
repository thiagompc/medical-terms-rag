import { setTimeout as sleep } from 'node:timers/promises';
import { GoogleGenAI } from '@google/genai';
import { loadGeminiConfig, type GeminiConfig } from './config.ts';

export const EMBEDDING_DIMENSIONS = 768;

/** `document` for texts stored in the database, `query` for user questions. */
export type EmbeddingTask = 'document' | 'query';

/**
 * Turns texts into unit-length vectors, one per text, in the same order.
 * Ingestion and search depend on this type, not on Gemini, so tests can pass a fake.
 */
export interface Embedder {
  readonly model: string;
  embed(texts: string[], task: EmbeddingTask): Promise<number[][]>;
}

const TASK_TYPES = { document: 'RETRIEVAL_DOCUMENT', query: 'RETRIEVAL_QUERY' } as const;

// The API rejects more than 100 texts per call.
const MAX_BATCH = 100;
const MAX_ATTEMPTS = 5;

export function createGeminiEmbedder(
  config: GeminiConfig = loadGeminiConfig(),
  log: (message: string) => void = console.log,
): Embedder {
  const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  const model = config.GEMINI_EMBEDDING_MODEL;

  async function embedBatch(texts: string[], task: EmbeddingTask): Promise<number[][]> {
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await ai.models.embedContent({
          model,
          contents: texts,
          config: { taskType: TASK_TYPES[task], outputDimensionality: EMBEDDING_DIMENSIONS },
        });
        const vectors = (response.embeddings ?? []).map((embedding) => embedding.values ?? []);
        if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
          throw new Error(`Unexpected embeddings response: ${vectors.length} vectors for ${texts.length} texts`);
        }
        return vectors.map(normalize);
      } catch (error) {
        const waitMs = retryDelayMs(error, attempt);
        if (waitMs === undefined || attempt >= MAX_ATTEMPTS) throw error;
        log(`Rate limited by the embeddings API; retrying in ${Math.ceil(waitMs / 1000)}s (attempt ${attempt + 1}/${MAX_ATTEMPTS})`);
        await sleep(waitMs);
      }
    }
  }

  return {
    model,
    async embed(texts, task) {
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += MAX_BATCH) {
        vectors.push(...(await embedBatch(texts.slice(start, start + MAX_BATCH), task)));
      }
      return vectors;
    },
  };
}

/**
 * Gemini only returns unit-length vectors at the full 3072 dimensions; a
 * truncated 768-dim vector must be normalized by the caller. Cosine distance
 * would rank the same either way, but unit vectors keep scores comparable and
 * let inner product and cosine agree.
 */
export function normalize(vector: number[]): number[] {
  const norm = Math.hypot(...vector);
  return norm === 0 ? vector : vector.map((x) => x / norm);
}

/**
 * How long to wait before retrying, or undefined if the error is not worth
 * retrying. On 429 the API says how long to wait ("Please retry in 41.1s");
 * on 5xx we back off exponentially.
 */
export function retryDelayMs(error: unknown, attempt: number): number | undefined {
  const status = (error as { status?: unknown })?.status;
  if (status === 429) {
    const match = /retry in ([\d.]+)s/i.exec(String((error as Error).message));
    return match ? Math.ceil(Number(match[1]) * 1000) + 500 : 2 ** attempt * 5_000;
  }
  if (typeof status === 'number' && status >= 500) return 2 ** attempt * 1_000;
  return undefined;
}

/** pgvector's text input format: "[0.1,0.2,...]". */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}
