import { z } from 'zod';
import { handler, ok, parseBody, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listPackages, createPackage } from '@/modules/packages/service';

export const dynamic = 'force-dynamic';

export const GET = handler('packages.list', async (req) => {
  const q = parseQuery(req, z.object({ activeOnly: z.string().optional() }));
  return ok(await listPackages({ activeOnly: q.activeOnly === 'true' }));
});

const createSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  priceKes: z.number().int().min(0).max(150000),
  durationDays: z.number().int().min(1).max(3650),
  serviceType: z.enum(['DATA_QUOTA', 'UNLIMITED', 'TIME', 'SPEED', 'HYBRID', 'VOUCHER']).optional(),
  maxDevices: z.number().int().min(1).max(100).optional(),
  priority: z.number().int().min(1).max(10).optional(),
  policyId: z.string().uuid().nullable().optional(),
  sortOrder: z.number().int().optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'RETIRED']).optional(),
});

export const POST = handler('packages.create', async (req) => {
  const admin = await requirePermissionOrThrow('package.write');
  const body = await parseBody(req, createSchema);
  return ok(await createPackage(body, admin.sub), { status: 201 });
});
