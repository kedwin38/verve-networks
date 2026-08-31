import { z } from 'zod';
import { handler, ok, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { prisma } from '@/infrastructure/db';

export const dynamic = 'force-dynamic';

export const GET = handler('events.list', async (req) => {
  await requirePermissionOrThrow('monitoring.read');
  const q = parseQuery(req, z.object({
    eventType: z.string().optional(),
    consumerGroup: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  }));
  const [log, outbox] = await Promise.all([
    prisma.eventLog.findMany({
      where: {
        ...(q.eventType ? { eventType: q.eventType } : {}),
        ...(q.consumerGroup ? { consumerGroup: q.consumerGroup } : {}),
      },
      orderBy: { processedAt: 'desc' }, take: q.limit ?? 50,
    }),
    prisma.eventOutbox.count({ where: { published: false } }),
  ]);
  return ok({ log, outboxBacklog: outbox });
});
