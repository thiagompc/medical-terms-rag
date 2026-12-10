import { createHash } from 'node:crypto';
import { EMBEDDING_DIMENSIONS, normalize, type Embedder, type EmbeddingTask } from '../src/embeddings.ts';

export interface FakeEmbedder extends Embedder {
  /** Every text passed to embed(), across all calls. */
  readonly embedded: string[];
}

/** Deterministic, offline stand-in for the Gemini embedder: same text, same vector. */
export function createFakeEmbedder(model = 'fake-embedding'): FakeEmbedder {
  const embedded: string[] = [];
  return {
    model,
    embedded,
    async embed(texts: string[], _task: EmbeddingTask) {
      embedded.push(...texts);
      return texts.map((text) => {
        const seed = createHash('sha256').update(text).digest();
        return normalize(Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => seed[i % seed.length]! - 127.5));
      });
    },
  };
}
