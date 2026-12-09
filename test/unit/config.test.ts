import { describe, expect, it } from 'vitest';
import { loadDbConfig, loadGeminiConfig } from '../../src/config.ts';

describe('loadDbConfig', () => {
  it('accepts a postgres URL', () => {
    const config = loadDbConfig({ DATABASE_URL: 'postgres://rag:rag@localhost:5432/medical_terms' });
    expect(config.DATABASE_URL).toContain('medical_terms');
  });

  it('does not need a Gemini key', () => {
    expect(() => loadDbConfig({ DATABASE_URL: 'postgresql://localhost/db' })).not.toThrow();
  });

  it('rejects a missing or non-postgres URL', () => {
    expect(() => loadDbConfig({})).toThrow(/DATABASE_URL/);
    expect(() => loadDbConfig({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(/DATABASE_URL/);
  });
});

describe('loadGeminiConfig', () => {
  it('fills in default model names', () => {
    const config = loadGeminiConfig({ GEMINI_API_KEY: 'test-key' });
    expect(config.GEMINI_EMBEDDING_MODEL).toBe('gemini-embedding-001');
    expect(config.GEMINI_CHAT_MODEL).toBe('gemini-2.5-flash');
  });

  it('treats an empty key as missing', () => {
    expect(() => loadGeminiConfig({ GEMINI_API_KEY: '' })).toThrow(/GEMINI_API_KEY is required/);
  });
});
