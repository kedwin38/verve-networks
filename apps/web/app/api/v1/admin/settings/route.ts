/** System settings CRUD — the everything-configurable surface (core directive). */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { getSettings, setSetting } from '@/modules/settings/service';
import { recordAudit } from '@/modules/audit/service';

export const dynamic = 'force-dynamic';

export const GET = handler('admin.settings.get', async () => {
  await requirePermissionOrThrow('settings.read');
  return ok(await getSettings());
});

const schema = z.object({ entries: z.array(z.object({ key: z.string().min(1), value: z.unknown() })).min(1).max(100) });

export const PUT = handler('admin.settings.put', async (req) => {
  const admin = await requirePermissionOrThrow('settings.write');
  const body = await parseBody(req, schema);
  for (const e of body.entries) {
    await setSetting(e.key, e.value, admin.sub);
  }
  await recordAudit({
    actorType: 'ADMIN', actorId: admin.sub, action: 'settings.update',
    resourceType: 'SystemSetting', resourceId: 'batch',
    afterState: { keys: body.entries.map((e) => e.key) },
  });
  return ok(await getSettings());
});
