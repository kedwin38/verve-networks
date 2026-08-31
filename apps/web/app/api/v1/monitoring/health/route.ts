import { NextResponse } from 'next/server';
import { handler } from '@/infrastructure/http';
import { systemHealth } from '@/modules/monitoring/service';

export const dynamic = 'force-dynamic';

export const GET = handler('monitoring.health', async () => {
  const health = await systemHealth();
  return NextResponse.json(health, { status: health.overall === 'FAILED' ? 503 : 200 });
});
