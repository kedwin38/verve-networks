/**
 * Usage accounting (spec §20–21, §96): ingest agent-reported cumulative
 * counters → deltas → session totals + subscription aggregates + FUP usage.
 */
import { counterDelta, reconcileUsage } from '@isp-os/domain';
import type { RemoteSession } from '@isp-os/router-adapters';
import { prisma } from '@/infrastructure/db';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';
import { logger } from '@/infrastructure/logger';

/** Track last-seen cumulative counters per vendor session for delta math. */
export async function ingestRouterSessions(routerId: string, sessions: RemoteSession[]) {
  const results: { updated: number; created: number; usage: number } = { updated: 0, created: 0, usage: 0 };
  for (const rs of sessions) {
    // Only sessions that map to one of our subscriptions
    if (!rs.identity.subscriptionId || rs.identity.subscriptionId.startsWith('hs:')) continue;
    const sub = await prisma.subscription.findUnique({
      where: { id: rs.identity.subscriptionId },
      include: { fupState: true },
    });
    if (!sub) continue;

    const session = await prisma.session.findFirst({
      where: {
        subscriptionId: sub.id, routerId,
        status: { in: ['CREATED', 'AUTHENTICATING', 'AUTHENTICATED', 'AUTHORIZED', 'ONLINE', 'THROTTLED'] },
      },
      orderBy: { startTime: 'desc' },
    });

    const prevDownload = session?.downloadBytes ?? 0n;
    const prevUpload = session?.uploadBytes ?? 0n;
    const currDownload = rs.downloadBytes ?? 0n;
    const currUpload = rs.uploadBytes ?? 0n;
    const dDown = counterDelta(prevDownload, currDownload);
    const dUp = counterDelta(prevUpload, currUpload);

    if (session) {
      if (dDown > 0n || dUp > 0n) {
        await prisma.session.update({
          where: { id: session.id },
          data: { downloadBytes: currDownload, uploadBytes: currUpload, lastSeenAt: new Date(), ipAddress: rs.ipAddress ?? session.ipAddress },
        });
        results.usage++;
      } else {
        await prisma.session.update({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
      }
      results.updated++;
    } else {
      await prisma.session.create({
        data: {
          customerId: sub.customerId, subscriptionId: sub.id, routerId,
          macAddress: rs.identity.macAddress, ipAddress: rs.ipAddress,
          status: 'ONLINE', startTime: new Date(), lastSeenAt: new Date(),
          downloadBytes: currDownload, uploadBytes: currUpload,
        },
      });
      results.created++;
    }

    if (dDown > 0n || dUp > 0n) {
      await prisma.usageRecord.create({
        data: {
          sessionId: session?.id ?? 'orphan', subscriptionId: sub.id, source: 'ROUTER',
          downloadBytes: dDown, uploadBytes: dUp,
        },
      });
      await prisma.subscription.update({
        where: { id: sub.id },
        data: { usageBytes: { increment: dDown + dUp } },
      });
      if (sub.fupState) {
        await prisma.fUPState.update({
          where: { id: sub.fupState.id },
          data: { usedBytes: { increment: dDown + dUp } },
        });
      }
      await enqueueEvent(prisma, {
        eventType: 'USAGE_UPDATED' as never, aggregateType: 'subscription', aggregateId: sub.id,
        correlationId: newCorrelationId(),
        payload: { subscriptionId: sub.id, deltaBytes: (dDown + dUp).toString() }, source: 'usage',
      });
      results.usage++;
    }
  }
  if (results.usage > 0) drainOutboxAsync();
  return results;
}

/** Cross-source usage reconciliation check (spec §21). */
export async function checkUsageReconciliation(subscriptionId: string) {
  const sub = await prisma.subscription.findUnique({
    where: { id: subscriptionId }, include: { fupState: true, sessions: true },
  });
  if (!sub) return null;
  const sessionSum = sub.sessions.reduce((acc, s) => acc + s.downloadBytes + s.uploadBytes, 0n);
  const fup = sub.fupState?.usedBytes ?? 0n;
  const r = reconcileUsage({ sessionSum, fup, subscriptionField: sub.usageBytes });
  if (!r.consistent) {
    await prisma.usageRecord.updateMany({
      where: { subscriptionId },
      data: { reconciliationFlag: (r.flag ?? null) as never },
    });
    await enqueueEvent(prisma, {
      eventType: 'USAGE_RECONCILIATION_REQUIRED' as never, aggregateType: 'subscription',
      aggregateId: subscriptionId, correlationId: newCorrelationId(),
      payload: { subscriptionId, ...r.flag }, source: 'usage',
    });
    drainOutboxAsync();
  }
  return { consistent: r.consistent, ...r.flag };
}

/** Aggregation pipeline (spec §96): raw → session → subscription → customer. */
export async function customerUsageSummary(customerId: string) {
  const subs = await prisma.subscription.findMany({
    where: { customerId },
    include: { sessions: { orderBy: { startTime: 'desc' }, take: 20 }, fupState: true, package: true },
  });
  const todayStart = new Date(); todayStart.setUTCHours(0, 0, 0, 0);
  const todayRecords = await prisma.usageRecord.findMany({
    where: { subscription: { customerId }, recordedAt: { gte: todayStart } },
    select: { downloadBytes: true, uploadBytes: true },
  });
  const today = todayRecords.reduce((a, r) => a + r.downloadBytes + r.uploadBytes, 0n);
  const lifetime = subs.reduce((a, s) => a + s.usageBytes, 0n);
  return {
    todayBytes: today.toString(),
    lifetimeBytes: lifetime.toString(),
    subscriptions: subs.map((s) => ({
      id: s.id, status: s.status, package: s.package.name,
      usageBytes: s.usageBytes.toString(),
      limitBytes: s.fupState?.limitBytes?.toString() ?? null,
      fupStatus: s.fupState?.status ?? 'NORMAL',
      periodStart: s.fupState?.periodStart, periodEnd: s.fupState?.periodEnd,
      expiryTime: s.expiryTime,
    })),
  };
}

/** Retention sweep (spec §97). Raw records expire; aggregates/flags persist in aggregates + audit. */
export async function retentionSweep(days: number) {
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const usage = await prisma.usageRecord.deleteMany({ where: { recordedAt: { lt: cutoff } } });
  const health = await prisma.routerHealth.deleteMany({ where: { sampledAt: { lt: cutoff } } });
  const metrics = await prisma.apiRouteMetric.deleteMany({ where: { createdAt: { lt: cutoff } } });
  logger.info('retention sweep complete', { days, usage: usage.count, health: health.count, metrics: metrics.count });
  return { usage: usage.count, health: health.count, metrics: metrics.count };
}
