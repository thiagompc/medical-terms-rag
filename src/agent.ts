import { GoogleGenAI, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import { loadGeminiConfig, type GeminiConfig } from './config.ts';
import { withRetry } from './retry.ts';
import { runTool, TOOL_DECLARATIONS, type ToolContext } from './tools.ts';

export const MAX_STEPS = 5;
export const I_DONT_KNOW = "I don't know: the dictionary has no information about this.";

export const SYSTEM_PROMPT = `You answer questions about a dictionary of medical acronyms and terms.
The terms are fictional: you know nothing about them except what the tools return. Never use outside medical knowledge.

How to work:
1. Always call search_terms first, even when the question names an acronym.
2. Call get_term_details when you need a term's full definition, or to follow a reference to another term.
3. Answer only with facts from tool results, in one to three sentences.
4. Cite every term you use with its acronym in square brackets, for example [VRS].
5. If the tool results do not answer the question, reply exactly: ${I_DONT_KNOW}`;

/** One model turn: given the conversation so far, return the model's next message. */
export interface ChatModel {
  readonly model: string;
  generate(request: { system: string; contents: Content[]; tools: FunctionDeclaration[] }): Promise<Content>;
}

export interface ToolCallRecord {
  name: string;
  args: unknown;
  response: Record<string, unknown>;
}

export interface AgentResult {
  /** What the user sees: a grounded answer, or I_DONT_KNOW. */
  answer: string;
  /** The model's own final text, before the grounding check. */
  draft: string;
  /** Acronyms cited as [ACRONYM] in the draft. */
  citations: string[];
  /** Citations of terms no tool returned in this conversation. */
  unsupportedCitations: string[];
  /** Every acronym the tools returned, in order of first appearance. */
  retrieved: string[];
  toolCalls: ToolCallRecord[];
  /** Model calls made. */
  steps: number;
  /**
   * answer: grounded answer. abstained: the model said it does not know.
   * ungrounded: the draft cited nothing, or cited terms it never retrieved.
   * step_limit: the model was still calling tools after MAX_STEPS.
   */
  outcome: 'answer' | 'abstained' | 'ungrounded' | 'step_limit';
}

const CITATION = /\[([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)?)\]/g;

/**
 * The agent loop: let the model call tools until it writes an answer, then
 * check that the answer is grounded in what the tools returned.
 */
export async function ask(
  question: string,
  model: ChatModel,
  context: ToolContext,
  maxSteps: number = MAX_STEPS,
): Promise<AgentResult> {
  const contents: Content[] = [{ role: 'user', parts: [{ text: question }] }];
  const retrieved = new Set<string>();
  const toolCalls: ToolCallRecord[] = [];

  for (let step = 1; step <= maxSteps; step++) {
    const reply = await model.generate({ system: SYSTEM_PROMPT, contents, tools: TOOL_DECLARATIONS });
    // Keep the reply exactly as received: Gemini 3 models attach thought
    // signatures to their parts and reject a conversation that drops them.
    contents.push(reply);

    const calls = (reply.parts ?? []).flatMap((part) => (part.functionCall ? [part.functionCall] : []));
    if (calls.length === 0) {
      const draft = (reply.parts ?? []).map((part) => part.text ?? '').join('').trim();
      return finish(draft, step);
    }

    const responses: Part[] = [];
    for (const call of calls) {
      const name = call.name ?? '';
      const output = await runTool(name, call.args, context);
      output.acronyms.forEach((acronym) => retrieved.add(acronym));
      toolCalls.push({ name, args: call.args, response: output.response });
      responses.push({ functionResponse: { ...(call.id ? { id: call.id } : {}), name, response: output.response } });
    }
    contents.push({ role: 'user', parts: responses });
  }

  return result(I_DONT_KNOW, '', [], maxSteps, 'step_limit');

  function finish(draft: string, steps: number): AgentResult {
    const citations = [...new Set(Array.from(draft.matchAll(CITATION), (match) => match[1]!))];
    if (/^i don'?t know/i.test(draft)) return result(I_DONT_KNOW, draft, citations, steps, 'abstained');
    const grounded = citations.length > 0 && citations.every((acronym) => retrieved.has(acronym));
    return result(grounded ? draft : I_DONT_KNOW, draft, citations, steps, grounded ? 'answer' : 'ungrounded');
  }

  function result(answer: string, draft: string, citations: string[], steps: number, outcome: AgentResult['outcome']): AgentResult {
    return {
      answer,
      draft,
      citations,
      unsupportedCitations: citations.filter((acronym) => !retrieved.has(acronym)),
      retrieved: [...retrieved],
      toolCalls,
      steps,
      outcome,
    };
  }
}

export function createGeminiChatModel(
  config: GeminiConfig = loadGeminiConfig(),
  log: (message: string) => void = console.log,
): ChatModel {
  const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY });
  const model = config.GEMINI_CHAT_MODEL;
  return {
    model,
    async generate({ system, contents, tools }) {
      const response = await withRetry(
        () =>
          ai.models.generateContent({
            model,
            contents,
            config: { systemInstruction: system, tools: [{ functionDeclarations: tools }], temperature: 0 },
          }),
        log,
        'Chat API',
      );
      const content = response.candidates?.[0]?.content;
      if (!content) {
        throw new Error(`The model returned no content (finish reason: ${response.candidates?.[0]?.finishReason ?? 'unknown'})`);
      }
      return content;
    },
  };
}

if (import.meta.main) {
  const { createPool } = await import('./db/pool.ts');
  const { createGeminiEmbedder } = await import('./embeddings.ts');

  const question = process.argv.slice(2).join(' ').trim();
  if (!question) {
    console.error('Usage: npm run ask -- "question"');
    process.exit(1);
  }

  const pool = createPool();
  try {
    const chat = createGeminiChatModel();
    const result = await ask(question, chat, { pool, embedder: createGeminiEmbedder() });
    console.log(`\n${result.answer}\n`);
    console.log(`outcome: ${result.outcome} · ${result.steps} model call(s) · ${chat.model}`);
    for (const call of result.toolCalls) console.log(`  ${call.name}(${JSON.stringify(call.args)})`);
    if (result.outcome === 'ungrounded') console.log(`  rejected draft: ${result.draft}`);
  } finally {
    await pool.end();
  }
}
