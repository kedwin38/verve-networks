/**
 * Router registry (spec §30–31): admin adds any vendor router by picking an
 * adapter type + credentials; capabilities come from the adapter (or live
 * detection). Credentials sealed with the keyring — never stored plaintext.
 */
import { ConflictError, NotFoundError, ValidationError } from '@isp-os/contracts';
import { sealJson, openJson } from '@isp-os/crypto';
import { prisma } from '@/infrastructure/db';
import { keyring } from '@/infrastructure/keyring';
import { logger } from '@/infrastructure/logger';
import { recordAudit } from '@/modules/audit/service';
import { openAlert, resolveForSubject } from '@/modules/alerts/service';
import { ingestSync, enqueueCommand } from '@/modules/network/service';
import { listAdapters } from '@isp-os/router-adapters';
import type { RouterActualState } from '@isp-os/router-adapters';

export async function listAdapterTypes() {
  return listAdapters();
}

export async function listRouters(opts: { siteId?: string } = {}) {
  return prisma.router.findMany({
    where: opts.siteId ? { siteId: opts.siteId } : {},
    orderBy: { createdAt: 'asc' },
    include: {
      site: true, credential: { select: { username: true, rotatedAt: true } },
      _count: { select: { commands: true, sessions: true } },
    },
  });
}

export async function getRouter(id: string) {
  const r = await prisma.router.findUnique({
    where: { id },
    include: {
      site: true, credential: { select: { username: true, rotatedAt: true, keyVersion: true } },
      reconciliationReports: { orderBy: { detectedAt: 'desc' }, take: 10 },
      healthSamples: { orderBy: { sampledAt: 'desc' }, take: 30 },
    },
  });
  if (!r) throw new NotFoundError('Router', id);
  return r;
}

export interface RouterInput {
  key: string; name: string; vendor: string; model?: string;
  address: string; apiPort?: number; adapterType: string;
  siteId?: string | null; configuration?: Record<string, unknown>;
  credentials?: { username: string; password: string };
  capabilities?: string[];
}

export async function createRouter(input: RouterInput, actorId: string) {
  const adapters = listAdapters();
  const adapter = adapters.find((a) => a.key === input.adapterType);
  if (!adapter) {
    throw new ValidationError(`Unknown adapterType "${input.adapterType}". Available: ${adapters.map((a) => a.key).join(', ')}`);
  }
  if (await prisma.router.findUnique({ where: { key: input.key } })) {
    throw new ConflictError(`Router key "${input.key}" already exists`);
  }
  const router = await prisma.router.create({
    data: {
      key: input.key, name: input.name, vendor: input.vendor, model: input.model,
      address: input.address, apiPort: input.apiPort ?? defaultPort(input.adapterType),
      adapterType: input.adapterType, siteId: input.siteId,
      capabilities: (input.capabilities ?? adapter.capabilities) as never,
      configuration: (input.configuration ?? {}) as never,
      status: 'UNKNOWN',
      credential: input.credentials
        ? { create: { username: input.credentials.username, secretBundle: sealJson(keyring(), { password: input.credentials.password }) } }
        : undefined,
    },
  });
  await recordAudit({
    actorType: 'ADMIN', actorId, action: 'router.create', resourceType: 'Router',
    resourceId: router.id, afterState: { key: router.key, adapterType: router.adapterType, address: router.address },
  });
  return router;
}

export async function updateRouter(id: string, input: Partial<RouterInput>, actorId: string) {
  const before = await getRouter(id);
  const { credentials, ...rest } = input;
  const updated = await prisma.router.update({
    where: { id },
    data: {
      ...rest,
      capabilities: input.capabilities as never,
      configuration: input.configuration as never,
    },
  });
  if (credentials?.password) {
    await prisma.routerCredential.upsert({
      where: { routerId: id },
      update: {
        username: credentials.username,
        secretBundle: sealJson(keyring(), { password: credentials.password }),
        rotatedAt: new Date(), keyVersion: { increment: 1 },
      },
      create: { routerId: id, username: credentials.username, secretBundle: sealJson(keyring(), { password: credentials.password }) },
    });
  }
  await recordAudit({
    actorType: 'ADMIN', actorId, action: 'router.update', resourceType: 'Router',
    resourceId: id, beforeState: { name: before.name, address: before.address }, afterState: updated,
  });
  return updated;
}

export async function deleteRouter(id: string, actorId: string) {
  const before = await getRouter(id);
  await prisma.router.delete({ where: { id } });
  await recordAudit({
    actorType: 'ADMIN', actorId, action: 'router.delete', resourceType: 'Router',
    resourceId: id, beforeState: { key: before.key },
  });
  return { deleted: true };
}

/** Trigger a health-check command through the queue (admin button). */
export async function requestHealthCheck(id: string, actorId: string) {
  return enqueueCommand({
    routerId: id, kind: 'HEALTH_CHECK',
    idempotencyKey: `health:${id}:${Math.floor(Date.now() / 60_000)}`,
    correlationId: `health-${id}-${Date.now()}`, causationId: actorId,
  });
}

/** Trigger full sync (reconciliation input). */
export async function requestSync(id: string, actorId: string) {
  return enqueueCommand({
    routerId: id, kind: 'SYNC_FULL',
    idempotencyKey: `sync:${id}:${Math.floor(Date.now() / 60_000)}`,
    correlationId: `sync-${id}-${Date.now()}`, causationId: actorId,
  });
}

// ── telemetry ingestion (called from /api/v1/agent/telemetry) ────────────────
export async function ingestTelemetry(input: {
  agentName: string;
  routers: Array<{
    routerKey: string;
    health?: { cpuPct?: number; memoryPct?: number; uptimeS?: string; activeUsers?: number; online: boolean };
    actualState?: RouterActualState;              // present when SYNC_FULL completed
    sessions?: unknown[];
  }>;
}) {
  const results = [];
  for (const rt of input.routers) {
    const router = await prisma.router.findUnique({ where: { key: rt.routerKey } });
    if (!router) { logger.warn('telemetry for unknown router', { routerKey: rt.routerKey }); continue; }

    if (rt.health) {
      await prisma.routerHealth.create({
        data: {
          routerId: router.id,
          cpu: rt.health.cpuPct, memory: rt.health.memoryPct,
          uptimeS: rt.health.uptimeS ? BigInt(rt.health.uptimeS) : null,
          activeUsers: rt.health.activeUsers,
        },
      });
      const newStatus = rt.health.online ? 'ONLINE' : 'OFFLINE';
      const prevStatus = router.status;
      await prisma.router.update({ where: { id: router.id }, data: { status: newStatus, lastSeenAt: new Date() } });
      if (prevStatus !== newStatus) {
        if (newStatus === 'OFFLINE') {
          await openAlert({
            ruleKey: 'ROUTER_OFFLINE', severity: 'CRITICAL', subjectKind: 'ROUTER', subjectId: router.id,
            message: `Router ${router.name} (${router.key}) went OFFLINE`,
          });
        } else {
          await resolveForSubject('ROUTER_OFFLINE', router.id);
        }
      }
      if ((rt.health.cpuPct ?? 0) > 85 || (rt.health.memoryPct ?? 0) > 90) {
        await prisma.router.update({ where: { id: router.id }, data: { status: 'DEGRADED' } });
        await openAlert({
          ruleKey: 'ROUTER_DEGRADED', severity: 'WARNING', subjectKind: 'ROUTER', subjectId: router.id,
          message: `Router ${router.name} resource pressure (cpu ${rt.health.cpuPct}%, mem ${rt.health.memoryPct}%)`,
        });
      }
    }
    if (rt.actualState) {
      results.push(await ingestSync(router.id, rt.actualState));
    }
  }
  return results;
}

function defaultPort(adapterType: string): number {
  switch (adapterType) {
    case 'mikrotik': return 8728;
    case 'huawei': return 22;
    case 'tenda': return 80;
    default: return 0;
  }
}

export async function decryptCredential(routerId: string): Promise<{ username: string; password: string } | null> {
  const c = await prisma.routerCredential.findUnique({ where: { routerId } });
  if (!c) return null;
  const parsed = openJson<{ password: string }>(keyring(), c.secretBundle);
  return { username: c.username, password: parsed.password };
}
