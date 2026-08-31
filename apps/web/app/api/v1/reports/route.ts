import { z } from 'zod';
import { handler, ok, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { revenueSummary, usageAnalytics } from '@/modules/billing/reports';

export const dynamic = 'force-dynamic';

export const GET = handler('reports.get', async (req) => {
  await requirePermissionOrThrow('report.read');
  const q = parseQuery(req, z.object({ days: z.coerce.number().int().min(1).max(365).optional() }));
  const [revenue, usage] = await Promise.all([
    revenueSummary(q.days ?? 30), usageAnalytics(q.days ?? 30),
  ]);
  return ok({ revenue, usage });
});
