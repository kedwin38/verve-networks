import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { refundPayment, devCompletePayment } from '@/modules/payments/service';

type Params = { params: Promise<{ id: string; action: string }> };
export const dynamic = 'force-dynamic';

const bodySchema = z.object({ reason: z.string().max(500).optional() });

export const POST = handler('payments.action', async (req, { params }: Params) => {
  const { id, action } = await params;
  switch (action) {
    case 'refund': {
      const admin = await requirePermissionOrThrow('payment.refund');
      const body = await parseBody(req, bodySchema).catch(() => ({ reason: undefined }));
      await refundPayment(id, admin.sub, body.reason ?? 'admin refund');
      return ok({ refunded: true });
    }
    case 'dev-complete': {
      // Mock/dev helper: simulate a successful Safaricom callback end-to-end.
      const r = await devCompletePayment(id);
      return ok(r);
    }
    default:
      return ok({ error: `Unknown action ${action}` }, { status: 404 });
  }
});
