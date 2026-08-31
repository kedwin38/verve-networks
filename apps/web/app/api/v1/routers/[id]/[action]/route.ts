import { handler, ok } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { requestHealthCheck, requestSync } from '@/modules/routers/service';

type Params = { params: Promise<{ id: string; action: string }> };
export const dynamic = 'force-dynamic';

export const POST = handler('routers.action', async (_req, { params }: Params) => {
  const { id, action } = await params;
  switch (action) {
    case 'health-check': {
      const admin = await requirePermissionOrThrow('router.manage');
      return ok(await requestHealthCheck(id, admin.sub));
    }
    case 'sync': {
      const admin = await requirePermissionOrThrow('network.reconcile');
      return ok(await requestSync(id, admin.sub));
    }
    default:
      return ok({ error: `Unknown action ${action}` }, { status: 404 });
  }
});
