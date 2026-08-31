/**
 * Guests as first-class temporary identities (spec §8, §73, §111, §48).
 * A guest gets a real Customer row (accountType=GUEST) so payments,
 * subscriptions, sessions and usage work identically — only persistence
 * semantics differ, and convertGuest() upgrades them later.
 */
import { ValidationError } from '@isp-os/contracts';
import { isKenyanPhone, normalizePhone } from '@isp-os/domain';
import { prisma } from '@/infrastructure/db';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';

export async function createGuestSession(input: {
  phone?: string; macAddress?: string; ipAddress?: string; routerId?: string;
}) {
  if (!input.phone && !input.macAddress && !input.ipAddress) {
    throw new ValidationError('At least one identifier (phone, MAC, or IP) is required');
  }
  if (input.phone && !isKenyanPhone(input.phone)) {
    throw new ValidationError('Valid Kenyan phone required when phone is used');
  }
  const phone = input.phone ? normalizePhone(input.phone) : `guest-${input.macAddress ?? input.ipAddress}`;
  const phoneToUse = input.phone ? phone! : phone;

  const existing = await prisma.customer.findUnique({
    where: { phone: phoneToUse }, include: { guestSession: true, credential: true },
  });

  let customerId: string;
  if (existing) {
    customerId = existing.id;
    if (existing.guestSession) {
      await prisma.guestSession.update({
        where: { customerId },
        data: { expiresAt: new Date(Date.now() + 24 * 3600_000), routerId: input.routerId ?? existing.guestSession.routerId },
      });
    }
  } else {
    const count = await prisma.customer.count();
    const created = await prisma.customer.create({
      data: {
        customerNumber: `GUEST-${String(count + 1).padStart(6, '0')}`,
        phone: phoneToUse,
        status: 'ACTIVE',
        accountType: 'GUEST',
        guestSession: {
          create: {
            identifierKind: input.phone ? 'PHONE' : input.macAddress ? 'MAC' : 'IP',
            identifier: input.phone ?? input.macAddress ?? input.ipAddress!,
            routerId: input.routerId,
            expiresAt: new Date(Date.now() + 24 * 3600_000),
          },
        },
      },
    });
    customerId = created.id;
  }
  const correlationId = newCorrelationId();
  await enqueueEvent(prisma, {
    eventType: 'CUSTOMER_CREATED', aggregateType: 'customer', aggregateId: customerId,
    correlationId, payload: { customerId, accountType: 'GUEST' }, source: 'guests',
  });
  drainOutboxAsync();
  return prisma.customer.findUnique({ where: { id: customerId }, include: { guestSession: true } });
}
