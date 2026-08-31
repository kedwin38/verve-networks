import { z } from 'zod';
import { handler, ok, parseBody, clientIp } from '@/infrastructure/http';
import { enforceRateLimit } from '@/infrastructure/rate-limit';
import { registerCustomer, issueCustomerSession } from '@/modules/auth/service';
import { recordAudit } from '@/modules/audit/service';

const schema = z.object({
  phone: z.string().min(9).max(15),
  password: z.string().min(8).max(128),
  email: z.string().email().optional(),
});

export const POST = handler('auth.register', async (req) => {
  await enforceRateLimit('auth', clientIp(req), 10, 60);
  const body = await parseBody(req, schema);
  const customer = await registerCustomer(body);
  await issueCustomerSession(customer.id, customer.phone);
  await recordAudit({
    actorType: 'CUSTOMER', actorId: customer.id, action: 'auth.register',
    resourceType: 'Customer', resourceId: customer.id, sourceIp: clientIp(req),
  });
  return ok({ id: customer.id, customerNumber: customer.customerNumber, phone: customer.phone });
});
