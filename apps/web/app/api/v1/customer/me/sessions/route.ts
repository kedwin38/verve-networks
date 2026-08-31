import { handler, ok } from '@/infrastructure/http';
import { requireCustomerOrThrow } from '@/infrastructure/guards';
import { listSessions } from '@/modules/sessions/service';
import { prisma } from '@/infrastructure/db';

export const dynamic = 'force-dynamic';

export const GET = handler('customer.me.sessions', async () => {
  const session = await requireCustomerOrThrow();
  const sessions = await listSessions({ customerId: session.sub, limit: 50 });
  const payments = await prisma.payment.findMany({
    where: { customerId: session.sub }, orderBy: { createdAt: 'desc' }, take: 20,
    include: { attempts: { take: 1, orderBy: { createdAt: 'desc' } } },
  });
  return ok({
    sessions,
    payments: payments.map((p) => ({
      id: p.id, amountKes: p.amountKes, status: p.status,
      createdAt: p.createdAt, receipt: p.attempts[0]?.receipt ?? null,
    })),
  });
});
