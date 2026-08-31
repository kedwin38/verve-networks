/** Network policy templates — what the network should DO (spec §11, §25). */
import { NotFoundError, ValidationError } from '@isp-os/contracts';
import { prisma } from '@/infrastructure/db';
import { recordAudit } from '@/modules/audit/service';

export interface PolicyInput {
  name: string;
  description?: string;
  downstreamKbps: number;
  upstreamKbps: number;
  burstDownstreamKbps?: number;
  burstUpstreamKbps?: number;
  burstSeconds?: number;
  qosPriority?: number;
  dataAllowanceMB?: number | null;
  postFupDownstreamKbps?: number;
  postFupUpstreamKbps?: number;
  fupWarnPcts?: number[];
  fupResetPolicy?: string;
  expiryBehaviour?: string;
  graceMinutes?: number;
  vlanId?: number;
  dnsServers?: string[];
  labels?: Record<string, string>;
}

function validate(p: Partial<PolicyInput>) {
  if (p.downstreamKbps !== undefined && (p.downstreamKbps < 0 || p.downstreamKbps > 10_000_000)) {
    throw new ValidationError('downstreamKbps out of range');
  }
  if (p.upstreamKbps !== undefined && (p.upstreamKbps < 0 || p.upstreamKbps > 10_000_000)) {
    throw new ValidationError('upstreamKbps out of range');
  }
}

export async function listPolicies(includeInactive = true) {
  return prisma.networkPolicy.findMany({
    where: includeInactive ? {} : { isActive: true },
    orderBy: { name: 'asc' },
  });
}

export async function getPolicy(id: string) {
  const p = await prisma.networkPolicy.findUnique({ where: { id }, include: { packages: true, overrides: true } });
  if (!p) throw new NotFoundError('NetworkPolicy', id);
  return p;
}

export async function createPolicy(input: PolicyInput, actorId: string) {
  validate(input);
  const created = await prisma.networkPolicy.create({
    data: {
      ...input,
      dataAllowanceMB: input.dataAllowanceMB ?? null,
      fupWarnPcts: (input.fupWarnPcts ?? [80, 90]) as never,
      dnsServers: input.dnsServers as never,
      labels: input.labels as never,
    },
  });
  await recordAudit({
    actorType: 'ADMIN', actorId, action: 'policy.create',
    resourceType: 'NetworkPolicy', resourceId: created.id, afterState: created,
  });
  return created;
}

export async function updatePolicy(id: string, input: Partial<PolicyInput>, actorId: string) {
  validate(input);
  const before = await getPolicy(id);
  const updated = await prisma.networkPolicy.update({
    where: { id },
    data: {
      ...input,
      version: before.version + 1,           // version bump → policy-change propagation
      fupWarnPcts: input.fupWarnPcts as never,
      dnsServers: input.dnsServers as never,
      labels: input.labels as never,
    },
  });
  await recordAudit({
    actorType: 'ADMIN', actorId, action: 'policy.update',
    resourceType: 'NetworkPolicy', resourceId: id,
    beforeState: before, afterState: updated,
  });
  return updated;
}

export async function deletePolicy(id: string, actorId: string) {
  const before = await getPolicy(id);
  const inUse = await prisma.package.count({ where: { policyId: id } });
  if (inUse > 0) {
    // Soft-retire — packages still reference it
    await prisma.networkPolicy.update({ where: { id }, data: { isActive: false } });
    await recordAudit({ actorType: 'ADMIN', actorId, action: 'policy.retire', resourceType: 'NetworkPolicy', resourceId: id, beforeState: before });
    return { retired: true };
  }
  await prisma.networkPolicy.delete({ where: { id } });
  await recordAudit({ actorType: 'ADMIN', actorId, action: 'policy.delete', resourceType: 'NetworkPolicy', resourceId: id, beforeState: before });
  return { deleted: true };
}
