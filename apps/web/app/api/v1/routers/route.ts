import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listRouters, createRouter, listAdapterTypes } from '@/modules/routers/service';

export const dynamic = 'force-dynamic';

export const GET = handler('routers.list', async () => {
  await requirePermissionOrThrow('router.read');
  return ok({ routers: await listRouters(), adapterTypes: listAdapterTypes() });
});

const schema = z.object({
  key: z.string().min(2).max(60).regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(100),
  vendor: z.string().min(1).max(50),
  model: z.string().max(100).optional(),
  address: z.string().min(3).max(255),
  apiPort: z.number().int().min(0).max(65535).optional(),
  adapterType: z.string().min(2).max(40),
  siteId: z.string().uuid().nullable().optional(),
  configuration: z.record(z.unknown()).optional(),
  credentials: z.object({ username: z.string().min(1), password: z.string().min(1) }).optional(),
});

export const POST = handler('routers.create', async (req) => {
  const admin = await requirePermissionOrThrow('router.manage');
  const body = await parseBody(req, schema);
  return ok(await createRouter(body, admin.sub), { status: 201 });
});
