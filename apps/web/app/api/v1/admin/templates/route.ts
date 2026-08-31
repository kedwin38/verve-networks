/** Notification template management (core directive: configurable copy). */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listTemplates, markTemplate } from '@/modules/notifications/service';

export const dynamic = 'force-dynamic';

export const GET = handler('admin.templates.list', async () => {
  await requirePermissionOrThrow('settings.read');
  return ok(await listTemplates());
});

const schema = z.object({
  key: z.string().min(2),
  subject: z.string().max(200).optional(),
  body: z.string().min(1).max(2000),
  isActive: z.boolean().optional(),
});

export const PUT = handler('admin.templates.put', async (req) => {
  const admin = await requirePermissionOrThrow('settings.write');
  const body = await parseBody(req, schema);
  return ok(await markTemplate(body.key, body, admin.sub));
});
