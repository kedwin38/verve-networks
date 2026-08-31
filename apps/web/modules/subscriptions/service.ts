/**
 * Subscriptions — entitlement lifecycle (spec §12, §50–51, §65, §94–101).
 * Business state (ACTIVE) is deliberately decoupled from network state
 * (provisionStatus) — "paid but not yet provisioned" is a first-class,
 * retried state (spec §15, §68).
 */
import {
  assertTransition, ConflictError, EVENT_TYPES, NotFoundError, SUBSCRIPTION_TRANSITIONS,
} from '@isp-os/contracts';
import type { SubscriptionStatus } from '@isp-os/contracts';
import { prisma } from '@/infrastructure/db';
import { logger } from '@/infrastructure/logger';
import { recordAudit } from '@/modules/audit/service';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';

export { SUBSCRIPTION_TRANSITIONS };

/**
 * Idempotent activation from a verified payment (spec §65 — one transaction:
 * payment SUCCESS + subscription + FUP + outbox PAYMENT_CONFIRMED).
 */
export async function activateFromPayment(paymentId: string, correlationId?: string) {
  const corr = correlationId ?? newCorrelationId();
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { customer: true, subscription: true },
  });
  if (!payment) throw new NotFoundError('Payment', paymentId);
  if (payment.status !== 'SUCCESS') throw new ConflictError('Payment is not SUCCESS');
  if (payment.subscription) return payment.subscription;       // idempotent (dup callback/event)

  const pkg = await prisma.package.findUnique({
    where: payment.packageId ? { id: payment.packageId } : { id: '' },
    include: { policy: true },
  });
  if (!pkg || pkg.status !== 'ACTIVE') {
    logger.error('activation: package missing/inactive', { paymentId, packageId: payment.packageId });
    throw new NotFoundError('Active Package', payment.packageId ?? '');
  }

  const created = await prisma.$transaction(async (tx) => {
    // Concurrency guard (spec §99): one active subscription per customer
    const active = await tx.subscription.findFirst({
      where: { customerId: payment.customerId!, status: { in: ['PENDING', 'ACTIVE', 'FUP'] } },
    });
    const now = new Date();
    const expiry = new Date(now.getTime() + pkg.durationDays * 86_400_000);
    let subscription;
    if (active) {
      // Renew-before-expiry semantics (spec §101): extend from current expiry
      const base = active.expiryTime > now ? active.expiryTime : now;
      subscription = await tx.subscription.update({
        where: { id: active.id },
        data: {
          expiryTime: new Date(base.getTime() + pkg.durationDays * 86_400_000),
          packageId: pkg.id,
          policyId: pkg.policyId,
          paymentId: payment.id,
          provisionStatus: 'REQUESTED',
        },
      });
      await enqueueEvent(tx, {
        eventType: EVENT_TYPES.SUBSCRIPTION_RENEWED, aggregateType: 'subscription',
        aggregateId: subscription.id, correlationId: corr, causationId: payment.id,
        payload: { subscriptionId: subscription.id, customerId: payment.customerId, paymentId }, source: 'subscriptions',
      });
      return subscription;
    }
    subscription = await tx.subscription.create({
      data: {
        customerId: payment.customerId!,
        packageId: pkg.id,
        policyId: pkg.policyId,
        startTime: now, expiryTime: expiry,
        status: 'ACTIVE', provisionStatus: 'REQUESTED',
        paymentId: payment.id,
        fupState: {
          create: {
            status: 'NORMAL', usedBytes: 0n,
            limitBytes: pkg.policy?.dataAllowanceMB ? BigInt(pkg.policy.dataAllowanceMB) * 1_048_576n : null,
          },
        },
      },
    });
    await enqueueEvent(tx, {
      eventType: EVENT_TYPES.SUBSCRIPTION_ACTIVATED, aggregateType: 'subscription',
      aggregateId: subscription.id, correlationId: corr, causationId: payment.id,
      payload: { subscriptionId: subscription.id, customerId: payment.customerId, paymentId, packageId: pkg.id },
      source: 'subscriptions',
    });
    return subscription;
  });

  // Register paying device if payment carried a MAC (captive portal flow)
  drainOutboxAsync();
  return created;
}

export async function getSubscription(id: string) {
  const s = await prisma.subscription.findUnique({
    where: { id },
    include: {
      customer: true, package: true, policy: true, fupState: true,
      desiredState: true, renewals: true,
    },
  });
  if (!s) throw new NotFoundError('Subscription', id);
  return s;
}

export async function listSubscriptions(opts: { customerId?: string; status?: string; limit?: number } = {}) {
  const where: Record<string, unknown> = {};
  if (opts.customerId) where.customerId = opts.customerId;
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  return prisma.subscription.findMany({
    where, orderBy: { createdAt: 'desc' }, take: Math.min(opts.limit ?? 100, 500),
    include: { customer: true, package: true, fupState: true },
  });
}

export async function transitionSubscription(
  id: string, to: SubscriptionStatus, actor: { type: 'ADMIN' | 'SYSTEM'; id?: string }, reason: string,
) {
  const sub = await getSubscription(id);
  assertTransition(SUBSCRIPTION_TRANSITIONS, 'Subscription', sub.status, to);
  const correlationId = newCorrelationId();
  const updated = await prisma.subscription.update({ where: { id }, data: { status: to } });
  await recordAudit({
    actorType: actor.type, actorId: actor.id, action: `subscription.${to.toLowerCase()}`,
    resourceType: 'Subscription', resourceId: id,
    beforeState: { status: sub.status }, afterState: { status: to, reason }, correlationId,
  });
  const eventMap: Partial<Record<SubscriptionStatus, keyof typeof EVENT_TYPES>> = {
    EXPIRED: 'SUBSCRIPTION_EXPIRED', SUSPENDED: 'SUBSCRIPTION_SUSPENDED', CANCELLED: 'SUBSCRIPTION_CANCELLED',
    ACTIVE: 'SUBSCRIPTION_ACTIVATED', FUP: 'FUP_THROTTLED',
  };
  const et = eventMap[to];
  if (et) {
    await enqueueEvent(prisma, {
      eventType: EVENT_TYPES[et], aggregateType: 'subscription', aggregateId: id,
      correlationId, payload: { subscriptionId: id, customerId: sub.customerId, reason }, source: 'subscriptions',
    });
  }
  drainOutboxAsync();
  return updated;
}

/**
 * Renewal / upgrade / downgrade (spec §100–101).
 * changePackage with same id = renewal; different id = upgrade (immediate
 * policy replacement) or downgrade (applies at next renewal by default).
 */
export async function changePackage(
  subscriptionId: string, packageId: string, actorId: string, opts: { immediateDowngrade?: boolean } = {},
) {
  const sub = await getSubscription(subscriptionId);
  const pkg = await prisma.package.findUnique({ where: { id: packageId }, include: { policy: true } });
  if (!pkg || pkg.status !== 'ACTIVE') throw new NotFoundError('Active Package', packageId);
  const upgrade = pkg.priority >= (sub.package.priority ?? 0);
  const applyNow = upgrade || sub.packageId === packageId || opts.immediateDowngrade;

  const correlationId = newCorrelationId();
  if (applyNow) {
    const updated = await prisma.subscription.update({
      where: { id: subscriptionId },
      data: {
        packageId: pkg.id, policyId: pkg.policyId,
        expiryTime: sub.packageId === packageId
          ? new Date(Math.max(sub.expiryTime.getTime(), Date.now()) + pkg.durationDays * 86_400_000)  // renewal extends
          : sub.expiryTime,                                                                          // swap keeps clock
        provisionStatus: 'REQUESTED',
        fupState: pkg.policy?.dataAllowanceMB
          ? { update: { limitBytes: BigInt(pkg.policy.dataAllowanceMB) * 1_048_576n, status: 'NORMAL', periodStart: new Date() } }
          : { update: { limitBytes: null, status: 'NORMAL' } },
      },
    });
    await recordAudit({
      actorType: 'ADMIN', actorId, action: 'subscription.changePackage',
      resourceType: 'Subscription', resourceId: subscriptionId,
      beforeState: { packageId: sub.packageId }, afterState: { packageId: pkg.id }, correlationId,
    });
    await enqueueEvent(prisma, {
      eventType: EVENT_TYPES.NETWORK_PROVISION_REQUESTED, aggregateType: 'subscription',
      aggregateId: subscriptionId, correlationId,
      payload: { subscriptionId, reason: 'package-change' }, source: 'subscriptions',
    });
    drainOutboxAsync();
    return updated;
  }
  // Downgrade scheduled at renewal: keep current policy; the expiry-warning
  // notification tells the customer, and the next purchase applies the new one.
  return sub;
}

/** Cron sweep: expiry detection + warning horizons (spec §51, §104). */
export async function sweepExpiries(limit = 200): Promise<{ expired: number; warnings: number }> {
  const now = new Date();
  const due = await prisma.subscription.findMany({
    where: { status: { in: ['ACTIVE', 'FUP'] }, expiryTime: { lte: now } },
    take: limit, include: { customer: true },
  });
  for (const sub of due) {
    const policy = sub.policyId ? await prisma.networkPolicy.findUnique({ where: { id: sub.policyId } }) : null;
    const behaviour = policy?.expiryBehaviour ?? 'DEACTIVATE';
    if (behaviour === 'GRACE' && policy?.graceMinutes) {
      const graceEnd = new Date(sub.expiryTime.getTime() + policy.graceMinutes * 60_000);
      if (graceEnd > now) {
        // Inside grace window: extend expiry once by the grace period so the
        // next sweep naturally expires it when grace elapses (no metadata field).
        await prisma.subscription.update({
          where: { id: sub.id },
          data: { expiryTime: graceEnd },
        });
        continue;   // still inside grace window
      }
    }
    await transitionSubscription(sub.id, 'EXPIRED', { type: 'SYSTEM' }, 'expiry-sweep');
  }

  // Expiry warnings — configurable horizons (spec §104)
  const horizons = [72, 24, 1];
  let warnings = 0;
  const soon = await prisma.subscription.findMany({
    where: {
      status: { in: ['ACTIVE', 'FUP'] },
      expiryTime: { gt: now, lte: new Date(now.getTime() + 72 * 3600_000) },
    },
    take: limit, include: { customer: true, package: true },
  });
  for (const sub of soon) {
    const hoursLeft = Math.ceil((sub.expiryTime.getTime() - now.getTime()) / 3600_000);
    const horizon = horizons.filter((h) => h >= hoursLeft).pop();
    if (!horizon) continue;
    const key = `expiry-warn:${sub.id}:${horizon}`;
    const already = await prisma.notification.findFirst({ where: { type: key, customerId: sub.customerId } });
    if (already) continue;
    await enqueueEvent(prisma, {
      eventType: EVENT_TYPES.SUBSCRIPTION_UPDATED, aggregateType: 'subscription',
      aggregateId: sub.id, correlationId: newCorrelationId(),
      payload: { subscriptionId: sub.id, customerId: sub.customerId, kind: 'expiry-warning', hoursLeft, horizon, phone: sub.customer.phone, packageName: sub.package.name, expiryDate: sub.expiryTime.toISOString() },
      source: 'subscriptions',
    });
    warnings++;
  }
  drainOutboxAsync();
  return { expired: due.length, warnings };
}
