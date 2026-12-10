import { setTimeout as sleep } from 'node:timers/promises';

const MAX_ATTEMPTS = 5;

/**
 * Runs `call`, retrying rate limits and server errors. Shared by the embedder
 * and the chat model, which hit the same Gemini quotas.
 */
export async function withRetry<T>(
  call: () => Promise<T>,
  log: (message: string) => void = console.log,
  label = 'Gemini API',
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      const waitMs = retryDelayMs(error, attempt);
      if (waitMs === undefined || attempt >= MAX_ATTEMPTS) throw error;
      const status = (error as { status?: unknown }).status;
      const reason = status === 429 ? 'rate limited (429)' : `returned ${String(status)}`;
      log(`${label} ${reason}; retrying in ${Math.ceil(waitMs / 1000)}s (attempt ${attempt + 1}/${MAX_ATTEMPTS})`);
      await sleep(waitMs);
    }
  }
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
