/**
 * Generic retry policy (spec §33). Retries only desired-state (idempotent)
 * operations; ladder computed here, persisted by the caller.
 */

export interface RetryPolicy {
  maxAttempts: number;
  initialDelayMs: number;
  multiplier: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  initialDelayMs: 2_000,
  multiplier: 2,
  maxDelayMs: 5 * 60_000,
};

export function computeBackoffMs(attempt: number, policy: RetryPolicy = DEFAULT_RETRY_POLICY): number {
  const raw = policy.initialDelayMs * Math.pow(policy.multiplier, Math.max(0, attempt - 1));
  const jitter = 0.75 + Math.random() * 0.5;           // ±25% jitter against thundering herds
  return Math.min(policy.maxDelayMs, Math.round(raw * jitter));
}

export function nextAttemptAt(attempt: number, policy: RetryPolicy = DEFAULT_RETRY_POLICY, from = new Date()): Date {
  return new Date(from.getTime() + computeBackoffMs(attempt, policy));
}

/** Terminal when attempts exhausted — caller marks PERMANENT_FAILURE + alerts. */
export function isTerminal(attempt: number, policy: RetryPolicy = DEFAULT_RETRY_POLICY): boolean {
  return attempt >= policy.maxAttempts;
}

/** Attempt a fn with the ladder in-process (for API-call retries). */
export async function withRetries<T>(
  fn: () => Promise<T>,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  onRetry?: (attempt: number, err: unknown, delayMs: number) => void,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= policy.maxAttempts) break;
      const delay = computeBackoffMs(attempt, policy);
      onRetry?.(attempt, err, delay);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}
