import { handler, ok } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { getCustomerDetail } from '@/modules/customers/service';

type Params = { params: Promise<{ id: string }> };
export const dynamic = 'force-dynamic';

export const GET = handler('customers.get', async (_req, { params }: Params) => {
  await requirePermissionOrThrow('customer.read');
  const { id } = await params;
  return ok(await getCustomerDetail(id));
});
