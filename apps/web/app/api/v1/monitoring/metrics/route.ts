import { handler } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { prometheusMetrics } from '@/modules/monitoring/service';

export const dynamic = 'force-dynamic';

export const GET = handler('monitoring.metrics', async (req) => {
  // Metrics endpoint is scrape-friendly: bearer token OR admin session
  const auth = req.headers.get('authorization');
  if (!auth?.startsWith('Bearer metrics-')) {
    await requirePermissionOrThrow('monitoring.read');
  }
  const metrics = await prometheusMetrics();
  return new Response(metrics, {
    status: 200,
    headers: { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' },
  });
});
