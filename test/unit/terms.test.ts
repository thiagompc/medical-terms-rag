import { describe, expect, it } from 'vitest';
import { CATEGORIES, loadTerms, parseTerms, type Term } from '../../src/terms.ts';

const valid: Term = {
  acronym: 'XQR',
  full_name: 'Xylo Quartz Reflex',
  category: 'neurology',
  definition: 'A reflex that only appears during infections, described here for tests.',
  usage_example: 'XQR was absent.',
};

describe('data/terms.json', async () => {
  const terms = await loadTerms();

  it('has 150 valid terms', () => {
    expect(terms).toHaveLength(150);
  });

  it('covers every category with 15 terms each', () => {
    const counts = Object.groupBy(terms, (term) => term.category);
    for (const category of CATEGORIES) {
      expect(counts[category], category).toHaveLength(15);
    }
  });
});

describe('parseTerms', () => {
  it('accepts a valid term and hyphenated acronyms', () => {
    expect(parseTerms([valid, { ...valid, acronym: 'PFX-30' }])).toHaveLength(2);
  });

  it('rejects duplicate acronyms regardless of case', () => {
    expect(() => parseTerms([valid, { ...valid }])).toThrow(/duplicate acronym "XQR"/);
  });

  it('rejects lower-case acronyms, unknown categories and extra fields', () => {
    expect(() => parseTerms([{ ...valid, acronym: 'xqr' }])).toThrow(/acronym must look like/);
    expect(() => parseTerms([{ ...valid, category: 'dermatology' }])).toThrow(/category/);
    expect(() => parseTerms([{ ...valid, notes: 'x' }])).toThrow(/notes/);
  });

  it('rejects definitions too short to retrieve on', () => {
    expect(() => parseTerms([{ ...valid, definition: 'Too short.' }])).toThrow(/too short/);
  });
});
