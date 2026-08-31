/** Alert engine (spec §57): open/ack/resolve with dedupe per subject+rule. */
import { prisma } from '@/infrastructure/db';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';

export type Severity = 'INFO' | 'WARNING' | 'CRITICAL';

export async function openAlert(input: {
  ruleKey: string; severity?: Severity; subjectKind?: string; subjectId?: string;
  message: string; metadata?: Record<string, unknown>;
}) {
  // Dedupe: one OPEN alert per (ruleKey, subjectId)
  const existing = await prisma.alert.findFirst({
    where: { ruleKey: input.ruleKey, subjectId: input.subjectId ?? null, status: 'OPEN' },
  });
  if (existing) return existing;
  const alert = await prisma.alert.create({
    data: {
      ruleKey: input.ruleKey, severity: input.severity ?? 'WARNING',
      subjectKind: input.subjectKind, subjectId: input.subjectId,
      message: input.message, metadata: input.metadata as never,
    },
  });
  await enqueueEvent(prisma, {
    eventType: 'ALERT_OPENED' as never, aggregateType: 'alert', aggregateId: alert.id,
    correlationId: newCorrelationId(),
    payload: { alertId: alert.id, ruleKey: input.ruleKey, severity: input.severity ?? 'WARNING', message: input.message, subjectKind: input.subjectKind, subjectId: input.subjectId },
    source: 'alerts',
  });
  drainOutboxAsync();
  return alert;
}

export async function acknowledgeAlert(id: string, adminId: string) {
  return prisma.alert.update({
    where: { id },
    data: { status: 'ACK', acknowledgedAt: new Date(), acknowledgedBy: adminId },
  });
}

export async function resolveAlert(id: string) {
  const alert = await prisma.alert.update({
    where: { id }, data: { status: 'RESOLVED', resolvedAt: new Date() },
  });
  await enqueueEvent(prisma, {
    eventType: 'ALERT_RESOLVED' as never, aggregateType: 'alert', aggregateId: id,
    correlationId: newCorrelationId(), payload: { alertId: id, ruleKey: alert.ruleKey }, source: 'alerts',
  });
  drainOutboxAsync();
  return alert;
}

/** Auto-resolve helpers used by watchers (router back online, agent seen). */
export async function resolveForSubject(ruleKey: string, subjectId: string) {
  await prisma.alert.updateMany({
    where: { ruleKey, subjectId, status: { in: ['OPEN', 'ACK'] } },
    data: { status: 'RESOLVED', resolvedAt: new Date() },
  });
}

export async function listAlerts(opts: { status?: string; severity?: string; limit?: number } = {}) {
  const where: Record<string, unknown> = {};
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  if (opts.severity) where.severity = opts.severity;
  return prisma.alert.findMany({
    where, orderBy: [{ status: 'asc' }, { openedAt: 'desc' }],
    take: Math.min(opts.limit ?? 100, 500),
  });
}

export async function alertCounts() {
  const grouped = await prisma.alert.groupBy({ by: ['status', 'severity'], _count: true });
  return grouped;
}
