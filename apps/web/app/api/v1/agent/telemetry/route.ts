/**
 * Agent telemetry: router health samples, active sessions (usage deltas),
 * and full actual-state dumps from SYNC_FULL commands.
 */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requireAgent } from '@/infrastructure/guards';
import { ingestTelemetry } from '@/modules/routers/service';
import { ingestRouterSessions } from '@/modules/usage/service';
import { prisma } from '@/infrastructure/db';

const remoteSession = z.object({
  sessionId: z.string(),
  identity: z.object({
    subscriptionId: z.string(),
    customerId: z.string().optional(),
    macAddress: z.string().optional(),
    username: z.string().optional(),
    ipAddress: z.string().optional(),
  }),
  ipAddress: z.string().optional(),
  macAddress: z.string().optional(),
  downloadBytes: z.string().optional(),          // bigint as string over JSON
  uploadBytes: z.string().optional(),
  downstreamKbps: z.number().optional(),
});

const schema = z.object({
  routers: z.array(z.object({
    routerKey: z.string(),
    health: z.object({
      online: z.boolean(),
      cpuPct: z.number().optional(),
      memoryPct: z.number().optional(),
      uptimeS: z.string().optional(),
      activeUsers: z.number().optional(),
    }).optional(),
    sessions: z.array(remoteSession).optional(),
    actualState: z.record(z.unknown()).optional(),   // RouterActualState from SYNC_FULL
  })).min(1),
});

export const maxDuration = 120;

export const POST = handler('agent.telemetry', async (req) => {
  const agent = requireAgent(req);
  const body = await parseBody(req, schema);

  // 1) ingest per-router telemetry (health + sync results)
  const syncResults = await ingestTelemetry({
    agentName: agent.name,
    routers: body.routers.map((rt) => ({
      routerKey: rt.routerKey,
      health: rt.health,
      actualState: rt.actualState as unknown as import('@isp-os/router-adapters').RouterActualState | undefined,
      sessions: rt.sessions as unknown as Record<string, unknown>[],
    })),
  });

  // 2) usage/session accounting from active-session lists
  let usage: { updated: number; created: number; usage: number } | null = null;
  for (const rt of body.routers) {
    if (!rt.sessions?.length) continue;
    const router = await prisma.router.findUnique({ where: { key: rt.routerKey } });
    if (!router) continue;
    const sessions = rt.sessions.map((s) => ({
      ...s,
      downloadBytes: s.downloadBytes ? BigInt(s.downloadBytes) : 0n,
      uploadBytes: s.uploadBytes ? BigInt(s.uploadBytes) : 0n,
    }));
    usage = await ingestRouterSessions(router.id, sessions);
  }
  return ok({ routers: body.routers.length, syncResults, usage });
});
