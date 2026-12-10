import type { FunctionDeclaration } from '@google/genai';
import type pg from 'pg';
import { z } from 'zod';
import type { Embedder } from './embeddings.ts';
import { search } from './search.ts';

export interface ToolContext {
  pool: pg.Pool;
  embedder: Embedder;
}

export interface ToolOutput {
  /** Sent back to the model as the function response. */
  response: Record<string, unknown>;
  /** Acronyms the model has now seen; only these may be cited in the answer. */
  acronyms: string[];
}

interface Tool<Args extends z.ZodType> {
  name: string;
  description: string;
  args: Args;
  run(args: z.infer<Args>, context: ToolContext): Promise<ToolOutput>;
}

// The zod schema is the single source for both the JSON schema the model sees
// and the validation of the arguments it sends back, which may be malformed.
function defineTool<Args extends z.ZodType>(tool: Tool<Args>): Tool<Args> {
  return tool;
}

const SNIPPET_LENGTH = 120;

const searchTerms = defineTool({
  name: 'search_terms',
  description:
    'Search the medical terms dictionary by meaning and by keywords. Returns the best matches with a short snippet of each definition. Use it first for every question.',
  args: z.strictObject({
    query: z.string().trim().min(1).describe('What to look for: the question, an acronym, or key words.'),
    limit: z.int().min(1).max(10).optional().describe('How many terms to return (1-10, default 5).'),
  }),
  async run({ query, limit = 5 }, { pool, embedder }) {
    const results = await search(pool, embedder, query, { mode: 'hybrid', limit });
    const { rows } = await pool.query<{ acronym: string; definition: string }>(
      'SELECT acronym, definition FROM terms WHERE acronym = ANY ($1)',
      [results.map((result) => result.acronym)],
    );
    const definitions = new Map(rows.map((row) => [row.acronym, row.definition]));
    return {
      response: {
        results: results.map(({ acronym, full_name }) => ({
          acronym,
          full_name,
          snippet: truncate(definitions.get(acronym) ?? '', SNIPPET_LENGTH),
        })),
      },
      acronyms: results.map((result) => result.acronym),
    };
  },
});

const getTermDetails = defineTool({
  name: 'get_term_details',
  description:
    'Get the full entry of one term by its acronym: full name, category, complete definition and a usage example.',
  args: z.strictObject({
    acronym: z.string().trim().min(1).describe('The acronym exactly as returned by search_terms, e.g. "VRS" or "HMR-2".'),
  }),
  async run({ acronym }, { pool }) {
    const { rows } = await pool.query(
      `SELECT acronym, full_name, category, definition, usage_example
       FROM terms WHERE upper(acronym) = upper($1)`,
      [acronym],
    );
    const term = rows[0];
    if (!term) {
      return { response: { error: `No term with acronym "${acronym}". Use search_terms to find one.` }, acronyms: [] };
    }
    return { response: term, acronyms: [term.acronym] };
  },
});

const TOOLS = [searchTerms, getTermDetails] as const;

export const TOOL_DECLARATIONS: FunctionDeclaration[] = TOOLS.map((tool) => ({
  name: tool.name,
  description: tool.description,
  parametersJsonSchema: z.toJSONSchema(tool.args, { target: 'draft-7' }),
}));

/**
 * Runs a tool call from the model. Never throws for a bad call: an unknown
 * tool or invalid arguments become an `error` response, so the model can see
 * what went wrong and try again within its step budget.
 */
export async function runTool(name: string, rawArgs: unknown, context: ToolContext): Promise<ToolOutput> {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) {
    return { response: { error: `Unknown tool "${name}". Available: ${TOOLS.map((t) => t.name).join(', ')}.` }, acronyms: [] };
  }
  const parsed = tool.args.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return { response: { error: `Invalid arguments for ${name}: ${z.prettifyError(parsed.error)}` }, acronyms: [] };
  }
  // Each tool's run() matches its own schema; TypeScript cannot narrow the union here.
  return (tool.run as (args: unknown, context: ToolContext) => Promise<ToolOutput>)(parsed.data, context);
}

function truncate(text: string, length: number): string {
  return text.length <= length ? text : `${text.slice(0, length).trimEnd()}…`;
}
