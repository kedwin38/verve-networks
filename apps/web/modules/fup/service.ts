/**
 * FUP engine service (spec §2.5, §22–24, §52, §103): evaluation sweep driven
 * by cron; transitions emit events; throttling goes through desired-state
 * convergence (CHANGE_SPEED) — the customer is NEVER terminated (§2.5).
 */
import { EVENT_TYPES, NotFoundError, assertTransition, FUP_TRANSITIONS } from '@isp-os/contracts';
import type { FupStatus } from '@isp-os/contracts';
import { evaluateFup, shouldResetFup } from '@isp-os/domain';
import { prisma } from '@/infrastructure/db';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';
import { ensureDesiredState } from '@/modules/network/service';

/** Evaluate a single subscription's FUP state. */
export async function evaluateSubscriptionFup(subscriptionId: string) {
  const sub = await prisma.subscription.findUnique({
    where: { id: subscriptionId },
    include: { fupState: true, policy: true, package: { include: { policy: true } }, customer: true },
  });
  if (!sub) throw new NotFoundError('Subscription', subscriptionId);
  const fup = sub.fupState;
  const policy = sub.policy ?? sub.package.policy;
  if (!fup || !policy) return { skipped: true as const };

  const warnPcts = (policy.fupWarnPcts as unknown as number[]) ?? [80, 90];
  const evaluation = evaluateFup(fup.usedBytes, fup.status, {
    dataAllowanceBytes: policy.dataAllowanceMB ? BigInt(policy.dataAllowanceMB) * 1_048_576n : null,
    warnPct: warnPcts,
    postFupDownstreamKbps: policy.postFupDownstreamKbps ?? undefined,
    postFupUpstreamKbps: policy.postFupUpstreamKbps ?? undefined,
    resetPolicy: (policy.fupResetPolicy as 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'SUBSCRIPTION_PERIOD') ?? 'SUBSCRIPTION_PERIOD',
  });

  const correlationId = newCorrelationId();
  const events: Array<{ eventType: keyof typeof EVENT_TYPES; payload: Record<string, unknown> }> = [];

  // Warning notifications (spec §103) — dedupe per threshold via Notification.type
  for (const pct of evaluation.warningsToFire) {
    const alreadyFired = await prisma.notification.findFirst({
      where: { type: `fup-warning:${pct}`, customerId: sub.customerId },
    });
    if (alreadyFired) continue;
    events.push({
      eventType: EVENT_TYPES.FUP_WARNING,
      payload: {
        subscriptionId, customerId: sub.customerId, phone: sub.customer.phone,
        usedPct: pct, packageName: sub.package.name,
        postFupDown: policy.postFupDownstreamKbps ?? Math.floor(policy.downstreamKbps / 10),
      },
    });
  }

  if (evaluation.status === 'FUP_REACHED' && fup.status !== 'FUP_REACHED' && fup.status !== 'THROTTLED') {
    events.push({
      eventType: EVENT_TYPES.FUP_REACHED,
      payload: {
        subscriptionId, customerId: sub.customerId, phone: sub.customer.phone,
        packageName: sub.package.name,
        postFupDown: policy.postFupDownstreamKbps ?? Math.floor(policy.downstreamKbps / 10),
      },
    });
    // FUP → subscription state mirrors FUP (spec §94: ACTIVE→FUP)
    if (sub.status === 'ACTIVE') {
      await prisma.subscription.update({ where: { id: subscriptionId }, data: { status: 'FUP' } });
    }
  }

  if (evaluation.changed || evaluation.warningsToFire.length > 0) {
    await prisma.fUPState.update({
      where: { subscriptionId },
      data: { status: evaluation.status, lastEvaluatedAt: new Date(), limitBytes: policy.dataAllowanceMB ? BigInt(policy.dataAllowanceMB) * 1_048_576n : null },
    });
    // Policy change → converge network (throttle or restore)
    if (evaluation.status === 'FUP_REACHED') {
      await prisma.fUPState.update({ where: { subscriptionId }, data: { status: 'THROTTLED', throttledAt: new Date() } });
      events.push({ eventType: EVENT_TYPES.FUP_THROTTLED, payload: { subscriptionId, customerId: sub.customerId } });
    }
    await ensureDesiredState(subscriptionId, correlationId);
    for (const e of events) {
      await enqueueEvent(prisma, {
        eventType: e.eventType, aggregateType: 'subscription', aggregateId: subscriptionId,
        correlationId, payload: e.payload, source: 'fup',
      });
    }
    drainOutboxAsync();
  }
  return { skipped: false as const, evaluation };
}

/** Cron sweep across all active subscriptions. */
export async function sweepFup(limit = 200) {
  const subs = await prisma.subscription.findMany({
    where: { status: { in: ['ACTIVE', 'FUP'] } },
    select: { id: true }, take: limit,
  });
  let throttled = 0, warned = 0, errors = 0;
  for (const s of subs) {
    try {
      const r = await evaluateSubscriptionFup(s.id);
      if (!r.skipped) {
        if (r.evaluation.status === 'THROTTLED' || r.evaluation.status === 'FUP_REACHED') throttled++;
        warned += r.evaluation.warningsToFire.length;
      }
    } catch (err) {
      errors++;
      void err;
    }
  }
  return { evaluated: subs.length, throttled, warned, errors };
}

/** Reset on renewal / manual admin reset (spec §24, §77). */
export async function resetFup(subscriptionId: string, actor: { type: 'ADMIN' | 'SYSTEM'; id?: string }) {
  const fup = await prisma.fUPState.findUnique({ where: { subscriptionId } });
  if (!fup) throw new NotFoundError('FUPState', subscriptionId);
  await prisma.$transaction([
    prisma.fUPState.update({
      where: { subscriptionId },
      data: { status: 'NORMAL', usedBytes: 0n, periodStart: new Date(), resetAt: new Date() },
    }),
    prisma.subscription.updateMany({
      where: { id: subscriptionId, status: 'FUP' },
      data: { status: 'ACTIVE' },
    }),
  ]);
  await enqueueEvent(prisma, {
    eventType: EVENT_TYPES.FUP_RESET, aggregateType: 'subscription', aggregateId: subscriptionId,
    correlationId: newCorrelationId(),
    payload: { subscriptionId, by: actor.type }, source: 'fup',
  });
  await ensureDesiredState(subscriptionId);   // restore full speed via convergence
  drainOutboxAsync();
  return { reset: true };
}

/** Customer-facing FUP view (spec §74–75). */
export async function fupStatusForCustomer(customerId: string) {
  const sub = await prisma.subscription.findFirst({
    where: { customerId, status: { in: ['ACTIVE', 'FUP'] } },
    include: { fupState: true, package: { include: { policy: true } } },
  });
  if (!sub?.fupState) return null;
  const policy = sub.package.policy;
  const used = Number(sub.fupState.usedBytes);
  const limit = sub.fupState.limitBytes ? Number(sub.fupState.limitBytes) : null;
  return {
    subscriptionId: sub.id,
    status: sub.fupState.status,
    usedBytes: sub.fupState.usedBytes.toString(),
    limitBytes: sub.fupState.limitBytes?.toString() ?? null,
    usedPct: limit ? Math.round((used / limit) * 1000) / 10 : null,
    postFupDownstreamKbps: policy?.postFupDownstreamKbps ?? null,
    packageDownstreamKbps: policy?.downstreamKbps ?? null,
    currentSpeedKbps: sub.fupState.status === 'THROTTLED'
      ? (policy?.postFupDownstreamKbps ?? Math.floor((policy?.downstreamKbps ?? 1024) / 10))
      : policy?.downstreamKbps ?? null,
  };
}
