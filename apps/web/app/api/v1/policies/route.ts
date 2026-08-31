import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { listPolicies, createPolicy } from '@/modules/policies/service';

export const dynamic = 'force-dynamic';

export const GET = handler('policies.list', async () => ok(await listPolicies()));

const schema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  downstreamKbps: z.number().int().min(0).max(10_000_000),
  upstreamKbps: z.number().int().min(0).max(10_000_000),
  burstDownstreamKbps: z.number().int().optional(),
  burstUpstreamKbps: z.number().int().optional(),
  burstSeconds: z.number().int().optional(),
  qosPriority: z.number().int().min(0).max(8).optional(),
  dataAllowanceMB: z.number().int().nullable().optional(),
  postFupDownstreamKbps: z.number().int().optional(),
  postFupUpstreamKbps: z.number().int().optional(),
  fupWarnPcts: z.array(z.number().int().min(1).max(100)).optional(),
  fupResetPolicy: z.enum(['NONE', 'DAILY', 'WEEKLY', 'MONTHLY', 'SUBSCRIPTION_PERIOD']).optional(),
  expiryBehaviour: z.enum(['DEACTIVATE', 'GRACE', 'RESTRICTED']).optional(),
  graceMinutes: z.number().int().optional(),
  vlanId: z.number().int().optional(),
  dnsServers: z.array(z.string().ip()).optional(),
  labels: z.record(z.string()).optional(),
});

export const POST = handler('policies.create', async (req) => {
  const admin = await requirePermissionOrThrow('policy.write');
  const body = await parseBody(req, schema);
  return ok(await createPolicy(body, admin.sub), { status: 201 });
});
