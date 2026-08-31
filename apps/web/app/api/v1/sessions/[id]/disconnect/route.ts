import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { disconnectSession } from '@/modules/sessions/service';

type Params = { params: Promise<{ id: string }> };
export const dynamic = 'force-dynamic';

export const POST = handler('sessions.disconnect', async (req, { params }: Params) => {
  const admin = await requirePermissionOrThrow('session.disconnect');
  const { id } = await params;
  const body = await parseBody(req, z.object({ reason: z.string().max(200).optional() })).catch(() => ({ reason: undefined }));
  return ok(await disconnectSession(id, admin.sub, body.reason ?? 'admin-disconnect'));
});
