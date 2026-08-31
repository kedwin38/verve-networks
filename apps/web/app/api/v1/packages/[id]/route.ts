import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { getPackage, updatePackage, deletePackage } from '@/modules/packages/service';

type Params = { params: Promise<{ id: string }> };

export const dynamic = 'force-dynamic';

export const GET = handler('packages.get', async (_req, { params }: Params) => {
  const { id } = await params;
  return ok(await getPackage(id));
});

const patchSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  priceKes: z.number().int().min(0).max(150000).optional(),
  durationDays: z.number().int().min(1).max(3650).optional(),
  serviceType: z.string().optional(),
  maxDevices: z.number().int().min(1).max(100).optional(),
  priority: z.number().int().min(1).max(10).optional(),
  policyId: z.string().uuid().nullable().optional(),
  sortOrder: z.number().int().optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'RETIRED']).optional(),
});

export const PATCH = handler('packages.update', async (req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('package.write');
  const { id } = await params;
  const body = await parseBody(req, patchSchema);
  return ok(await updatePackage(id, body, admin.sub));
});

export const DELETE = handler('packages.delete', async (_req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('package.write');
  const { id } = await params;
  return ok(await deletePackage(id, admin.sub));
});
