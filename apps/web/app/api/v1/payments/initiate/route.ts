import { z } from 'zod';
import { handler, ok, parseBody, clientIp } from '@/infrastructure/http';
import { enforceRateLimit } from '@/infrastructure/rate-limit';
import { getCustomerSession } from '@/modules/auth/service';
import { initiatePayment } from '@/modules/payments/service';

const schema = z.object({
  phone: z.string().min(9).max(15),
  packageId: z.string().uuid(),
  macAddress: z.string().regex(/^([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$/).optional(),
  idempotencyKey: z.string().uuid().optional(),
});

export const POST = handler('payments.initiate', async (req) => {
  await enforceRateLimit('payment', clientIp(req), 5, 60);
  const body = await parseBody(req, schema);
  const session = await getCustomerSession();       // optional — guests can pay
  const r = await initiatePayment({
    customerId: session?.sub ?? null,
    phone: body.phone, packageId: body.packageId,
    macAddress: body.macAddress, idempotencyKey: body.idempotencyKey,
  });
  return ok({
    paymentId: r.payment.id,
    status: r.payment.status,
    checkoutRequestId: r.payment.attempts[0]?.providerRef ?? null,
    message: 'STK Push sent. Enter your M-Pesa PIN to complete payment.',
  }, { correlationId: r.correlationId });
});
