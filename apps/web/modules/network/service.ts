/**
 * Network automation (spec §32–33, §68–70, §95):
 * desired state computation → NetworkCommand queue → agent claim/execute/
 * verify → result processing with retry ladder → drift reconciliation.
 * Vendor-agnostic: commands carry PolicySnapshots, never vendor syntax.
 */
import { randomUUID } from 'node:crypto';
import {
  CapabilityError, EVENT_TYPES, NotFoundError, commandIdempotencyKey, supportsCommand,
} from '@isp-os/contracts';
import type { CommandKind, CommandResult, NetworkCommandPayload, PolicySnapshot } from '@isp-os/contracts';
import type { RouterActualState } from '@isp-os/router-adapters';
import { resolveEffectivePolicy, throttleSnapshot } from '@isp-os/domain';
import { nextAttemptAt, DEFAULT_RETRY_POLICY } from '@isp-os/domain';
import { Prisma } from '@prisma/client';
import { prisma } from '@/infrastructure/db';
import { logger } from '@/infrastructure/logger';
import { openJson } from '@isp-os/crypto';
import { keyring } from '@/infrastructure/keyring';
import { getNumber } from '@/modules/settings/service';
import { recordAudit } from '@/modules/audit/service';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';

// ── desired state ─────────────────────────────────────────────────────────────
/**
 * Compute + persist the desired network state for a subscription and enqueue
 * the corresponding command (spec §70). Called on activation, FUP throttle/
 * restore, suspension, expiry — the single convergence entry point.
 */
export async function ensureDesiredState(subscriptionId: string, correlationIdIn?: string, causationId?: string) {
  const correlationId = correlationIdIn ?? newCorrelationId();
  const sub = await prisma.subscription.findUnique({
    where: { id: subscriptionId },
    include: {
      customer: { include: { devices: { where: { status: 'ACTIVE' }, take: 5 } } },
      package: { include: { policy: true } },
      policy: true, fupState: true, desiredState: true,
    },
  });
  if (!sub) throw new NotFoundError('Subscription', subscriptionId);

  const router = await prisma.router.findFirst({
    where: { status: { not: 'OFFLINE' } },
    orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
  });
  const routerPolicyLayer = (router?.configuration as Record<string, unknown> | null)?.routerPolicy as
    | Parameters<typeof resolveEffectivePolicy>[0]['routerPolicy']
    | undefined;

  const fupStatus = sub.fupState?.status ?? 'NORMAL';
  const overrideRow = await prisma.policyOverride.findFirst({
    where: {
      customerId: sub.customerId, revokedAt: null, expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
    include: { policy: true },
  });

  const resolved = resolveEffectivePolicy({
    globalDefaults: { downstreamKbps: 1024, upstreamKbps: 1024, qosPriority: 5 },
    routerPolicy: routerPolicyLayer ?? null,
    packagePolicy: {
      downstreamKbps: (sub.policy ?? sub.package.policy)?.downstreamKbps ?? 1024,
      upstreamKbps: (sub.policy ?? sub.package.policy)?.upstreamKbps ?? 1024,
      burstDownstreamKbps: (sub.policy ?? sub.package.policy)?.burstDownstreamKbps ?? undefined,
      burstUpstreamKbps: (sub.policy ?? sub.package.policy)?.burstUpstreamKbps ?? undefined,
      burstSeconds: (sub.policy ?? sub.package.policy)?.burstSeconds ?? undefined,
      qosPriority: (sub.policy ?? sub.package.policy)?.qosPriority ?? 5,
      vlanId: (sub.policy ?? sub.package.policy)?.vlanId ?? undefined,
    },
    fup: {
      status: fupStatus,
      postFupDownstreamKbps: (sub.policy ?? sub.package.policy)?.postFupDownstreamKbps ?? undefined,
      postFupUpstreamKbps: (sub.policy ?? sub.package.policy)?.postFupUpstreamKbps ?? undefined,
    },
    customerStatus: sub.customer.status,
    subscriptionStatus: sub.status,
    activeOverride: overrideRow
      ? {
        downstreamKbps: overrideRow.policy.downstreamKbps,
        upstreamKbps: overrideRow.policy.upstreamKbps,
        expiresAt: overrideRow.expiresAt.toISOString(),
        revokedAt: overrideRow.revokedAt?.toISOString() ?? null,
      }
      : null,
  });

  const device = sub.customer.devices[0];
  const identity = {
    subscriptionId: sub.id, customerId: sub.customerId,
    macAddress: device?.mac, username: device ? `ispos-${sub.id.slice(0, 12)}` : undefined,
  };

  await prisma.desiredNetworkState.upsert({
    where: { subscriptionId: sub.id },
    update: {
      policySnapshot: resolved.snapshot as never, authorized: !resolved.quarantined,
      version: { increment: 1 }, computedAt: new Date(), routerId: router?.id,
    },
    create: {
      subscriptionId: sub.id, routerId: router?.id,
      policySnapshot: resolved.snapshot as never, authorized: !resolved.quarantined,
    },
  });

  if (!router) {
    logger.warn('no router registered — desired state stored, command deferred', { subscriptionId });
    return { deferred: true as const, reasons: resolved.reasons };
  }

  const kind: CommandKind = resolved.quarantined
    ? 'DEAUTHORIZE'
    : fupStatus === 'THROTTLED'
      ? 'CHANGE_SPEED'
      : 'APPLY_POLICY';
  const policy = kind === 'DEAUTHORIZE' ? undefined : resolved.snapshot;

  await enqueueCommand({
    routerId: router.id, kind, identity, policy,
    idempotencyKey: kind === 'DEAUTHORIZE'
      ? commandIdempotencyKey.deauthorize(sub.id)
      : commandIdempotencyKey.applyPolicy(sub.id, resolved.snapshot.version),
    correlationId, causationId,
  });
  return { deferred: false as const, reasons: resolved.reasons, quarantined: resolved.quarantined };
}

// ── command queue ─────────────────────────────────────────────────────────────
export async function enqueueCommand(input: {
  routerId: string; kind: CommandKind;
  identity?: { subscriptionId: string; customerId: string; macAddress?: string; username?: string; ipAddress?: string };
  policy?: PolicySnapshot;
  idempotencyKey: string; correlationId: string; causationId?: string;
}) {
  const router = await prisma.router.findUnique({ where: { id: input.routerId } });
  if (!router) throw new NotFoundError('Router', input.routerId);
  const caps = (router.capabilities as string[]) ?? [];
  if (!supportsCommand(caps, input.kind)) {
    throw new CapabilityError(router.adapterType, input.kind);
  }
  const payload: NetworkCommandPayload = {
    kind: input.kind, routerId: router.id, routerKey: router.key, adapterType: router.adapterType,
    identity: input.identity, policy: input.policy,
    comment: `corr=${input.correlationId}`,
  };
  // Idempotent: an already-successful command with this key is never re-queued (spec §5.4)
  const existing = await prisma.networkCommand.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (existing && existing.status === 'SUCCESS') return existing;
  const command = existing
    ? await prisma.networkCommand.update({
      where: { id: existing.id },
      data: { payload: payload as never, status: 'QUEUED', nextAttemptAt: new Date(), lastError: null },
    })
    : await prisma.networkCommand.create({
      data: {
        routerId: router.id, kind: input.kind, payload: payload as never,
        idempotencyKey: input.idempotencyKey, correlationId: input.correlationId,
        causationId: input.causationId, maxAttempts: await getNumber('provision.maxAttempts', 5),
      },
    });
  if (input.identity) {
    await prisma.subscription.updateMany({
      where: { id: input.identity.subscriptionId },
      data: { provisionStatus: 'QUEUED' },
    });
  }
  return command;
}

// ── agent claim / report (called from /api/v1/agent/*) ───────────────────────
/** Claim due commands for an agent's routers — row-level SKIP LOCKED. */
export async function claimCommands(agentName: string, routerKeys: string[], limit = 10) {
  const routers = routerKeys.length
    ? await prisma.router.findMany({ where: { key: { in: routerKeys } } })
    : await prisma.router.findMany();
  const ids = routers.map((r) => r.id);
  if (ids.length === 0) return [];
  const leaseSec = 120;
  const claimed = await prisma.$queryRaw<Array<{ id: string }>>`
    UPDATE "NetworkCommand" SET status='LEASED', "leaseExpiresAt" = now() + (${leaseSec} * interval '1 second'),
      "leasedBy" = ${agentName}, attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM "NetworkCommand"
      WHERE "routerId" IN (${Prisma.join(ids)})
        AND status IN ('QUEUED','RETRY_PENDING')
        AND "nextAttemptAt" <= now()
      ORDER BY "createdAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id`;
  if (claimed.length === 0) return [];
  const rows = await prisma.networkCommand.findMany({
    where: { id: { in: claimed.map((c) => c.id) } },
    include: { router: { include: { credential: true } } },
  });
  // Resolve credentials → AdapterConfig for the agent (secrets never stored in the queue row)
  return rows.map((row) => {
    const router = row.router;
    const creds = router.credential
      ? openJson<{ password: string; extras?: Record<string, unknown> }>(keyring(), router.credential.secretBundle)
      : { password: '' };
    const payload = row.payload as unknown as NetworkCommandPayload;
    return {
      commandId: row.id,
      idempotencyKey: row.idempotencyKey,
      correlationId: row.correlationId,
      payload,
      config: {
        routerId: router.id, routerKey: router.key, address: router.address,
        apiPort: router.apiPort, username: router.credential?.username ?? 'admin',
        password: creds.password,
        timeoutMs: 10_000,
        extras: { ...(router.configuration as Record<string, unknown>), ...creds.extras },
      },
    };
  });
}

/** Process a result posted by the NGA (spec §32 ladder). */
export async function reportCommandResult(result: CommandResult, agentName: string) {
  const command = await prisma.networkCommand.findUnique({ where: { id: result.commandId } });
  if (!command) throw new NotFoundError('NetworkCommand', result.commandId);
  if (command.status === 'SUCCESS') return command;                       // idempotent duplicate report

  const payload = command.payload as unknown as NetworkCommandPayload;
  const maxAttempts = await getNumber('provision.maxAttempts', 5);
  const backoffBase = await getNumber('provision.backoffBaseMs', 2000);

  if (result.status === 'SUCCESS') {
    const updated = await prisma.networkCommand.update({
      where: { id: command.id },
      data: {
        status: 'SUCCESS', result: { ...result.evidence, executedAt: result.executedAt, durationMs: result.durationMs } as never,
        completedAt: new Date(), lastError: null,
      },
    });
    if (payload.identity?.subscriptionId) {
      await prisma.subscription.updateMany({
        where: { id: payload.identity.subscriptionId },
        data: {
          provisionStatus: command.kind === 'DEAUTHORIZE' ? 'NOT_REQUIRED' : 'APPLIED',
          lastProvisionError: null,
        },
      });
    }
    await enqueueEvent(prisma, {
      eventType: command.kind === 'DEAUTHORIZE' ? EVENT_TYPES.SESSION_ENDED : EVENT_TYPES.NETWORK_PROVISIONED,
      aggregateType: 'networkCommand', aggregateId: command.id,
      correlationId: command.correlationId,
      payload: {
        commandId: command.id, kind: command.kind, routerKey: payload.routerKey,
        subscriptionId: payload.identity?.subscriptionId,
      },
      source: 'network',
    });
    drainOutboxAsync();
    return updated;
  }

  // Failure ladder (spec §33)
  const attempts = command.attempts;             // already incremented at claim
  const terminal = attempts >= maxAttempts;
  const updated = await prisma.networkCommand.update({
    where: { id: command.id },
    data: {
      status: terminal ? 'PERMANENT_FAILURE' : 'RETRY_PENDING',
      attempts,
      nextAttemptAt: nextAttemptAt(attempts, { ...DEFAULT_RETRY_POLICY, initialDelayMs: backoffBase }),
      lastError: result.error ?? 'unknown',
      result: result.evidence as never,
    },
  });
  if (payload.identity?.subscriptionId) {
    await prisma.subscription.updateMany({
      where: { id: payload.identity.subscriptionId },
      data: { provisionStatus: terminal ? 'PERMANENT_FAILURE' : 'RETRYING', lastProvisionError: result.error ?? 'unknown' },
    });
  }
  await enqueueEvent(prisma, {
    eventType: EVENT_TYPES.NETWORK_PROVISION_FAILED, aggregateType: 'networkCommand',
    aggregateId: command.id, correlationId: command.correlationId,
    payload: {
      commandId: command.id, kind: command.kind, attempts, terminal,
      subscriptionId: payload.identity?.subscriptionId, error: result.error,
    },
    source: 'network',
  });
  drainOutboxAsync();
  return updated;
}

/** Cron: requeue RETRY_PENDING whose backoff elapsed + expire dead leases. */
export async function sweepCommandRetries(limit = 50): Promise<{ requeued: number; expiredLeases: number }> {
  const requeued = await prisma.networkCommand.updateMany({
    where: { status: 'RETRY_PENDING', nextAttemptAt: { lte: new Date() } },
    data: { status: 'QUEUED' },
  });
  const expiredLeases = await prisma.networkCommand.updateMany({
    where: { status: 'LEASED', leaseExpiresAt: { lt: new Date() } },
    data: { status: 'QUEUED' },
  });
  void limit;
  return { requeued: requeued.count, expiredLeases: expiredLeases.count };
}

// ── reconciliation (spec §21, §69, §70, §128) ────────────────────────────────
/** Ingest a full actual-state dump from the agent; repair drift. */
export async function ingestSync(routerId: string, actual: RouterActualState) {
  const desired = await prisma.desiredNetworkState.findMany({
    where: { routerId }, include: { subscription: { include: { customer: true } } },
  });
  const desiredBySub = new Map(desired.map((d) => [d.subscriptionId, d]));
  const actualBySub = new Map(actual.authorized.map((a) => [a.identity.subscriptionId, a]));

  let repairs = 0, flagged = 0;
  for (const [subId, d] of desiredBySub) {
    const snap = d.policySnapshot as unknown as PolicySnapshot;
    const act = actualBySub.get(subId);
    const drift =
      d.authorized && !act ? 'MISSING_AUTH'
      : !d.authorized && act ? 'STALE_AUTH'
      : act && (act.downstreamKbps !== undefined && act.downstreamKbps !== snap.downstreamKbps) ? 'SPEED_MISMATCH'
      : null;
    if (!drift) continue;
    await prisma.reconciliationReport.create({
      data: {
        routerId, subjectKind: 'SUBSCRIPTION', subjectId: subId,
        drift: { desired: { authorized: d.authorized, downstreamKbps: snap.downstreamKbps }, actual: act ?? null, kind: drift } as never,
        action: 'REPAIR_QUEUED',
      },
    });
    const router = await prisma.router.findUnique({ where: { id: routerId } });
    if (router) {
      await enqueueCommand({
        routerId, kind: d.authorized ? 'APPLY_POLICY' : 'DEAUTHORIZE',
        identity: { subscriptionId: subId, customerId: d.subscription.customerId },
        policy: snap,
        idempotencyKey: `repair:${subId}:${d.version}:${drift}`,
        correlationId: newCorrelationId(),
      });
      repairs++;
    }
  }
  // Authorized on router but not desired → stale entries to remove
  for (const [subId] of actualBySub) {
    if (!desiredBySub.has(subId)) {
      await prisma.reconciliationReport.create({
        data: { routerId, subjectKind: 'SUBSCRIPTION', subjectId: subId, drift: { kind: 'ORPHAN_AUTH' } as never, action: 'FLAGGED' },
      });
      flagged++;
    }
  }
  await prisma.router.update({
    where: { id: routerId },
    data: { lastSyncAt: new Date(), status: actual.health.online ? 'ONLINE' : 'OFFLINE' },
  });
  if (repairs + flagged > 0) {
    await enqueueEvent(prisma, {
      eventType: EVENT_TYPES.NETWORK_DRIFT, aggregateType: 'router', aggregateId: routerId,
      correlationId: newCorrelationId(),
      payload: { routerId, repairs, flagged }, source: 'network',
    });
    drainOutboxAsync();
  }
  return { repairs, flagged, desired: desired.length, actual: actualBySub.size };
}

export async function listCommands(opts: { status?: string; routerId?: string; limit?: number } = {}) {
  const where: Record<string, unknown> = {};
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  if (opts.routerId) where.routerId = opts.routerId;
  return prisma.networkCommand.findMany({
    where, orderBy: { createdAt: 'desc' }, take: Math.min(opts.limit ?? 100, 500),
    include: { router: { select: { key: true, name: true } } },
  });
}

export async function driftReports(limit = 50) {
  return prisma.reconciliationReport.findMany({
    orderBy: { detectedAt: 'desc' }, take: limit,
    include: { router: { select: { key: true, name: true } } },
  });
}

export const newCommandId = randomUUID;
