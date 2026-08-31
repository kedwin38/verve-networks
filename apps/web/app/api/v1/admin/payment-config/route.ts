/** Payment provider configuration (encrypted at field level, admin-editable). */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { getProviderConfig, updateProviderConfig } from '@/modules/payments/service';

export const dynamic = 'force-dynamic';

export const GET = handler('admin.paymentConfig.get', async () => {
  await requirePermissionOrThrow('payment.config');
  return ok(await getProviderConfig('mpesa'));
});

const schema = z.object({
  provider: z.string().optional(),
  environment: z.enum(['sandbox', 'production', 'mock']).optional(),
  consumerKey: z.string().optional(),
  consumerSecret: z.string().optional(),
  shortcode: z.string().optional(),
  passkey: z.string().optional(),
  callbackUrl: z.string().url().nullable().optional(),
  queryVerify: z.boolean().optional(),
});

export const PUT = handler('admin.paymentConfig.put', async (req) => {
  const admin = await requirePermissionOrThrow('payment.config');
  const body = await parseBody(req, schema);
  return ok(await updateProviderConfig(body, admin.sub));
});
