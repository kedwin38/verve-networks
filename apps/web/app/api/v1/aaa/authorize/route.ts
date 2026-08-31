import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { authorize } from '@/modules/aaa/service';

const schema = z.object({
  customerId: z.string().uuid(),
  macAddress: z.string().optional(),
});

export const POST = handler('aaa.authorize', async (req) => {
  const body = await parseBody(req, schema);
  return ok(await authorize(body.customerId, body.macAddress));
});
