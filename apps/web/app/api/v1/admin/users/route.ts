/** Admin user management (spec §38 RBAC administration). */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { prisma } from '@/infrastructure/db';
import { hashPassword, assertPasswordStrength } from '@isp-os/crypto';
import { ConflictError, NotFoundError } from '@isp-os/contracts';
import { recordAudit } from '@/modules/audit/service';

export const dynamic = 'force-dynamic';

export const GET = handler('admin.users.list', async () => {
  await requirePermissionOrThrow('users.read');
  const users = await prisma.adminUser.findMany({
    select: { id: true, email: true, displayName: true, isActive: true, lastLoginAt: true, createdAt: true, roles: { include: { role: true } } },
    orderBy: { createdAt: 'asc' },
  });
  const roles = await prisma.role.findMany({ include: { permissions: { include: { permission: true } } } });
  return ok({ users, roles });
});

const schema = z.object({
  email: z.string().email(),
  displayName: z.string().min(1).max(100),
  password: z.string().min(8).max(128),
  roles: z.array(z.string()).min(1),
});

export const POST = handler('admin.users.create', async (req) => {
  const admin = await requirePermissionOrThrow('users.write');
  const body = await parseBody(req, schema);
  assertPasswordStrength(body.password);
  if (await prisma.adminUser.findUnique({ where: { email: body.email.toLowerCase() } })) {
    throw new ConflictError('Admin user already exists');
  }
  const roleRows = await prisma.role.findMany({ where: { name: { in: body.roles as never[] } } });
  if (roleRows.length !== body.roles.length) throw new NotFoundError('Role');
  const created = await prisma.adminUser.create({
    data: {
      email: body.email.toLowerCase(), displayName: body.displayName,
      passwordHash: await hashPassword(body.password),
      roles: { create: roleRows.map((r) => ({ roleId: r.id })) },
    },
  });
  await recordAudit({
    actorType: 'ADMIN', actorId: admin.sub, action: 'adminUser.create',
    resourceType: 'AdminUser', resourceId: created.id,
    afterState: { email: created.email, roles: body.roles },
  });
  return ok({ id: created.id, email: created.email }, { status: 201 });
});
