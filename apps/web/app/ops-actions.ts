'use server';
/** Server actions for admin command buttons (spec §77 — commands, not mutations). */
import { revalidatePath } from 'next/cache';
import { requirePermission } from '@/modules/auth/service';
import { changeCustomerStatus } from '@/modules/customers/service';
import { resetFup } from '@/modules/fup/service';
import { prisma } from '@/infrastructure/db';
import { enqueueCommand, ensureDesiredState } from '@/modules/network/service';
import { commandIdempotencyKey } from '@isp-os/contracts';
import { recordAudit } from '@/modules/audit/service';
import { newCorrelationId } from '@/infrastructure/http';

export async function adminAction(formData: FormData) {
  const action = String(formData.get('action') ?? '');
  const id = String(formData.get('id') ?? '');
  const permission = String(formData.get('permission') ?? 'customer.read');
  const admin = await requirePermission(permission);
  const correlationId = newCorrelationId();

  switch (action) {
    case 'suspend':
      await changeCustomerStatus(id, 'SUSPENDED', admin.sub, 'admin NOC');
      break;
    case 'reactivate':
      await changeCustomerStatus(id, 'ACTIVE', admin.sub, 'admin NOC');
      break;
    case 'reset-fup': {
      const sub = await prisma.subscription.findFirst({ where: { customerId: id, status: { in: ['ACTIVE', 'FUP'] } } });
      if (sub) await resetFup(sub.id, { type: 'ADMIN', id: admin.sub });
      break;
    }
    case 'disconnect': {
      const sessions = await prisma.session.findMany({
        where: { customerId: id, status: { in: ['ONLINE', 'THROTTLED', 'DISCONNECTING'] } },
      });
      for (const s of sessions) {
        if (s.routerId && s.subscriptionId) {
          await enqueueCommand({
            routerId: s.routerId, kind: 'DISCONNECT_SESSION',
            identity: {
              subscriptionId: s.subscriptionId, customerId: id,
              macAddress: s.macAddress ?? undefined, username: s.username ?? undefined, ipAddress: s.ipAddress ?? undefined,
            },
            idempotencyKey: commandIdempotencyKey.disconnect(s.id),
            correlationId, causationId: admin.sub,
          });
        }
        await prisma.session.update({ where: { id: s.id }, data: { status: 'DISCONNECTING', terminationReason: 'admin-disconnect' } });
      }
      await recordAudit({
        actorType: 'ADMIN', actorId: admin.sub, action: 'customer.disconnect',
        resourceType: 'Customer', resourceId: id, correlationId,
        afterState: { sessions: sessions.length },
      });
      break;
    }
  }
  const sub = await prisma.subscription.findFirst({ where: { customerId: id, status: { in: ['ACTIVE', 'FUP'] } } });
  if (sub && ['suspend', 'reactivate', 'reset-fup'].includes(action)) {
    await ensureDesiredState(sub.id, correlationId, admin.sub);
  }
  revalidatePath(`/admin/customers/${id}`);
  revalidatePath('/admin');
}
