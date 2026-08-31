import { z } from 'zod';
import { handler, ok, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listPayments } from '@/modules/payments/service';
import { getCustomerSession } from '@/modules/auth/service';

export const dynamic = 'force-dynamic';

export const GET = handler('payments.list', async (req) => {
  const customer = await getCustomerSession();
  if (customer) {
    return ok(await listPayments({ customerId: customer.sub }));
  }
  await requirePermissionOrThrow('payment.read');
  const q = parseQuery(req, z.object({
    status: z.string().optional(), search: z.string().max(100).optional(),
    page: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(100).optional(),
  }));
  return ok(await listPayments(q));
});
