import type { Content } from '@google/genai';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, I_DONT_KNOW, MAX_STEPS, type ChatModel } from '../../src/agent.ts';
import { migrate } from '../../src/db/migrate.ts';
import { ingest } from '../../src/ingest.ts';
import { loadTerms } from '../../src/terms.ts';
import type { ToolContext } from '../../src/tools.ts';
import { createFakeEmbedder } from '../fake-embedder.ts';
import { createTestDatabase, type TestDatabase } from './test-database.ts';

const call = (name: string, args: Record<string, unknown>): Content => ({
  role: 'model',
  parts: [{ functionCall: { name, args } }],
});
const text = (value: string): Content => ({ role: 'model', parts: [{ text: value }] });

/**
 * Plays back a fixed list of model replies and records every conversation it
 * was shown, so tests can check what the tools sent back to the model.
 */
function scriptedModel(replies: Content[]): ChatModel & { seen: Content[][] } {
  const seen: Content[][] = [];
  let next = 0;
  return {
    model: 'scripted',
    seen,
    async generate({ contents }) {
      seen.push(structuredClone(contents));
      const reply = replies[Math.min(next++, replies.length - 1)];
      if (!reply) throw new Error('scripted model has no replies');
      return reply;
    },
  };
}

/** The function responses the model received in its last turn. */
function lastToolResponses(model: { seen: Content[][] }) {
  const conversation = model.seen.at(-1)!;
  return conversation.at(-1)!.parts!.map((part) => part.functionResponse?.response);
}

describe('ask', () => {
  let db: TestDatabase;
  let context: ToolContext;

  beforeAll(async () => {
    db = await createTestDatabase();
    await migrate(db.pool);
    const embedder = createFakeEmbedder();
    await ingest(db.pool, await loadTerms(), embedder);
    context = { pool: db.pool, embedder };
  });

  afterAll(async () => {
    await db?.drop();
  });

  it('runs tools, feeds their results back and returns a grounded answer', async () => {
    const model = scriptedModel([
      call('search_terms', { query: 'PCL' }),
      call('get_term_details', { acronym: 'PCL' }),
      text('It is Pellingham Chest Lock [PCL], an esophageal spasm triggered by cold drinks.'),
    ]);

    const result = await ask('What is PCL?', model, context);

    expect(result.outcome).toBe('answer');
    expect(result.answer).toContain('[PCL]');
    expect(result.citations).toEqual(['PCL']);
    expect(result.steps).toBe(3);
    expect(result.toolCalls.map((c) => c.name)).toEqual(['search_terms', 'get_term_details']);
    expect(lastToolResponses(model)[0]).toMatchObject({ acronym: 'PCL', category: 'cardiology' });
  });

  it('returns search results with a truncated definition snippet', async () => {
    const model = scriptedModel([call('search_terms', { query: 'PCL', limit: 3 }), text(I_DONT_KNOW)]);
    await ask('What is PCL?', model, context);

    const { results } = lastToolResponses(model)[0] as { results: { acronym: string; snippet: string }[] };
    // With the fake embedder, the vector list is arbitrary, so only check PCL is there.
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.acronym)).toContain('PCL');
    for (const { snippet } of results) expect(snippet.length).toBeLessThanOrEqual(121);
  });

  it('rejects an answer that cites a term no tool returned', async () => {
    const model = scriptedModel([
      call('search_terms', { query: 'PCL' }),
      text('It is treated with [ZZZ].'),
    ]);
    const result = await ask('How is PCL treated?', model, context);

    expect(result.outcome).toBe('ungrounded');
    expect(result.answer).toBe(I_DONT_KNOW);
    expect(result.unsupportedCitations).toEqual(['ZZZ']);
    expect(result.draft).toBe('It is treated with [ZZZ].');
  });

  it('rejects an answer without citations', async () => {
    const model = scriptedModel([call('search_terms', { query: 'aspirin' }), text('Take 500 mg.')]);
    const result = await ask('Aspirin dose?', model, context);
    expect(result.outcome).toBe('ungrounded');
    expect(result.answer).toBe(I_DONT_KNOW);
  });

  it('normalizes the model saying it does not know', async () => {
    const model = scriptedModel([call('search_terms', { query: 'aspirin' }), text("I don't know.")]);
    const result = await ask('Aspirin dose?', model, context);
    expect(result.outcome).toBe('abstained');
    expect(result.answer).toBe(I_DONT_KNOW);
  });

  it('stops after MAX_STEPS model calls if the model never answers', async () => {
    const model = scriptedModel([call('search_terms', { query: 'again' })]);
    const result = await ask('Loop forever', model, context);
    expect(result.outcome).toBe('step_limit');
    expect(result.answer).toBe(I_DONT_KNOW);
    expect(model.seen).toHaveLength(MAX_STEPS);
  });

  it('sends invalid arguments and unknown tools back as errors instead of throwing', async () => {
    const model = scriptedModel([
      {
        role: 'model',
        parts: [
          { functionCall: { name: 'get_term_details', args: {} } },
          { functionCall: { name: 'delete_terms', args: {} } },
          { functionCall: { name: 'get_term_details', args: { acronym: 'NOPE' } } },
        ],
      },
      text(I_DONT_KNOW),
    ]);
    await ask('Break things', model, context);

    const [invalid, unknown, missing] = lastToolResponses(model) as { error: string }[];
    expect(invalid?.error).toMatch(/Invalid arguments for get_term_details/);
    expect(unknown?.error).toMatch(/Unknown tool "delete_terms"/);
    expect(missing?.error).toMatch(/No term with acronym "NOPE"/);
  });

  it('keeps the model replies untouched in the conversation, thought signatures included', async () => {
    const signed: Content = {
      role: 'model',
      parts: [{ functionCall: { name: 'search_terms', args: { query: 'PCL' } }, thoughtSignature: 'sig-123' }],
    };
    const model = scriptedModel([signed, text(I_DONT_KNOW)]);
    await ask('What is PCL?', model, context);
    expect(model.seen[1]?.[1]).toEqual(signed);
  });
});
