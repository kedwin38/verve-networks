import { NextResponse } from 'next/server';
import { handler } from '@/infrastructure/http';
import { handleCallback } from '@/modules/payments/service';
import { logger } from '@/infrastructure/logger';
import { maskIp } from '@isp-os/crypto';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * M-Pesa Daraja STK callback (spec §14, §84).
 * ALWAYS 200 to Safaricom — internal failures leave the payment PENDING and
 * the reconcile sweep resolves it via the Query API.
 */
export const POST = handler('payments.callback', async (req) => {
  let body: unknown = null;
  try { body = await req.json(); } catch { body = null; }
  const result = await handleCallback(body);
  logger.info('mpesa callback processed', { outcome: result.outcome, ip: maskIp(req.headers.get('x-forwarded-for') ?? '') });
  return NextResponse.json({ ResultCode: 0, ResultDesc: 'Accepted' }, { status: 200 });
});
