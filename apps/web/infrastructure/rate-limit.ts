/** Sliding-window rate limiter on the cache facade (Upstash in prod, memory in dev). */
import { cache } from './redis';

export interface RateLimitResult { allowed: boolean; count: number; limit: number; retryAfterSec: number; }

export async function rateLimit(
  bucket: string,
  identifier: string,
  limit: number,
  windowSec: number,
): Promise<RateLimitResult> {
  const key = `rl:${bucket}:${identifier}`;
  const count = await cache.incr(key, windowSec);
  return {
    allowed: count <= limit,
    count,
    limit,
    retryAfterSec: count > limit ? windowSec : 0,
  };
}

/** Helper for route handlers — throws a typed RateLimitError when exceeded. */
import { RateLimitError } from '@isp-os/contracts';
export async function enforceRateLimit(bucket: string, identifier: string, limit: number, windowSec: number): Promise<void> {
  const r = await rateLimit(bucket, identifier, limit, windowSec);
  if (!r.allowed) throw new RateLimitError(r.retryAfterSec);
}
