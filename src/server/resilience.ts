/**
 * Resilience primitives for agent execution: timeouts, retries and cancellation.
 * Pure utilities with no database or LLM dependencies so they are easy to test.
 */

export class TimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} timed out after ${Math.round(ms / 1000)}s.`);
    this.name = 'TimeoutError';
  }
}

/** An error whose message is safe and meaningful to show directly to the end user. */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserFacingError';
  }
}

export class CancelledError extends Error {
  constructor(message = 'Execution was cancelled.') {
    super(message);
    this.name = 'CancelledError';
  }
}

export interface ExecutionConfig {
  /** Per-attempt timeout for a single agent/LLM call. */
  timeoutMs: number;
  /** Retries after the first attempt (so total attempts = maxRetries + 1). */
  maxRetries: number;
  /** Base delay for exponential backoff between attempts. */
  retryBaseDelayMs: number;
}

function readPositiveInt(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= min ? Math.floor(parsed) : fallback;
}

/** Configurable via AGENT_TIMEOUT_MS, AGENT_MAX_RETRIES, AGENT_RETRY_BASE_DELAY_MS. */
export function getExecutionConfig(): ExecutionConfig {
  return {
    timeoutMs: readPositiveInt('AGENT_TIMEOUT_MS', 90_000, 1000),
    maxRetries: Math.min(readPositiveInt('AGENT_MAX_RETRIES', 2, 0), 5),
    retryBaseDelayMs: readPositiveInt('AGENT_RETRY_BASE_DELAY_MS', 1500, 0),
  };
}

/**
 * Runs `fn` with a signal that aborts on timeout or when `parent` aborts.
 * Rejects with TimeoutError / CancelledError even if `fn` ignores the signal.
 */
export async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  ms: number,
  label: string,
  parent?: AbortSignal,
): Promise<T> {
  if (parent?.aborted) throw new CancelledError();

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new TimeoutError(label, ms);
      controller.abort(err);
      reject(err);
    }, ms);

    onParentAbort = () => {
      const err = new CancelledError();
      controller.abort(err);
      reject(err);
    };
    parent?.addEventListener('abort', onParentAbort, { once: true });
  });

  try {
    return await Promise.race([fn(controller.signal), guard]);
  } finally {
    if (timer) clearTimeout(timer);
    if (onParentAbort) parent?.removeEventListener('abort', onParentAbort);
    // Prevent an unhandled rejection from the losing `guard` promise.
    guard.catch(() => undefined);
  }
}

/**
 * Decides whether an error is worth retrying. Authentication, configuration,
 * validation and cancellation errors are deterministic, so retrying only wastes time.
 */
export function isRetryableError(err: unknown): boolean {
  if (err instanceof CancelledError) return false;
  if (err instanceof TimeoutError) return true;
  // Malformed structured output from the model: a retry usually fixes it.
  if (err instanceof SyntaxError) return true;

  const raw = err instanceof Error ? err.message : String(err);
  if (
    /GEMINI_API_KEY is not configured|PERMISSION_DENIED|API_KEY_INVALID|UNAUTHENTICATED|INVALID_ARGUMENT|NOT_FOUND|\b(400|401|403|404)\b/.test(
      raw,
    )
  ) {
    return false;
  }
  return /RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE_EXCEEDED|INTERNAL|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|\b(429|500|502|503|504)\b/i.test(
    raw,
  );
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RetryOptions {
  retries: number;
  baseDelayMs: number;
  signal?: AbortSignal;
  shouldRetry?: (err: unknown) => boolean;
  onRetry?: (info: { attempt: number; maxAttempts: number; error: unknown }) => void | Promise<void>;
}

/** Calls `fn` up to `retries + 1` times with exponential backoff. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  const maxAttempts = opts.retries + 1;
  const shouldRetry = opts.shouldRetry ?? isRetryableError;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (opts.signal?.aborted) throw new CancelledError();
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (err instanceof CancelledError || attempt >= maxAttempts || !shouldRetry(err)) {
        throw err;
      }
      await opts.onRetry?.({ attempt, maxAttempts, error: err });
      await sleep(opts.baseDelayMs * 2 ** (attempt - 1), opts.signal);
    }
  }
  throw lastError;
}
