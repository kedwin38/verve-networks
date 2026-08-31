/** AAA endpoints for enforcement points (captive portal / NAS / agent). */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { enforceRateLimit } from '@/infrastructure/rate-limit';
import { clientIp } from '@/infrastructure/http';
import { authenticate } from '@/modules/aaa/service';

const schema = z.object({
  phone: z.string().optional(),
  password: z.string().optional(),
  macAddress: z.string().regex(/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/).optional(),
});

export const POST = handler('aaa.authenticate', async (req) => {
  await enforceRateLimit('aaa', clientIp(req), 30, 60);
  const body = await parseBody(req, schema);
  return ok(await authenticate(body));
});
