import { z } from 'zod';
import { handler, ok, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listCommands, driftReports } from '@/modules/network/service';
import { prisma } from '@/infrastructure/db';

export const dynamic = 'force-dynamic';

export const GET = handler('network.overview', async (req) => {
  await requirePermissionOrThrow('network.read');
  const q = parseQuery(req, z.object({
    status: z.string().optional(), limit: z.coerce.number().int().optional(),
  }));
  const [commands, drift, desired] = await Promise.all([
    listCommands({ status: q.status, limit: q.limit ?? 50 }),
    driftReports(20),
    prisma.desiredNetworkState.findMany({
      take: 50, orderBy: { updatedAt: 'desc' },
      include: { subscription: { include: { customer: { select: { phone: true } } } } },
    }),
  ]);
  return ok({
    commands,
    drift,
    desiredStates: desired.map((d) => ({
      subscriptionId: d.subscriptionId,
      customer: d.subscription.customer.phone,
      authorized: d.authorized,
      version: d.version,
      downstreamKbps: (d.policySnapshot as any)?.downstreamKbps,
      computedAt: d.computedAt,
    })),
  });
});
