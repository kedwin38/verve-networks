/**
 * Consolidated Vercel cron entrypoint: /api/cron/{job}
 * CRON_SECRET-verified, Redis-locked, JobRecord-tracked, idempotent sweeps.
 * Schedules live in vercel.json; x-vercel-cron-schedule header is available
 * when multiple schedules share a path.
 */
import { NextResponse } from 'next/server';
import { assertCronAuthorized } from '@/infrastructure/guards';
import { handler } from '@/infrastructure/http';
import {
  runJob, jobOutboxRelay, jobExpiry, jobFup, jobProvisionRetry, jobPaymentReconcile,
  jobNetworkReconcile, jobUsageAggregate, jobRouterHealth, jobAgentWatchdog,
  jobSessionCleanup, jobAuditVerify, jobDbMaintenance,
} from '@/modules/jobs/scheduler';
import type { JobType } from '@/modules/jobs/scheduler';

const JOBS: Record<string, () => Promise<Record<string, unknown>>> = {
  'outbox-relay': jobOutboxRelay,
  'expiry': jobExpiry,
  'fup': jobFup,
  'provision-retry': jobProvisionRetry,
  'payment-reconcile': jobPaymentReconcile,
  'network-reconcile': jobNetworkReconcile,
  'usage-aggregate': jobUsageAggregate,
  'router-health': jobRouterHealth,
  'agent-watchdog': jobAgentWatchdog,
  'session-cleanup': jobSessionCleanup,
  'audit-verify': jobAuditVerify,
  'db-maintenance': jobDbMaintenance,
};

export const maxDuration = 120;
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ job: string }> };

export const GET = handler('cron', async (req, { params }: Params) => {
  assertCronAuthorized(req);
  const { job } = await params;
  const fn = JOBS[job];
  if (!fn) return NextResponse.json({ error: `Unknown cron job "${job}"` }, { status: 404 });
  const result = await runJob(job as JobType, fn);
  return NextResponse.json({ success: true, job, ...result, schedule: req.headers.get('x-vercel-cron-schedule') });
});
