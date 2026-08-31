/** Customers — lifecycle, listing, admin commands (spec §7, §77). */
import { NotFoundError, ValidationError } from '@isp-os/contracts';
import { assertTransition } from '@isp-os/contracts';
import type { CustomerStatus } from '@isp-os/contracts';
import { prisma } from '@/infrastructure/db';
import { recordAudit } from '@/modules/audit/service';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';

const CUSTOMER_TRANSITIONS: Record<CustomerStatus, CustomerStatus[]> = {
  PENDING: ['ACTIVE', 'DELETED'],
  ACTIVE: ['SUSPENDED', 'BLOCKED', 'DELETED'],
  SUSPENDED: ['ACTIVE', 'BLOCKED', 'DELETED'],
  BLOCKED: ['ACTIVE', 'DELETED'],
  DELETED: [],
};

export async function listCustomers(opts: {
  search?: string; status?: string; page?: number; limit?: number;
} = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(100, opts.limit ?? 25);
  const where: Record<string, unknown> = {};
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  if (opts.search) {
    where.OR = [
      { phone: { contains: opts.search } },
      { customerNumber: { contains: opts.search, mode: 'insensitive' } },
      { email: { contains: opts.search, mode: 'insensitive' } },
    ];
  }
  const [rows, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit, take: limit,
      include: {
        devices: { orderBy: { lastSeen: 'desc' }, take: 5 },
        subscriptions: { where: { status: { in: ['PENDING', 'ACTIVE', 'FUP'] } }, take: 1, include: { package: true, fupState: true } },
        _count: { select: { payments: true, sessions: true } },
      },
    }),
    prisma.customer.count({ where }),
  ]);
  return { rows, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

export async function getCustomerDetail(id: string) {
  const customer = await prisma.customer.findUnique({
    where: { id },
    include: {
      devices: true,
      subscriptions: { orderBy: { createdAt: 'desc' }, include: { package: true, policy: true, fupState: true, desiredState: true } },
      payments: { orderBy: { createdAt: 'desc' }, take: 20, include: { attempts: true } },
      sessions: { orderBy: { startTime: 'desc' }, take: 20, include: { router: true } },
      policyOverrides: { where: { revokedAt: null, expiresAt: { gt: new Date() } }, include: { policy: true } },
      guestSession: true,
    },
  });
  if (!customer) throw new NotFoundError('Customer', id);
  const activeSub = customer.subscriptions.find((s) => ['PENDING', 'ACTIVE', 'FUP'].includes(s.status));
  const revenue = await prisma.payment.aggregate({
    where: { customerId: id, status: 'SUCCESS' }, _sum: { amountKes: true },
  });
  return { ...customer, activeSubscription: activeSub ?? null, lifetimeRevenueKes: revenue._sum.amountKes ?? 0 };
}

export async function changeCustomerStatus(
  id: string, to: CustomerStatus, actorId: string, reason: string,
) {
  const customer = await prisma.customer.findUnique({ where: { id } });
  if (!customer) throw new NotFoundError('Customer', id);
  assertTransition(CUSTOMER_TRANSITIONS, 'Customer', customer.status, to);
  const correlationId = newCorrelationId();
  const updated = await prisma.customer.update({ where: { id }, data: { status: to } });
  await recordAudit({
    actorType: 'ADMIN', actorId, action: `customer.status.${to.toLowerCase()}`,
    resourceType: 'Customer', resourceId: id,
    beforeState: { status: customer.status }, afterState: { status: to, reason },
    correlationId,
  });
  if (to === 'SUSPENDED' || to === 'BLOCKED') {
    await enqueueEvent(prisma, {
      eventType: 'CUSTOMER_SUSPENDED', aggregateType: 'customer', aggregateId: id,
      correlationId, payload: { customerId: id, status: to, reason }, source: 'customers',
    });
  }
  drainOutboxAsync();   // network quarantine + notifications flow from the event
  return updated;
}

export async function convertGuest(customerId: string, input: { password: string; email?: string }) {
  const customer = await prisma.customer.findUnique({ where: { id: customerId }, include: { guestSession: true } });
  if (!customer) throw new NotFoundError('Customer', customerId);
  if (!customer.guestSession) throw new ValidationError('Customer is not a guest');
  const { hashPassword } = await import('@isp-os/crypto');
  await prisma.$transaction([
    prisma.customer.update({
      where: { id: customerId },
      data: { accountType: 'REGISTERED', status: 'ACTIVE', email: input.email ?? customer.email },
    }),
    prisma.userCredential.create({
      data: { customerId, passwordHash: await hashPassword(input.password) },
    }),
    prisma.guestSession.update({
      where: { customerId }, data: { convertedAt: new Date() },
    }),
  ]);
  await enqueueEvent(prisma, {
    eventType: 'GUEST_CONVERTED', aggregateType: 'customer', aggregateId: customerId,
    correlationId: newCorrelationId(),
    payload: { customerId, phone: customer.phone }, source: 'guests',
  });
  drainOutboxAsync();
}
