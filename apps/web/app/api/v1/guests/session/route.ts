import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { enforceRateLimit } from '@/infrastructure/rate-limit';
import { clientIp } from '@/infrastructure/http';
import { createGuestSession } from '@/modules/guests/service';

const schema = z.object({
  phone: z.string().optional(),
  macAddress: z.string().regex(/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/).optional(),
  ipAddress: z.string().ip().optional(),
  routerId: z.string().uuid().optional(),
});

export const POST = handler('guests.session', async (req) => {
  await enforceRateLimit('guest', clientIp(req), 20, 60);
  const body = await parseBody(req, schema);
  const guest = await createGuestSession(body);
  return ok({ customerId: guest!.id, guestSession: guest!.guestSession }, { status: 201 });
});
