import { handler, ok } from '@/infrastructure/http';
import { requireCustomerOrThrow } from '@/infrastructure/guards';
import { customerUsageSummary } from '@/modules/usage/service';
import { fupStatusForCustomer } from '@/modules/fup/service';

export const dynamic = 'force-dynamic';

export const GET = handler('customer.me.usage', async () => {
  const session = await requireCustomerOrThrow();
  const [usage, fup] = await Promise.all([
    customerUsageSummary(session.sub),
    fupStatusForCustomer(session.sub),
  ]);
  return ok({ usage, fup });
});
