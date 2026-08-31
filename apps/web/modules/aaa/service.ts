/**
 * AAA contract (spec §16–17): authenticate / authorize / revoke / account.
 * Enforcement points (captive portal, NAS, agent auth hooks) call this API;
 * the network effect is produced through the command queue — never inline.
 */
import { AuthError, NotFoundError } from '@isp-os/contracts';
import { verifyPassword } from '@isp-os/crypto';
import { prisma } from '@/infrastructure/db';
import type { PolicySnapshot } from '@isp-os/contracts';

export interface AuthorizeDecision {
  allowed: boolean;
  reason: 'OK' | 'NO_SUBSCRIPTION' | 'SUSPENDED' | 'EXPIRED' | 'DEVICE_BLOCKED' | 'DEVICE_LIMIT' | 'QUARANTINED';
  snapshot?: PolicySnapshot;
  subscriptionId?: string;
}

/** Who is the user? (phone+password, MAC, or subscription bearer). */
export async function authenticate(input: { phone?: string; password?: string; macAddress?: string }) {
  if (input.phone && input.password) {
    const customer = await prisma.customer.findUnique({
      where: { phone: input.phone }, include: { credential: true },
    });
    if (!customer?.credential) throw new AuthError('Authentication failed');
    const ok = await verifyPassword(input.password, customer.credential.passwordHash);
    if (!ok) throw new AuthError('Authentication failed');
    return { kind: 'CUSTOMER' as const, customerId: customer.id, phone: customer.phone };
  }
  if (input.macAddress) {
    const device = await prisma.device.findFirst({
      where: { mac: input.macAddress.toUpperCase() },
      include: { customer: true },
    });
    if (device) return { kind: 'CUSTOMER' as const, customerId: device.customerId, phone: device.customer.phone };
    return { kind: 'ANONYMOUS' as const, customerId: null, phone: null };
  }
  throw new AuthError('Provide phone+password or macAddress');
}

/** What is the user permitted right now? Pure decision — no network calls. */
export async function authorize(customerId: string, macAddress?: string): Promise<AuthorizeDecision> {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    include: {
      devices: true,
      subscriptions: {
        where: { status: { in: ['PENDING', 'ACTIVE', 'FUP'] } },
        take: 1, orderBy: { expiryTime: 'desc' },
      },
    },
  });
  if (!customer) throw new NotFoundError('Customer', customerId);
  if (customer.status !== 'ACTIVE') {
    return { allowed: false, reason: customer.status === 'SUSPENDED' ? 'SUSPENDED' : 'QUARANTINED' };
  }
  const sub = customer.subscriptions[0];
  if (!sub) return { allowed: false, reason: 'NO_SUBSCRIPTION' };
  if (sub.expiryTime <= new Date()) return { allowed: false, reason: 'EXPIRED', subscriptionId: sub.id };

  if (macAddress) {
    const mac = macAddress.toUpperCase();
    const device = customer.devices.find((d) => d.mac === mac);
    if (device?.status === 'BLOCKED') return { allowed: false, reason: 'DEVICE_BLOCKED', subscriptionId: sub.id };
    const pkg = await prisma.package.findUnique({ where: { id: sub.packageId } });
    const activeDevices = customer.devices.filter((d) => d.status === 'ACTIVE').length;
    if (!device && activeDevices >= (pkg?.maxDevices ?? 1)) {
      return { allowed: false, reason: 'DEVICE_LIMIT', subscriptionId: sub.id };
    }
  }
  const desired = await prisma.desiredNetworkState.findUnique({ where: { subscriptionId: sub.id } });
  return {
    allowed: true, reason: 'OK', subscriptionId: sub.id,
    snapshot: (desired?.policySnapshot as unknown as PolicySnapshot) ?? undefined,
  };
}

/** Revoke: quarantine the account — convergence does the network work. */
export async function revoke(customerId: string, reason: string) {
  const customer = await prisma.customer.update({
    where: { id: customerId }, data: { status: 'SUSPENDED' },
  });
  const { changeCustomerStatus } = await import('@/modules/customers/service');
  void changeCustomerStatus;   // status already set; audit + events flow from callers
  return customer;
}

/** Accounting entry — append a usage delta for a session (agent telemetry). */
export async function account(input: {
  sessionId?: string; subscriptionId?: string; downloadBytes: bigint; uploadBytes: bigint; source?: string;
}) {
  return prisma.usageRecord.create({
    data: {
      sessionId: input.sessionId ?? 'orphan',
      subscriptionId: input.subscriptionId,
      source: input.source ?? 'ROUTER',
      downloadBytes: input.downloadBytes, uploadBytes: input.uploadBytes,
    },
  });
}
