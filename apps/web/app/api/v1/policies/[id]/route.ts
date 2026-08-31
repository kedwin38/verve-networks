import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { getPolicy, updatePolicy, deletePolicy } from '@/modules/policies/service';

type Params = { params: Promise<{ id: string }> };
export const dynamic = 'force-dynamic';

export const GET = handler('policies.get', async (_req, { params }: Params) => {
  const { id } = await params;
  return ok(await getPolicy(id));
});

const patchSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  downstreamKbps: z.number().int().min(0).max(10_000_000).optional(),
  upstreamKbps: z.number().int().min(0).max(10_000_000).optional(),
  burstDownstreamKbps: z.number().int().optional(),
  burstUpstreamKbps: z.number().int().optional(),
  burstSeconds: z.number().int().optional(),
  qosPriority: z.number().int().min(0).max(8).optional(),
  dataAllowanceMB: z.number().int().nullable().optional(),
  postFupDownstreamKbps: z.number().int().optional(),
  postFupUpstreamKbps: z.number().int().optional(),
  fupWarnPcts: z.array(z.number().int()).optional(),
  fupResetPolicy: z.string().optional(),
  expiryBehaviour: z.string().optional(),
  graceMinutes: z.number().int().optional(),
  vlanId: z.number().int().optional(),
  isActive: z.boolean().optional(),
});

export const PATCH = handler('policies.update', async (req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('policy.write');
  const { id } = await params;
  return ok(await updatePolicy(id, await parseBody(req, patchSchema), admin.sub));
});

export const DELETE = handler('policies.delete', async (_req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('policy.write');
  const { id } = await params;
  return ok(await deletePolicy(id, admin.sub));
});
