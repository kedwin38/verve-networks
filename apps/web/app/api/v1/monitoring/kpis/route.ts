import { handler, ok } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { nocKpis, systemHealth } from '@/modules/monitoring/service';
import { dashboardLiveTable } from '@/modules/billing/reports';

export const dynamic = 'force-dynamic';

export const GET = handler('monitoring.kpis', async () => {
  await requirePermissionOrThrow('monitoring.read');
  const [kpis, health, live] = await Promise.all([nocKpis(), systemHealth(), dashboardLiveTable(30)]);
  return ok({ kpis, health, live });
});
