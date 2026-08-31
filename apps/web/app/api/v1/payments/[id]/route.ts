import { handler, ok } from '@/infrastructure/http';
import { getCustomerSession } from '@/modules/auth/service';
import { getPayment } from '@/modules/payments/service';
import { NotFoundError } from '@isp-os/contracts';

type Params = { params: Promise<{ id: string }> };
export const dynamic = 'force-dynamic';

export const GET = handler('payments.get', async (_req, { params }: Params) => {
  const { id } = await params;
  const payment = await getPayment(id);
  // Resource ownership (spec §83): customers see only their own; admins anything.
  const customer = await getCustomerSession();
  if (customer && payment.customerId !== customer.sub) {
    const { requirePermission } = await import('@/modules/auth/service');
    await requirePermission('payment.read');
  }
  return ok(payment);
});
