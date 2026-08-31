import { handler, ok } from '@/infrastructure/http';
import { requireCustomerOrThrow } from '@/infrastructure/guards';
import { prisma } from '@/infrastructure/db';

export const dynamic = 'force-dynamic';

export const GET = handler('auth.me', async () => {
  const session = await requireCustomerOrThrow();
  const customer = await prisma.customer.findUnique({
    where: { id: session.sub },
    select: { id: true, customerNumber: true, phone: true, email: true, status: true, accountType: true, createdAt: true },
  });
  return ok(customer);
});
