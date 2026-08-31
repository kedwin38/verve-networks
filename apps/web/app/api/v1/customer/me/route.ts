/** Customer self-service aggregate (spec §42, §74). */
import { handler, ok } from '@/infrastructure/http';
import { requireCustomerOrThrow } from '@/infrastructure/guards';
import { prisma } from '@/infrastructure/db';

export const dynamic = 'force-dynamic';

export const GET = handler('customer.me', async () => {
  const session = await requireCustomerOrThrow();
  const customer = await prisma.customer.findUnique({
    where: { id: session.sub },
    include: {
      subscriptions: {
        where: { status: { in: ['PENDING', 'ACTIVE', 'FUP'] } },
        include: { package: true, fupState: true, desiredState: true },
      },
      devices: { orderBy: { lastSeen: 'desc' } },
    },
  });
  const activeSub = customer?.subscriptions[0] ?? null;
  const currentSpeedKbps = (activeSub?.desiredState?.policySnapshot as any)?.downstreamKbps ?? null;
  const connectionState = !activeSub
    ? 'OFFLINE — No active package'
    : activeSub.provisionStatus === 'APPLIED'
      ? (activeSub.status === 'FUP' ? 'ONLINE — FUP Throttled' : 'ONLINE — Full Speed')
      : activeSub.provisionStatus === 'PERMANENT_FAILURE'
        ? 'PROVISIONING FAILED — contact support'
        : 'PROVISIONING — Activating';
  return ok({
    customer: customer && {
      id: customer.id, customerNumber: customer.customerNumber,
      phone: customer.phone, email: customer.email, status: customer.status,
    },
    subscription: activeSub && {
      id: activeSub.id, status: activeSub.status,
      package: activeSub.package.name,
      expiryTime: activeSub.expiryTime,
      provisionStatus: activeSub.provisionStatus,
      currentSpeedKbps,
    },
    connectionState,
    devices: customer?.devices.map((d) => ({
      id: d.id, mac: d.mac, ip: d.ip, lastSeen: d.lastSeen, status: d.status,
    })) ?? [],
  });
});
