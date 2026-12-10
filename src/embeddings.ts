import { GoogleGenAI } from '@google/genai';
import { loadGeminiConfig, type GeminiConfig } from './config.ts';
import { withRetry } from './retry.ts';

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

export function createGeminiEmbedder(
  config: GeminiConfig = loadGeminiConfig(),
  log: (message: string) => void = console.log,
): Embedder {
  const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  const model = config.GEMINI_EMBEDDING_MODEL;

  async function embedBatch(texts: string[], task: EmbeddingTask): Promise<number[][]> {
    const response = await withRetry(
      () =>
        ai.models.embedContent({
          model,
          contents: texts,
          config: { taskType: TASK_TYPES[task], outputDimensionality: EMBEDDING_DIMENSIONS },
        }),
      log,
      'Embeddings API',
    );
    const vectors = (response.embeddings ?? []).map((embedding) => embedding.values ?? []);
    if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS)) {
      throw new Error(`Unexpected embeddings response: ${vectors.length} vectors for ${texts.length} texts`);
    }
    return vectors.map(normalize);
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

/** pgvector's text input format: "[0.1,0.2,...]". */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(',')}]`;
}
