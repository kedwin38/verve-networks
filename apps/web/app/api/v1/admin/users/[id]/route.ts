import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { prisma } from '@/infrastructure/db';
import { hashPassword } from '@isp-os/crypto';
import { NotFoundError } from '@isp-os/contracts';
import { recordAudit } from '@/modules/audit/service';

type Params = { params: Promise<{ id: string }> };
export const dynamic = 'force-dynamic';

const patchSchema = z.object({
  displayName: z.string().min(1).max(100).optional(),
  password: z.string().min(8).max(128).optional(),
  isActive: z.boolean().optional(),
  roles: z.array(z.string()).optional(),
});

export const PATCH = handler('admin.users.patch', async (req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('users.write');
  const { id } = await params;
  const body = await parseBody(req, patchSchema);
  const user = await prisma.adminUser.findUnique({ where: { id } });
  if (!user) throw new NotFoundError('AdminUser', id);
  if (body.roles) {
    const roleRows = await prisma.role.findMany({ where: { name: { in: body.roles as never[] } } });
    await prisma.adminRole.deleteMany({ where: { adminId: id } });
    await prisma.adminRole.createMany({ data: roleRows.map((r) => ({ adminId: id, roleId: r.id })) });
  }
  const updated = await prisma.adminUser.update({
    where: { id },
    data: {
      displayName: body.displayName,
      isActive: body.isActive,
      passwordHash: body.password ? await hashPassword(body.password) : undefined,
    },
  });
  await recordAudit({
    actorType: 'ADMIN', actorId: admin.sub, action: 'adminUser.update',
    resourceType: 'AdminUser', resourceId: id,
    beforeState: { isActive: user.isActive, displayName: user.displayName },
    afterState: { isActive: updated.isActive, roles: body.roles },
  });
  return ok({ id, updated: true });
});

export const DELETE = handler('admin.users.delete', async (_req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('users.write');
  const { id } = await params;
  if (id === admin.sub) throw new NotFoundError('Cannot delete yourself');
  const user = await prisma.adminUser.findUnique({ where: { id } });
  if (!user) throw new NotFoundError('AdminUser', id);
  // Soft-deactivate to preserve audit integrity
  await prisma.adminUser.update({ where: { id }, data: { isActive: false } });
  await recordAudit({
    actorType: 'ADMIN', actorId: admin.sub, action: 'adminUser.deactivate',
    resourceType: 'AdminUser', resourceId: id,
  });
  return ok({ deactivated: true });
});
