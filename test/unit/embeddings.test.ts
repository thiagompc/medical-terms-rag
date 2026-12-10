import { describe, expect, it } from 'vitest';
import { normalize, toVectorLiteral } from '../../src/embeddings.ts';
import { retryDelayMs } from '../../src/retry.ts';
import { contentHash, documentText } from '../../src/ingest.ts';
import type { Term } from '../../src/terms.ts';

const term: Term = {
  acronym: 'XQR',
  full_name: 'Xylo Quartz Reflex',
  category: 'neurology',
  definition: 'A reflex that only appears during infections, described here for tests.',
  usage_example: 'XQR was absent.',
};

describe('normalize', () => {
  it('scales a vector to unit length', () => {
    expect(normalize([3, 4])).toEqual([0.6, 0.8]);
  });

  it('leaves a zero vector alone instead of dividing by zero', () => {
    expect(normalize([0, 0])).toEqual([0, 0]);
  });
});

describe('retryDelayMs', () => {
  const rateLimited = Object.assign(new Error('Quota exceeded. Please retry in 41.107s.'), { status: 429 });

  it('waits as long as a 429 asks, plus a margin', () => {
    expect(retryDelayMs(rateLimited, 1)).toBe(41_607);
  });

  it('backs off exponentially on server errors', () => {
    const unavailable = Object.assign(new Error('Service unavailable'), { status: 503 });
    expect(retryDelayMs(unavailable, 1)).toBe(2_000);
    expect(retryDelayMs(unavailable, 3)).toBe(8_000);
  });

  it('does not retry client errors', () => {
    expect(retryDelayMs(Object.assign(new Error('Bad request'), { status: 400 }), 1)).toBeUndefined();
    expect(retryDelayMs(new Error('network down'), 1)).toBeUndefined();
  });
});

describe('toVectorLiteral', () => {
  it('uses the pgvector text format', () => {
    expect(toVectorLiteral([0.5, -1, 2])).toBe('[0.5,-1,2]');
  });
});

describe('contentHash', () => {
  it('is stable for the same term and model', () => {
    expect(contentHash(term, 'm1')).toBe(contentHash({ ...term }, 'm1'));
  });

  it('changes when the embedded text or the model changes', () => {
    const base = contentHash(term, 'm1');
    expect(contentHash({ ...term, definition: `${term.definition} Edited.` }, 'm1')).not.toBe(base);
    expect(contentHash(term, 'm2')).not.toBe(base);
  });

  it('covers every field of the term', () => {
    expect(documentText(term)).toContain(term.usage_example);
    expect(documentText(term)).toContain(term.category);
  });
});
