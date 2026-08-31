import { z } from 'zod';
import { handler, ok, parseQuery } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { queryAudit, verifyAuditChain } from '@/modules/audit/service';

export const dynamic = 'force-dynamic';

export const GET = handler('audit.query', async (req) => {
  await requirePermissionOrThrow('audit.read');
  const url = new URL(req.url);
  if (url.searchParams.get('verify') === 'true') {
    return ok(await verifyAuditChain());
  }
  const q = parseQuery(req, z.object({
    resourceType: z.string().optional(),
    resourceId: z.string().optional(),
    actorType: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  }));
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  return ok(await queryAudit({
    ...q,
    from: from ? new Date(from) : undefined,
    to: to ? new Date(to) : undefined,
  }));
});
