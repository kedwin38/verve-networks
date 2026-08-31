/**
 * System settings — the "everything configurable" backbone (core directive).
 * Values are JSON; admin UI edits them live; consumers read with defaults.
 */
import { prisma } from '@/infrastructure/db';

const memCache = new Map<string, { value: unknown; at: number }>();
const TTL_MS = 15_000;

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const hit = memCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T;
  const row = await prisma.systemSetting.findUnique({ where: { key } });
  const value = (row?.value ?? fallback) as T;
  memCache.set(key, { value, at: Date.now() });
  return value;
}

export async function getSettings(): Promise<Record<string, unknown>> {
  const rows = await prisma.systemSetting.findMany({ orderBy: { key: 'asc' } });
  const out: Record<string, unknown> = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function setSetting(key: string, value: unknown, updatedBy: string): Promise<void> {
  await prisma.systemSetting.upsert({
    where: { key },
    update: { value: value as never, updatedBy, updatedAt: new Date() },
    create: { key, value: value as never, updatedBy },
  });
  memCache.delete(key);
}

export async function getNumber(key: string, fallback: number): Promise<number> {
  const v = await getSetting<unknown>(key, fallback);
  return typeof v === 'number' ? v : Number(v) || fallback;
}

export async function getIntArray(key: string, fallback: number[]): Promise<number[]> {
  const v = await getSetting<unknown>(key, fallback);
  if (Array.isArray(v)) return v.map(Number);
  if (typeof v === 'string') { try { return JSON.parse(v).map(Number); } catch { /* */ } }
  return fallback;
}
