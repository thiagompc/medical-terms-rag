import { z } from 'zod';

type Env = Record<string, string | undefined>;

const dbSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
});

const geminiSchema = z.object({
  GEMINI_API_KEY: z.string().min(1, 'GEMINI_API_KEY is required (see .env.example)'),
  GEMINI_EMBEDDING_MODEL: z.string().min(1).default('gemini-embedding-001'),
  GEMINI_CHAT_MODEL: z.string().min(1).default('gemini-2.5-flash'),
});

export type DbConfig = z.infer<typeof dbSchema>;
export type GeminiConfig = z.infer<typeof geminiSchema>;

/** Settings needed to talk to Postgres. Does not require a Gemini key. */
export function loadDbConfig(env: Env = process.env): DbConfig {
  return parse(dbSchema, env);
}

/** Settings needed to call the Gemini API. */
export function loadGeminiConfig(env: Env = process.env): GeminiConfig {
  return parse(geminiSchema, env);
}

function parse<T extends z.ZodType>(schema: T, env: Env): z.infer<T> {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
