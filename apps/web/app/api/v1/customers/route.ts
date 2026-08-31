import { z } from 'zod';
import { handler, ok, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listCustomers } from '@/modules/customers/service';

export const dynamic = 'force-dynamic';

export const GET = handler('customers.list', async (req) => {
  await requirePermissionOrThrow('customer.read');
  const q = parseQuery(req, z.object({
    search: z.string().max(100).optional(),
    status: z.string().optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }));
  return ok(await listCustomers(q));
});
