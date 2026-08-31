/**
 * Redis facade — Upstash REST when configured (rate limits, cron locks,
 * token caches), in-memory fallback for local/dev so the system runs with
 * zero external deps. Locks degrade to single-instance safety in dev.
 */
import { env } from './config';

const mem = new Map<string, { value: string; expiresAt: number }>();

function memGet(key: string): string | null {
  const e = mem.get(key);
  if (!e) return null;
  if (e.expiresAt < Date.now()) { mem.delete(key); return null; }
  return e.value;
}

export const cache = {
  async get(key: string): Promise<string | null> {
    if (env.UPSTASH_URL && env.UPSTASH_TOKEN) {
      try {
        const res = await fetch(`${env.UPSTASH_URL}/get/${encodeURIComponent(key)}`, {
          headers: { Authorization: `Bearer ${env.UPSTASH_TOKEN}` },
        });
        const j = (await res.json()) as { result?: string | null };
        return j.result ?? null;
      } catch { /* fall through to memory */ }
    }
    return memGet(key);
  },

  async set(key: string, value: string, ttlSec: number): Promise<void> {
    if (env.UPSTASH_URL && env.UPSTASH_TOKEN) {
      try {
        await fetch(`${env.UPSTASH_URL}/set/${encodeURIComponent(key)}?EX=${ttlSec}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.UPSTASH_TOKEN}` },
          body: value,
        });
        return;
      } catch { /* fall through */ }
    }
    mem.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
  },

  /** Atomic increment with TTL — returns new count. */
  async incr(key: string, ttlSec: number): Promise<number> {
    if (env.UPSTASH_URL && env.UPSTASH_TOKEN) {
      try {
        const res = await fetch(`${env.UPSTASH_URL}/incr/${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.UPSTASH_TOKEN}` },
        });
        const j = (await res.json()) as { result?: number };
        const count = j.result ?? 1;
        if (count === 1) {
          await fetch(`${env.UPSTASH_URL}/expire/${encodeURIComponent(key)}/${ttlSec}`, {
            method: 'POST', headers: { Authorization: `Bearer ${env.UPSTASH_TOKEN}` },
          });
        }
        return count;
      } catch { /* fall through */ }
    }
    const cur = Number(memGet(key) ?? '0') + 1;
    const existing = mem.get(key);
    mem.set(key, { value: String(cur), expiresAt: existing?.expiresAt ?? Date.now() + ttlSec * 1000 });
    return cur;
  },

  /** Try to acquire a distributed lock (cron overlap protection). */
  async lock(key: string, ttlSec: number): Promise<boolean> {
    const existing = await this.get(`lock:${key}`);
    if (existing) return false;
    await this.set(`lock:${key}`, String(Date.now()), ttlSec);
    return true;
  },

  async unlock(key: string): Promise<void> {
    if (env.UPSTASH_URL && env.UPSTASH_TOKEN) {
      try {
        await fetch(`${env.UPSTASH_URL}/del/${encodeURIComponent(`lock:${key}`)}`, {
          method: 'POST', headers: { Authorization: `Bearer ${env.UPSTASH_TOKEN}` },
        });
        return;
      } catch { /* fall through */ }
    }
    mem.delete(`lock:${key}`);
  },
};
