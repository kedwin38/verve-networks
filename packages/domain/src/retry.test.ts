import { describe, it, expect } from 'vitest';
import { computeBackoffMs, isTerminal, withRetries, DEFAULT_RETRY_POLICY } from './retry';

describe('retry ladder (spec §33)', () => {
  it('exponential backoff with jitter and cap', () => {
    const d1 = computeBackoffMs(1, { ...DEFAULT_RETRY_POLICY, multiplier: 2, maxDelayMs: 1_000_000 });
    const d3 = computeBackoffMs(3, { ...DEFAULT_RETRY_POLICY, multiplier: 2, maxDelayMs: 1_000_000 });
    const d10 = computeBackoffMs(10, DEFAULT_RETRY_POLICY);
    expect(d1).toBeGreaterThanOrEqual(1500);        // 2000 × 0.75
    expect(d1).toBeLessThanOrEqual(3000);           // 2000 × 1.25
    expect(d3).toBeGreaterThan(d1);
    expect(d10).toBeLessThanOrEqual(DEFAULT_RETRY_POLICY.maxDelayMs * 1.25);
  });

  it('terminal after maxAttempts', () => {
    expect(isTerminal(4)).toBe(false);
    expect(isTerminal(5)).toBe(true);
    expect(isTerminal(6)).toBe(true);
  });

  it('withRetries retries then succeeds', async () => {
    let attempts = 0;
    const result = await withRetries(
      async () => { attempts++; if (attempts < 3) throw new Error('flaky'); return 'ok'; },
      { maxAttempts: 5, initialDelayMs: 1, multiplier: 1, maxDelayMs: 2 },
    );
    expect(result).toBe('ok');
    expect(attempts).toBe(3);
  });

  it('withRetries exhausts and rethrows', async () => {
    await expect(
      withRetries(async () => { throw new Error('always'); },
        { maxAttempts: 2, initialDelayMs: 1, multiplier: 1, maxDelayMs: 2 }),
    ).rejects.toThrow('always');
  });
});
