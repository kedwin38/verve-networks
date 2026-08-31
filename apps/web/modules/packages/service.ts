/** Packages — the commercial offering (spec §10). Fully admin-configurable. */
import { NotFoundError, ValidationError } from '@isp-os/contracts';
import { prisma } from '@/infrastructure/db';
import { recordAudit } from '@/modules/audit/service';

export interface PackageInput {
  name: string;
  description?: string;
  priceKes: number;
  durationDays: number;
  serviceType?: string;
  maxDevices?: number;
  priority?: number;
  policyId?: string | null;
  sortOrder?: number;
  status?: 'DRAFT' | 'ACTIVE' | 'RETIRED';
}

function validate(p: Partial<PackageInput>) {
  if (p.priceKes !== undefined && (!Number.isInteger(p.priceKes) || p.priceKes < 0 || p.priceKes > 150_000)) {
    throw new ValidationError('priceKes must be an integer 0–150000 (KES minor units)');
  }
  if (p.durationDays !== undefined && (!Number.isInteger(p.durationDays) || p.durationDays < 1 || p.durationDays > 3650)) {
    throw new ValidationError('durationDays must be 1–3650');
  }
  if (p.maxDevices !== undefined && (p.maxDevices < 1 || p.maxDevices > 100)) {
    throw new ValidationError('maxDevices must be 1–100');
  }
}

export async function listPackages(opts: { activeOnly?: boolean } = {}) {
  return prisma.package.findMany({
    where: opts.activeOnly ? { status: 'ACTIVE' } : {},
    orderBy: [{ sortOrder: 'asc' }, { priceKes: 'asc' }],
    include: { policy: true },
  });
}

export async function getPackage(id: string) {
  const p = await prisma.package.findUnique({ where: { id }, include: { policy: true, _count: { select: { subscriptions: true } } } });
  if (!p) throw new NotFoundError('Package', id);
  return p;
}

export async function createPackage(input: PackageInput, actorId: string) {
  validate(input);
  if (input.policyId) {
    const policy = await prisma.networkPolicy.findUnique({ where: { id: input.policyId } });
    if (!policy) throw new NotFoundError('NetworkPolicy', input.policyId);
  }
  const created = await prisma.package.create({ data: input });
  await recordAudit({ actorType: 'ADMIN', actorId, action: 'package.create', resourceType: 'Package', resourceId: created.id, afterState: created });
  return created;
}

export async function updatePackage(id: string, input: Partial<PackageInput>, actorId: string) {
  validate(input);
  const before = await getPackage(id);
  const updated = await prisma.package.update({ where: { id }, data: input });
  await recordAudit({
    actorType: 'ADMIN', actorId, action: 'package.update',
    resourceType: 'Package', resourceId: id, beforeState: before, afterState: updated,
  });
  return updated;
}

export async function deletePackage(id: string, actorId: string) {
  const before = await getPackage(id);
  if (before._count.subscriptions > 0) {
    const retired = await prisma.package.update({ where: { id }, data: { status: 'RETIRED' } });
    await recordAudit({ actorType: 'ADMIN', actorId, action: 'package.retire', resourceType: 'Package', resourceId: id, beforeState: before, afterState: retired });
    return { retired: true };
  }
  await prisma.package.delete({ where: { id } });
  await recordAudit({ actorType: 'ADMIN', actorId, action: 'package.delete', resourceType: 'Package', resourceId: id, beforeState: before });
  return { deleted: true };
}
