import { z } from 'zod';
import { handler, ok, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listSessions } from '@/modules/sessions/service';

export const dynamic = 'force-dynamic';

export const GET = handler('sessions.list', async (req) => {
  await requirePermissionOrThrow('session.read');
  const q = parseQuery(req, z.object({
    status: z.string().optional(), routerId: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  }));
  return ok(await listSessions(q));
});
