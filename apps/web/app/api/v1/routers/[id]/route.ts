import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { getRouter, updateRouter, deleteRouter } from '@/modules/routers/service';

type Params = { params: Promise<{ id: string }> };
export const dynamic = 'force-dynamic';

export const GET = handler('routers.get', async (_req, { params }: Params) => {
  await requirePermissionOrThrow('router.read');
  const { id } = await params;
  return ok(await getRouter(id));
});

const patchSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  vendor: z.string().optional(),
  model: z.string().optional(),
  address: z.string().optional(),
  apiPort: z.number().int().optional(),
  adapterType: z.string().optional(),
  siteId: z.string().uuid().nullable().optional(),
  configuration: z.record(z.unknown()).optional(),
  credentials: z.object({ username: z.string(), password: z.string().min(1) }).optional(),
});

export const PATCH = handler('routers.update', async (req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('router.manage');
  const { id } = await params;
  return ok(await updateRouter(id, await parseBody(req, patchSchema), admin.sub));
});

export const DELETE = handler('routers.delete', async (_req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('router.manage');
  const { id } = await params;
  return ok(await deleteRouter(id, admin.sub));
});
