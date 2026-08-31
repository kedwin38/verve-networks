import { z } from 'zod';
import { handler, ok, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listSubscriptions } from '@/modules/subscriptions/service';

export const dynamic = 'force-dynamic';

export const GET = handler('subscriptions.list', async (req) => {
  await requirePermissionOrThrow('subscription.read');
  const q = parseQuery(req, z.object({
    customerId: z.string().uuid().optional(),
    status: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  }));
  return ok(await listSubscriptions(q));
});
