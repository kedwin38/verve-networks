/**
 * Session engine (spec §18–19): full state machine, driven by agent telemetry
 * (router events) and admin commands. Sessions are per device+router.
 */
import { assertTransition, EVENT_TYPES, NotFoundError, SESSION_TRANSITIONS } from '@isp-os/contracts';
import type { SessionStatus } from '@isp-os/contracts';
import { prisma } from '@/infrastructure/db';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';
import { enqueueCommand } from '@/modules/network/service';
import { commandIdempotencyKey } from '@isp-os/contracts';

/** Called when telemetry sees a device for an active subscription. */
export async function ensureSession(input: {
  subscriptionId: string; routerId: string; macAddress?: string; ipAddress?: string; username?: string;
}) {
  const existing = await prisma.session.findFirst({
    where: {
      subscriptionId: input.subscriptionId, routerId: input.routerId,
      status: { in: ['CREATED', 'AUTHENTICATING', 'AUTHENTICATED', 'AUTHORIZED', 'ONLINE', 'THROTTLED'] },
      ...(input.macAddress ? { macAddress: input.macAddress } : {}),
    },
    orderBy: { startTime: 'desc' },
  });
  if (existing) {
    return prisma.session.update({
      where: { id: existing.id },
      data: { lastSeenAt: new Date(), ipAddress: input.ipAddress ?? existing.ipAddress },
    });
  }
  const sub = await prisma.subscription.findUnique({
    where: { id: input.subscriptionId }, include: { customer: true },
  });
  if (!sub) throw new NotFoundError('Subscription', input.subscriptionId);
  let device;
  if (input.macAddress) {
    device = await prisma.device.findFirst({
      where: { customerId: sub.customerId, mac: input.macAddress },
    });
  }
  const session = await prisma.session.create({
    data: {
      customerId: sub.customerId, subscriptionId: sub.id,
      deviceId: device?.id, routerId: input.routerId,
      macAddress: input.macAddress, ipAddress: input.ipAddress, username: input.username,
      status: 'ONLINE',
      startTime: new Date(), lastSeenAt: new Date(),
      currentPolicySnapshot: (await prisma.desiredNetworkState.findUnique({ where: { subscriptionId: sub.id } }))?.policySnapshot as never,
    },
  });
  await enqueueEvent(prisma, {
    eventType: EVENT_TYPES.SESSION_STARTED, aggregateType: 'session', aggregateId: session.id,
    correlationId: newCorrelationId(),
    payload: { sessionId: session.id, subscriptionId: sub.id, routerId: input.routerId, macAddress: input.macAddress },
    source: 'sessions',
  });
  drainOutboxAsync();
  return session;
}

export async function transitionSession(id: string, to: SessionStatus, reason?: string) {
  const s = await prisma.session.findUnique({ where: { id } });
  if (!s) throw new NotFoundError('Session', id);
  assertTransition(SESSION_TRANSITIONS, 'Session', s.status, to);
  const updated = await prisma.session.update({
    where: { id },
    data: {
      status: to,
      endTime: to === 'ENDED' ? new Date() : undefined,
      terminationReason: to === 'ENDED' ? (reason ?? 'unknown') : undefined,
    },
  });
  if (to === 'ENDED') {
    await enqueueEvent(prisma, {
      eventType: EVENT_TYPES.SESSION_ENDED, aggregateType: 'session', aggregateId: id,
      correlationId: newCorrelationId(),
      payload: { sessionId: id, subscriptionId: s.subscriptionId, reason: reason ?? 'unknown' },
      source: 'sessions',
    });
    drainOutboxAsync();
  }
  return updated;
}

/** Admin command → DISCONNECT_REQUESTED workflow (spec §45, §77). */
export async function disconnectSession(id: string, actorId: string, reason = 'admin-disconnect') {
  const s = await prisma.session.findUnique({
    where: { id }, include: { subscription: true, router: true },
  });
  if (!s) throw new NotFoundError('Session', id);
  await transitionSession(id, 'DISCONNECTING', reason);
  if (s.routerId && s.subscription) {
    await enqueueCommand({
      routerId: s.routerId, kind: 'DISCONNECT_SESSION',
      identity: {
        subscriptionId: s.subscription.id, customerId: s.customerId,
        macAddress: s.macAddress ?? undefined, username: s.username ?? undefined, ipAddress: s.ipAddress ?? undefined,
      },
      idempotencyKey: commandIdempotencyKey.disconnect(id),
      correlationId: newCorrelationId(), causationId: actorId,
    });
  }
  drainOutboxAsync();
  return { requested: true };
}

/** Cron: sessions with no traffic/telemetry for N minutes → ENDED (spec §58). */
export async function sweepStaleSessions(staleMinutes = 60, limit = 200) {
  const cutoff = new Date(Date.now() - staleMinutes * 60_000);
  const stale = await prisma.session.findMany({
    where: { status: { in: ['ONLINE', 'THROTTLED', 'DISCONNECTING'] }, OR: [{ lastSeenAt: { lt: cutoff } }, { lastSeenAt: null, startTime: { lt: cutoff } }] },
    take: limit,
  });
  for (const s of stale) {
    await transitionSession(s.id, 'ENDED', 'stale-cleanup');
  }
  return { ended: stale.length };
}

export async function listSessions(opts: {
  status?: string; routerId?: string; customerId?: string; limit?: number;
} = {}) {
  const where: Record<string, unknown> = {};
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  if (opts.routerId) where.routerId = opts.routerId;
  if (opts.customerId) where.customerId = opts.customerId;
  return prisma.session.findMany({
    where, orderBy: { lastSeenAt: 'desc' }, take: Math.min(opts.limit ?? 100, 500),
    include: {
      customer: { select: { customerNumber: true, phone: true } },
      router: { select: { key: true, name: true } },
      subscription: { select: { id: true, status: true, package: { select: { name: true } } } },
    },
  });
}
