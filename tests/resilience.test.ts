import { describe, expect, it, vi } from 'vitest';
import {
  CancelledError,
  TimeoutError,
  getExecutionConfig,
  isRetryableError,
  withRetry,
  withTimeout,
} from '../src/server/resilience.ts';

describe('withTimeout', () => {
  it('resolves when the call finishes in time', async () => {
    await expect(withTimeout(async () => 'ok', 500, 'op')).resolves.toBe('ok');
  });

  it('rejects with TimeoutError even if the call ignores the abort signal', async () => {
    const never = () => new Promise<string>(() => {});
    await expect(withTimeout(never, 30, 'Slow agent')).rejects.toBeInstanceOf(TimeoutError);
  });

  it('aborts the signal handed to the call on timeout', async () => {
    let seen: AbortSignal | undefined;
    await expect(
      withTimeout(
        (s) => {
          seen = s;
          return new Promise<void>(() => {});
        },
        20,
        'op',
      ),
    ).rejects.toThrow(/timed out/);
    expect(seen?.aborted).toBe(true);
  });

  it('rejects with CancelledError when the parent signal aborts mid-call', async () => {
    const parent = new AbortController();
    const p = withTimeout(() => new Promise<void>(() => {}), 5000, 'op', parent.signal);
    parent.abort();
    await expect(p).rejects.toBeInstanceOf(CancelledError);
  });

  it('fails fast when the parent is already aborted', async () => {
    const parent = new AbortController();
    parent.abort();
    const fn = vi.fn(async () => 'x');
    await expect(withTimeout(fn, 100, 'op', parent.signal)).rejects.toBeInstanceOf(CancelledError);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('isRetryableError', () => {
  it.each([
    [new TimeoutError('x', 1000), true],
    [new SyntaxError('Unexpected token'), true],
    [new Error('503 UNAVAILABLE: model overloaded'), true],
    [new Error('429 RESOURCE_EXHAUSTED'), true],
    [new Error('fetch failed'), true],
    [new Error('PERMISSION_DENIED: bad key'), false],
    [new Error('API_KEY_INVALID'), false],
    [new Error('GEMINI_API_KEY is not configured.'), false],
    [new Error('400 INVALID_ARGUMENT'), false],
    [new CancelledError(), false],
    [new Error('something unrelated'), false],
  ])('%s -> %s', (err, expected) => {
    expect(isRetryableError(err)).toBe(expected);
  });
});

describe('withRetry', () => {
  const transient = () => new Error('503 UNAVAILABLE');

  it('retries transient failures and returns the eventual result', async () => {
    const fn = vi
      .fn<(attempt: number) => Promise<string>>()
      .mockRejectedValueOnce(transient())
      .mockRejectedValueOnce(transient())
      .mockResolvedValue('done');
    const onRetry = vi.fn();
    await expect(withRetry(fn, { retries: 2, baseDelayMs: 1, onRetry })).resolves.toBe('done');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('gives up after the configured number of retries and throws the last error', async () => {
    const fn = vi.fn(async () => {
      throw transient();
    });
    await expect(withRetry(fn, { retries: 2, baseDelayMs: 1 })).rejects.toThrow('503');
    expect(fn).toHaveBeenCalledTimes(3); // 1 attempt + 2 retries
  });

  it('does not retry non-retryable errors', async () => {
    const fn = vi.fn(async () => {
      throw new Error('PERMISSION_DENIED');
    });
    await expect(withRetry(fn, { retries: 5, baseDelayMs: 1 })).rejects.toThrow('PERMISSION_DENIED');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('stops waiting between retries when cancelled', async () => {
    const ctl = new AbortController();
    const fn = vi.fn(async () => {
      throw transient();
    });
    const p = withRetry(fn, { retries: 3, baseDelayMs: 10_000, signal: ctl.signal });
    setTimeout(() => ctl.abort(), 20);
    await expect(p).rejects.toBeInstanceOf(CancelledError);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('getExecutionConfig', () => {
  it('uses defaults and honours valid environment overrides', () => {
    const prev = { ...process.env };
    try {
      delete process.env['AGENT_TIMEOUT_MS'];
      delete process.env['AGENT_MAX_RETRIES'];
      expect(getExecutionConfig()).toMatchObject({ timeoutMs: 90_000, maxRetries: 2 });

      process.env['AGENT_TIMEOUT_MS'] = '5000';
      process.env['AGENT_MAX_RETRIES'] = '4';
      expect(getExecutionConfig()).toMatchObject({ timeoutMs: 5000, maxRetries: 4 });

      process.env['AGENT_TIMEOUT_MS'] = 'garbage';
      process.env['AGENT_MAX_RETRIES'] = '999';
      const cfg = getExecutionConfig();
      expect(cfg.timeoutMs).toBe(90_000); // invalid -> default
      expect(cfg.maxRetries).toBe(5); // clamped
    } finally {
      process.env = prev;
    }
  });
});
