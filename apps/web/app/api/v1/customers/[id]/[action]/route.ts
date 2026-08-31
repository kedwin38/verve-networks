/**
 * Admin command surface (spec §77): every privileged mutation is a COMMAND
 * that generates an event — never a direct database side effect.
 */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { changeCustomerStatus, convertGuest } from '@/modules/customers/service';
import { transitionSubscription } from '@/modules/subscriptions/service';
import { changePackage } from '@/modules/subscriptions/service';
import { resetFup } from '@/modules/fup/service';
import { enqueueCommand, ensureDesiredState } from '@/modules/network/service';
import { newCorrelationId } from '@/infrastructure/http';
import { recordAudit } from '@/modules/audit/service';
import { NotFoundError } from '@isp-os/contracts';
import { prisma } from '@/infrastructure/db';
import { commandIdempotencyKey } from '@isp-os/contracts';

type Params = { params: Promise<{ id: string; action: string }> };
export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  reason: z.string().max(500).optional(),
  packageId: z.string().uuid().optional(),
  password: z.string().min(8).optional(),
  email: z.string().email().optional(),
});

export const POST = handler('customers.action', async (req, { params }: Params) => {
  const { id, action } = await params;
  const body = await parseBody(req, bodySchema).catch(() => ({}) as z.infer<typeof bodySchema>);
  const correlationId = newCorrelationId();

  switch (action) {
    case 'suspend': {
      const admin = await requirePermissionOrThrow('customer.suspend');
      return ok(await changeCustomerStatus(id, 'SUSPENDED', admin.sub, body.reason ?? 'admin suspend'));
    }
    case 'reactivate': {
      const admin = await requirePermissionOrThrow('customer.suspend');
      return ok(await changeCustomerStatus(id, 'ACTIVE', admin.sub, body.reason ?? 'admin reactivate'));
    }
    case 'block': {
      const admin = await requirePermissionOrThrow('customer.suspend');
      return ok(await changeCustomerStatus(id, 'BLOCKED', admin.sub, body.reason ?? 'admin block'));
    }
    case 'disconnect': {
      // Disconnect all open sessions for the customer (spec §77)
      const admin = await requirePermissionOrThrow('customer.disconnect');
      const sessions = await prisma.session.findMany({
        where: { customerId: id, status: { in: ['ONLINE', 'THROTTLED', 'DISCONNECTING'] } },
        include: { router: true, subscription: true },
      });
      for (const s of sessions) {
        if (s.routerId && s.subscription) {
          await enqueueCommand({
            routerId: s.routerId, kind: 'DISCONNECT_SESSION',
            identity: {
              subscriptionId: s.subscription.id, customerId: id,
              macAddress: s.macAddress ?? undefined, username: s.username ?? undefined,
            },
            idempotencyKey: commandIdempotencyKey.disconnect(s.id),
            correlationId, causationId: admin.sub,
          });
        }
        await prisma.session.update({
          where: { id: s.id }, data: { status: 'DISCONNECTING', terminationReason: 'admin-disconnect' },
        });
      }
      await recordAudit({
        actorType: 'ADMIN', actorId: admin.sub, action: 'customer.disconnect',
        resourceType: 'Customer', resourceId: id, correlationId,
        afterState: { sessions: sessions.length },
      });
      return ok({ disconnectRequested: sessions.length });
    }
    case 'reset-fup': {
      const admin = await requirePermissionOrThrow('override.manage');
      const sub = await prisma.subscription.findFirst({
        where: { customerId: id, status: { in: ['ACTIVE', 'FUP'] } },
      });
      if (!sub) throw new NotFoundError('Active Subscription for customer', id);
      return ok(await resetFup(sub.id, { type: 'ADMIN', id: admin.sub }));
    }
    case 'change-package': {
      const admin = await requirePermissionOrThrow('subscription.write');
      if (!body.packageId) throw new NotFoundError('packageId in body');
      const sub = await prisma.subscription.findFirst({
        where: { customerId: id, status: { in: ['ACTIVE', 'FUP'] } },
      });
      if (!sub) throw new NotFoundError('Active Subscription for customer', id);
      return ok(await changePackage(sub.id, body.packageId, admin.sub));
    }
    case 'override': {
      // Apply policy override: binds the customer to another policy, time-bound
      const admin = await requirePermissionOrThrow('override.manage');
      const policyId = body.packageId; // reuse field: actually a policyId for overrides
      if (!policyId) throw new NotFoundError('policyId in body (packageId field)');
      const hours = 24;
      await prisma.policyOverride.create({
        data: {
          customerId: id, policyId, reason: body.reason ?? 'admin override',
          createdByAdminId: admin.sub,
          expiresAt: new Date(Date.now() + hours * 3600_000),
        },
      });
      const sub = await prisma.subscription.findFirst({ where: { customerId: id, status: { in: ['ACTIVE', 'FUP'] } } });
      if (sub) await ensureDesiredState(sub.id, correlationId, admin.sub);
      await recordAudit({
        actorType: 'ADMIN', actorId: admin.sub, action: 'customer.override',
        resourceType: 'Customer', resourceId: id, correlationId,
        afterState: { policyId, hours },
      });
      return ok({ overrideApplied: true, expiresInHours: hours });
    }
    case 'convert': {
      const admin = await requirePermissionOrThrow('customer.write');
      if (!body.password) throw new NotFoundError('password in body');
      await convertGuest(id, { password: body.password, email: body.email });
      return ok({ converted: true });
    }
    default:
      return ok({ error: `Unknown action ${action}` }, { status: 404 });
  }
});
