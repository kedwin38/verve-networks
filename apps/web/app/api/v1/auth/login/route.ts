import { z } from 'zod';
import { handler, ok, parseBody, clientIp } from '@/infrastructure/http';
import { enforceRateLimit } from '@/infrastructure/rate-limit';
import { loginCustomer, issueCustomerSession } from '@/modules/auth/service';
import { recordAudit } from '@/modules/audit/service';

const schema = z.object({ phone: z.string().min(9), password: z.string().min(1) });

export const POST = handler('auth.login', async (req) => {
  await enforceRateLimit('auth', clientIp(req), 10, 60);
  const body = await parseBody(req, schema);
  const customer = await loginCustomer(body);
  await issueCustomerSession(customer.id, customer.phone);
  await recordAudit({
    actorType: 'CUSTOMER', actorId: customer.id, action: 'auth.login',
    resourceType: 'Customer', resourceId: customer.id, sourceIp: clientIp(req),
  });
  return ok({ id: customer.id, customerNumber: customer.customerNumber, phone: customer.phone });
});
