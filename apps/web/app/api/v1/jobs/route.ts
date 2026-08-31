import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listJobs, runJob, jobOutboxRelay, jobExpiry, jobFup, jobProvisionRetry, jobPaymentReconcile, jobNetworkReconcile, jobRouterHealth, jobAgentWatchdog, jobSessionCleanup, jobAuditVerify, jobDbMaintenance, jobUsageAggregate } from '@/modules/jobs/scheduler';
import type { JobType } from '@/modules/jobs/scheduler';
import { recordAudit } from '@/modules/audit/service';

export const dynamic = 'force-dynamic';

const RUNNABLE: Record<string, () => Promise<Record<string, unknown>>> = {
  'outbox-relay': jobOutboxRelay, 'expiry': jobExpiry, 'fup': jobFup,
  'provision-retry': jobProvisionRetry, 'payment-reconcile': jobPaymentReconcile,
  'network-reconcile': jobNetworkReconcile, 'usage-aggregate': jobUsageAggregate,
  'router-health': jobRouterHealth, 'agent-watchdog': jobAgentWatchdog,
  'session-cleanup': jobSessionCleanup, 'audit-verify': jobAuditVerify,
  'db-maintenance': jobDbMaintenance,
};

export const GET = handler('jobs.list', async () => {
  await requirePermissionOrThrow('jobs.read');
  return ok(await listJobs());
});

export const POST = handler('jobs.run', async (req) => {
  const admin = await requirePermissionOrThrow('jobs.run');
  const body = await parseBody(req, z.object({ jobType: z.string().min(2) }));
  const fn = RUNNABLE[body.jobType];
  if (!fn) return ok({ error: `Unknown jobType ${body.jobType}` }, { status: 404 });
  await recordAudit({
    actorType: 'ADMIN', actorId: admin.sub, action: 'jobs.manualRun',
    resourceType: 'JobRecord', resourceId: body.jobType,
  });
  return ok(await runJob(body.jobType as JobType, fn, 'MANUAL'));
});
