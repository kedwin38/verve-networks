/**
 * Job scheduler (spec §58–59) — cron sweep orchestration.
 * Every job: CRON_SECRET-verified at the route, Redis lock here (overlap
 * protection), JobRecord lifecycle, and RECONCILIATION-BASED work (safe under
 * Vercel cron's best-effort missed/duplicated invocations).
 */
import { randomUUID } from 'node:crypto';
import { prisma } from '@/infrastructure/db';
import { cache } from '@/infrastructure/redis';
import { logger } from '@/infrastructure/logger';
import { drainOutbox } from '@/modules/events/dispatcher';
import '@/modules/events/consumers';        // register all consumers (composition root)

export type JobType =
  | 'outbox-relay' | 'expiry' | 'fup' | 'provision-retry' | 'payment-reconcile'
  | 'network-reconcile' | 'usage-aggregate' | 'router-health' | 'agent-watchdog'
  | 'session-cleanup' | 'audit-verify' | 'db-maintenance';

export interface JobResult { [key: string]: unknown; }

/** Run a named sweep with lock + job record + error capture. */
export async function runJob(jobType: JobType, work: () => Promise<JobResult>, trigger = 'CRON'): Promise<JobResult & { jobId: string }> {
  const jobId = randomUUID();
  const lockTtlSec = 120;                       // < cron interval → overlap impossible
  const locked = await cache.lock(`job:${jobType}`, lockTtlSec);
  if (!locked) {
    logger.debug('job skipped — previous run still holds lock', { jobType });
    return { jobId, skipped: true };
  }
  const record = await prisma.jobRecord.create({
    data: { id: jobId, jobType, status: 'RUNNING', trigger, startedAt: new Date() },
  });
  try {
    const result = await work();
    await prisma.jobRecord.update({
      where: { id: jobId },
      data: { status: 'SUCCESS', completedAt: new Date(), result: result as never },
    });
    logger.info('job complete', { jobType, jobId, ...result });
    return { jobId, ...result };
  } catch (err) {
    await prisma.jobRecord.update({
      where: { id: jobId },
      data: { status: 'FAILED', completedAt: new Date(), error: (err as Error).message },
    });
    logger.error('job failed', { jobType, jobId, error: (err as Error).message });
    throw err;
  } finally {
    await cache.unlock(`job:${jobType}`);
  }
}

// ── the sweeps ────────────────────────────────────────────────────────────────
export async function jobOutboxRelay(): Promise<JobResult> {
  const dispatched = await drainOutbox(200);
  return { dispatched };
}

export async function jobExpiry(): Promise<JobResult> {
  const { sweepExpiries } = await import('@/modules/subscriptions/service');
  return sweepExpiries(200);
}

export async function jobFup(): Promise<JobResult> {
  const { sweepFup } = await import('@/modules/fup/service');
  return sweepFup(200);
}

export async function jobProvisionRetry(): Promise<JobResult> {
  const { sweepCommandRetries } = await import('@/modules/network/service');
  return sweepCommandRetries(100);
}

export async function jobPaymentReconcile(): Promise<JobResult> {
  const { reconcileStalePayments } = await import('@/modules/payments/service');
  return reconcileStalePayments(5, 50);
}

export async function jobNetworkReconcile(): Promise<JobResult> {
  // Ask every router for a full sync — commands flow through the agent;
  // ingestSync() (on result) computes + repairs drift (spec §69).
  const { enqueueCommand } = await import('@/modules/network/service');
  const routers = await prisma.router.findMany({ where: { status: { not: 'OFFLINE' } } });
  let queued = 0;
  for (const r of routers) {
    await enqueueCommand({
      routerId: r.id, kind: 'SYNC_FULL',
      idempotencyKey: `sync:${r.id}:${Math.floor(Date.now() / 900_000)}`,
      correlationId: `recon-${r.id}-${Date.now()}`,
    });
    queued++;
  }
  return { syncQueued: queued };
}

export async function jobUsageAggregate(): Promise<JobResult> {
  const { dispatchPending } = await import('@/modules/notifications/service');
  const notifications = await dispatchPending(50);
  return { notifications };
}

export async function jobRouterHealth(): Promise<JobResult> {
  const { enqueueCommand } = await import('@/modules/network/service');
  const routers = await prisma.router.findMany();
  let queued = 0;
  for (const r of routers) {
    await enqueueCommand({
      routerId: r.id, kind: 'HEALTH_CHECK',
      idempotencyKey: `health:${r.id}:${Math.floor(Date.now() / 300_000)}`,
      correlationId: `health-${r.id}-${Date.now()}`,
    });
    queued++;
  }
  return { healthQueued: queued };
}

export async function jobAgentWatchdog(): Promise<JobResult> {
  const { openAlert, resolveForSubject } = await import('@/modules/alerts/service');
  const staleCut = new Date(Date.now() - 10 * 60_000);
  const staleAgents = await prisma.agentIdentity.findMany({
    where: { revokedAt: null, OR: [{ lastSeenAt: { lt: staleCut } }, { lastSeenAt: null, enrolledAt: { lt: staleCut } }] },
  });
  for (const a of staleAgents) {
    await openAlert({
      ruleKey: 'AGENT_MISSING', severity: 'CRITICAL', subjectKind: 'AGENT', subjectId: a.id,
      message: `Network Gateway Agent "${a.name}" has not checked in for >10 minutes — network changes are NOT being applied`,
    });
  }
  const fresh = await prisma.agentIdentity.findMany({ where: { lastSeenAt: { gte: staleCut } } });
  for (const a of fresh) await resolveForSubject('AGENT_MISSING', a.id);
  return { staleAgents: staleAgents.length, freshAgents: fresh.length };
}

export async function jobSessionCleanup(): Promise<JobResult> {
  const { sweepStaleSessions } = await import('@/modules/sessions/service');
  const { getNumber } = await import('@/modules/settings/service');
  const staleMinutes = await getNumber('jobs.sessionCleanup.staleMinutes', 60);
  return sweepStaleSessions(staleMinutes);
}

export async function jobAuditVerify(): Promise<JobResult> {
  const { verifyAuditChain } = await import('@/modules/audit/service');
  const { openAlert } = await import('@/modules/alerts/service');
  const r = await verifyAuditChain();
  if (!r.ok) {
    await openAlert({
      ruleKey: 'AUDIT_TAMPERING', severity: 'CRITICAL',
      message: `Audit hash chain broken at seq ${r.brokenAt} (${r.checked} verified)`,
    });
  }
  return r as unknown as JobResult;
}

export async function jobDbMaintenance(): Promise<JobResult> {
  const { retentionSweep } = await import('@/modules/usage/service');
  const { getNumber } = await import('@/modules/settings/service');
  const days = await getNumber('retention.usageRecordsDays', 180);
  return retentionSweep(days);
}

export async function listJobs(opts: { jobType?: string; status?: string; limit?: number } = {}) {
  const where: Record<string, unknown> = {};
  if (opts.jobType) where.jobType = opts.jobType;
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  const [rows, grouped] = await Promise.all([
    prisma.jobRecord.findMany({
      where, orderBy: { createdAt: 'desc' }, take: Math.min(opts.limit ?? 50, 200),
    }),
    prisma.jobRecord.groupBy({ by: ['jobType', 'status'], _count: true }),
  ]);
  return { rows, grouped };
}
