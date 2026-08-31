/**
 * Audit framework (spec §37, §122) — hash-chained, monotonic seq.
 * Every sensitive mutation flows through recordAudit() with before/after state.
 */
import { createHash } from 'node:crypto';
import { prisma } from '@/infrastructure/db';
import { sha256Hex } from '@isp-os/crypto';
import { redact } from '@isp-os/crypto';

export interface AuditInput {
  actorType: 'ADMIN' | 'CUSTOMER' | 'SYSTEM' | 'AGENT' | 'PROVIDER';
  actorId?: string | null;
  action: string;                       // e.g. "subscription.activate"
  resourceType: string;                 // "Subscription" | "Payment" | "Router" | …
  resourceId: string;
  beforeState?: unknown;
  afterState?: unknown;
  result?: 'SUCCESS' | 'FAILURE';
  sourceIp?: string;
  userAgent?: string;
  correlationId?: string;
}

function canonical(v: unknown): string {
  if (v === undefined || v === null) return 'null';
  try { return JSON.stringify(redact(v)); } catch { return String(v); }
}

export async function recordAudit(input: AuditInput): Promise<void> {
  // Serialize chain appends with a transaction + advisory lock so seq/prevHash stay linear.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(918273645)`;
    const last = await tx.auditLog.findFirst({ orderBy: { seq: 'desc' } });
    const seq = (last?.seq ?? 0n) + 1n;
    const prevHash = last?.entryHash ?? 'GENESIS';
    const entryHash = sha256Hex(
      `${seq}|${prevHash}|${input.actorType}|${input.actorId ?? ''}|${input.action}|${input.resourceType}|${input.resourceId}|${canonical(input.beforeState)}|${canonical(input.afterState)}|${input.result ?? 'SUCCESS'}`,
    );
    await tx.auditLog.create({
      data: {
        seq, prevHash, entryHash,
        actorType: input.actorType,
        actorId: input.actorId ?? null,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId,
        beforeState: input.beforeState === undefined ? undefined : (redact(input.beforeState) as never),
        afterState: input.afterState === undefined ? undefined : (redact(input.afterState) as never),
        result: input.result ?? 'SUCCESS',
        sourceIp: input.sourceIp,
        userAgent: input.userAgent,
        correlationId: input.correlationId,
      },
    });
  });
}

/** Verify the whole chain (cron: audit-verify). Returns first broken seq or null. */
export async function verifyAuditChain(): Promise<{ ok: boolean; brokenAt?: bigint; checked: number }> {
  const logs = await prisma.auditLog.findMany({ orderBy: { seq: 'asc' } });
  let prev = 'GENESIS';
  let checked = 0;
  for (const log of logs) {
    const expect = sha256Hex(
      `${log.seq}|${prev}|${log.actorType}|${log.actorId ?? ''}|${log.action}|${log.resourceType}|${log.resourceId}|${canonical(log.beforeState)}|${canonical(log.afterState)}|${log.result}`,
    );
    if (log.prevHash !== prev || log.entryHash !== expect) {
      return { ok: false, brokenAt: log.seq, checked };
    }
    prev = log.entryHash;
    checked++;
  }
  return { ok: true, checked };
}

export async function queryAudit(filters: {
  resourceType?: string; resourceId?: string; actorType?: string; actorId?: string;
  from?: Date; to?: Date; limit?: number; offset?: number;
}) {
  const where: Record<string, unknown> = {};
  if (filters.resourceType) where.resourceType = filters.resourceType;
  if (filters.resourceId) where.resourceId = filters.resourceId;
  if (filters.actorType) where.actorType = filters.actorType;
  if (filters.actorId) where.actorId = filters.actorId;
  if (filters.from || filters.to) {
    where.createdAt = {
      ...(filters.from ? { gte: filters.from } : {}),
      ...(filters.to ? { lte: filters.to } : {}),
    };
  }
  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({
      where, orderBy: { seq: 'desc' },
      take: Math.min(filters.limit ?? 50, 200), skip: filters.offset ?? 0,
    }),
    prisma.auditLog.count({ where }),
  ]);
  return { rows, total };
}
