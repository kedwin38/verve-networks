/**
 * Payment service (spec §13–15, §44, §62, §65, §81, §84):
 * initiate → provider STK; callback → parse + Query-API verify + idempotent
 * activation transaction; reconcile → resolve stale STK; refund workflow.
 */
import { randomUUID } from 'node:crypto';
import {
  ConflictError, EVENT_TYPES, NotFoundError, ProviderError, ValidationError,
} from '@isp-os/contracts';
import type { PaymentStatus } from '@isp-os/contracts';
import { assertTransition, PAYMENT_TRANSITIONS } from '@isp-os/contracts';
import { assertDarajaAmount, normalizePhone, parseStkCallback, verifyCallbackAgainstAttempt } from '@isp-os/domain';
import { openJson, sealJson } from '@isp-os/crypto';
import type { ProviderSettings } from './provider';
import { MpesaDarajaProvider, MockProvider } from './provider';
import type { PaymentProvider } from './provider';
import { prisma } from '@/infrastructure/db';
import { logger } from '@/infrastructure/logger';
import { keyring } from '@/infrastructure/keyring';
import { env } from '@/infrastructure/config';
import { getSetting } from '@/modules/settings/service';
import { recordAudit } from '@/modules/audit/service';
import { enqueueEvent, drainOutboxAsync } from '@/modules/events/outbox';
import { newCorrelationId } from '@/infrastructure/http';
import { activateFromPayment } from '@/modules/subscriptions/service';

/** Resolve active provider from admin config (encrypted) with env fallback. */
export async function resolveProvider(): Promise<PaymentProvider> {
  const defaultKey = await getSetting<string>('payments.defaultProvider', 'mpesa');
  const cfg = await prisma.paymentProviderConfig.findFirst({
    where: { provider: defaultKey, isActive: true },
  });
  const mode = (cfg?.environment ?? process.env.MPESA_ENV ?? 'mock') as 'sandbox' | 'production' | 'mock';
  if (mode === 'mock') return new MockProvider();

  let settings: ProviderSettings;
  if (cfg) {
    settings = openJson<ProviderSettings>(keyring(), cfg.settingsEnc);
  } else {
    settings = {
      consumerKey: process.env.MPESA_CONSUMER_KEY || '',
      consumerSecret: process.env.MPESA_CONSUMER_SECRET || '',
      shortcode: process.env.MPESA_SHORTCODE || '',
      passkey: process.env.MPESA_PASSKEY || '',
    };
    if (!settings.consumerKey || !settings.consumerSecret) {
      logger.warn('MPESA credentials missing — falling back to mock provider');
      return new MockProvider();
    }
  }
  const provider = new MpesaDarajaProvider(settings, mode as 'sandbox' | 'production');
  // attach config for callbackUrl/queryVerify
  (provider as any).__cfg = cfg ?? null;
  return provider;
}

// ── initiate ──────────────────────────────────────────────────────────────────
export async function initiatePayment(input: {
  customerId?: string | null; phone: string; packageId: string; macAddress?: string;
  idempotencyKey?: string;
}) {
  const phone = normalizePhone(input.phone);
  const correlationId = newCorrelationId();
  const idempotencyKey = input.idempotencyKey ?? randomUUID();

  const pkg = await prisma.package.findUnique({ where: { id: input.packageId } });
  if (!pkg || pkg.status !== 'ACTIVE') throw new NotFoundError('Active Package', input.packageId);
  assertDarajaAmount(pkg.priceKes);

  // Idempotency barrier (spec §5.4): same key → same payment
  const existing = await prisma.payment.findUnique({ where: { idempotencyKey }, include: { attempts: true } });
  if (existing) return { payment: existing, correlationId, deduped: true };

  const provider = await resolveProvider();
  const cfg = (provider as any).__cfg as { callbackUrl?: string } | null;
  const callbackUrl = cfg?.callbackUrl ?? process.env.MPESA_CALLBACK_URL ?? `${env.BASE_URL}/api/v1/payments/callback`;

  const payment = await prisma.payment.create({
    data: {
      customerId: input.customerId ?? null,
      provider: provider.key === 'mock' && (await getSetting('payments.defaultProvider', 'mpesa')) === 'mpesa' ? 'mpesa' : provider.key,
      amountKes: pkg.priceKes,
      status: 'PENDING',
      idempotencyKey,
      packageId: pkg.id,
      metadata: { macAddress: input.macAddress, packageName: pkg.name, phone } as never,
    },
  });
  await enqueueEvent(prisma, {
    eventType: EVENT_TYPES.PAYMENT_INITIATED, aggregateType: 'payment', aggregateId: payment.id,
    correlationId, payload: { paymentId: payment.id, amountKes: pkg.priceKes, packageId: pkg.id }, source: 'payments',
  });

  const init = await provider.initiate({
    phone, amountKes: pkg.priceKes,
    accountReference: idempotencyKey,
    description: `ISP OS ${pkg.name}`,
    callbackUrl,
  });

  if (!init.accepted || !init.providerRef) {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'FAILED', metadata: { ...(payment.metadata as object), initiateError: init.raw } as never },
    });
    throw new ProviderError('Payment initiation rejected by provider', init.raw);
  }

  const attempt = await prisma.paymentAttempt.create({
    data: {
      paymentId: payment.id, provider: payment.provider,
      providerRef: init.providerRef,
      amountKes: pkg.priceKes, resultDesc: 'STK sent',
    },
  });
  drainOutboxAsync();
  return {
    payment: await prisma.payment.findUniqueOrThrow({ where: { id: payment.id }, include: { attempts: true } }),
    attempt, correlationId, deduped: false,
  };
}

// ── callback (Safaricom → us) ────────────────────────────────────────────────
/**
 * Process an STK callback. ALWAYS returns 200 to the provider (spec: stop
 * retries); internal failures leave the payment PENDING for reconciliation.
 */
export async function handleCallback(rawBody: unknown): Promise<{ acknowledged: true; outcome: string }> {
  const parsed = parseStkCallback(rawBody);
  if (!parsed) return { acknowledged: true, outcome: 'MALFORMED_IGNORED' };

  const attempt = await prisma.paymentAttempt.findUnique({
    where: { provider_providerRef: { provider: 'mpesa', providerRef: parsed.checkoutRequestId } },
    include: { payment: true },
  });
  if (!attempt) {
    logger.warn('callback for unknown CheckoutRequestID', { checkoutRequestId: parsed.checkoutRequestId });
    return { acknowledged: true, outcome: 'UNKNOWN_REF_IGNORED' };
  }

  const check = verifyCallbackAgainstAttempt(parsed, {
    providerRef: attempt.providerRef, amountKes: attempt.amountKes,
    receipt: attempt.receipt, verified: attempt.verified,
  }, attempt.payment.amountKes);
  if (!check.ok) {
    await prisma.paymentAttempt.update({
      where: { id: attempt.id },
      data: {
        resultCode: String(parsed.resultCode), resultDesc: `REJECTED:${check.reason}`,
        rawCallback: parsed as never,
      },
    });
    logger.error('callback verification failed', { reason: check.reason, paymentId: attempt.paymentId });
    return { acknowledged: true, outcome: `REJECTED_${check.reason}` };
  }
  if (check.reason === 'ALREADY_PROCESSED') return { acknowledged: true, outcome: 'DUPLICATE_IGNORED' };

  // Failure callback — final
  if (parsed.resultCode !== 0) {
    await prisma.$transaction(async (tx) => {
      await tx.paymentAttempt.update({
        where: { id: attempt.id },
        data: { resultCode: String(parsed.resultCode), resultDesc: parsed.resultDesc, verified: true, rawCallback: parsed as never },
      });
      await tx.payment.update({ where: { id: attempt.paymentId }, data: { status: 'FAILED' } });
      await enqueueEvent(tx, {
        eventType: EVENT_TYPES.PAYMENT_FAILED, aggregateType: 'payment', aggregateId: attempt.paymentId,
        correlationId: newCorrelationId(),
        payload: { paymentId: attempt.paymentId, resultCode: parsed.resultCode, resultDesc: parsed.resultDesc },
        source: 'payments',
      });
    });
    drainOutboxAsync();
    return { acknowledged: true, outcome: 'MARKED_FAILED' };
  }

  // Success callback — verify via Query API before trusting (spec §84)
  const provider = await resolveProvider();
  const cfg = (provider as any).__cfg as { queryVerify?: boolean } | null;
  const shouldVerify = cfg?.queryVerify ?? process.env.MPESA_QUERY_VERIFY !== 'false';
  if (shouldVerify) {
    try {
      const v = await provider.verify({ providerRef: parsed.checkoutRequestId, expectedAmountKes: attempt.payment.amountKes });
      if (!v.confirmed) {
        logger.error('Query API did not confirm callback — leaving PENDING for reconcile', {
          paymentId: attempt.paymentId, resultCode: v.resultCode,
        });
        return { acknowledged: true, outcome: 'QUERY_UNCONFIRMED_PENDING' };
      }
    } catch (err) {
      logger.error('Query API errored — leaving PENDING for reconcile', { error: (err as Error).message });
      return { acknowledged: true, outcome: 'QUERY_ERROR_PENDING' };
    }
  }

  await confirmPaymentSuccess(attempt.paymentId, {
    providerRef: parsed.checkoutRequestId, receipt: parsed.receipt!,
    resultCode: '0', resultDesc: parsed.resultDesc,
  });
  return { acknowledged: true, outcome: 'CONFIRMED' };
}

/** The single place a payment becomes SUCCESS + activates service (spec §65). */
export async function confirmPaymentSuccess(
  paymentId: string,
  evidence: { providerRef: string; receipt: string; resultCode: string; resultDesc: string },
) {
  const correlationId = newCorrelationId();
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) throw new NotFoundError('Payment', paymentId);
  if (payment.status === 'SUCCESS') return payment;                 // idempotent

  await prisma.$transaction(async (tx) => {
    await tx.paymentAttempt.updateMany({
      where: { paymentId, providerRef: evidence.providerRef },
      data: { receipt: evidence.receipt, resultCode: evidence.resultCode, resultDesc: evidence.resultDesc, verified: true },
    });
    await tx.payment.update({
      where: { id: paymentId },
      data: { status: 'SUCCESS', completedAt: new Date() },
    });
    await enqueueEvent(tx, {
      eventType: EVENT_TYPES.PAYMENT_CONFIRMED, aggregateType: 'payment', aggregateId: paymentId,
      correlationId, payload: {
        paymentId, amountKes: payment.amountKes, customerId: payment.customerId,
        packageId: payment.packageId, receipt: evidence.receipt,
      },
      source: 'payments',
    });
  });

  // Activation in the same logical step (subscription + FUP + provision event)
  await activateFromPayment(paymentId, correlationId);
  await recordAudit({
    actorType: 'PROVIDER', action: 'payment.confirmed', resourceType: 'Payment',
    resourceId: paymentId, correlationId, afterState: { status: 'SUCCESS', receipt: evidence.receipt },
  });
  drainOutboxAsync();
  return prisma.payment.findUnique({ where: { id: paymentId } });
}

// ── reconcile stale STK pushes (cron) ────────────────────────────────────────
export async function reconcileStalePayments(olderThanMin = 5, limit = 50) {
  const cutoff = new Date(Date.now() - olderThanMin * 60_000);
  const stale = await prisma.payment.findMany({
    where: { status: 'PENDING', createdAt: { lt: cutoff } },
    include: { attempts: true }, take: limit,
  });
  let resolved = 0;
  const provider = await resolveProvider();
  for (const p of stale) {
    const attempt = p.attempts.find((a) => a.providerRef);
    if (!attempt?.providerRef) {
      await prisma.payment.update({ where: { id: p.id }, data: { status: 'FAILED' } });
      resolved++;
      continue;
    }
    try {
      const v = await provider.verify({ providerRef: attempt.providerRef, expectedAmountKes: p.amountKes });
      if (v.confirmed) {
        // Paid but callback lost → complete from query (receipt unknown → use ref)
        await confirmPaymentSuccess(p.id, {
          providerRef: attempt.providerRef, receipt: `QRY-${attempt.providerRef.slice(-8)}`,
          resultCode: '0', resultDesc: 'confirmed via STK query (reconcile)',
        });
        resolved++;
      } else if (v.resultCode !== null && v.resultCode !== 1032 && v.resultCode !== 0) {
        // 1032 = cancelled by user (still pending window); other codes terminal
        await prisma.payment.update({ where: { id: p.id }, data: { status: 'FAILED' } });
        await prisma.paymentAttempt.update({
          where: { id: attempt.id },
          data: { resultCode: String(v.resultCode), resultDesc: 'reconcile: terminal result' },
        });
        resolved++;
      }
    } catch (err) {
      logger.warn('reconcile verify failed', { paymentId: p.id, error: (err as Error).message });
    }
  }
  return { scanned: stale.length, resolved };
}

// ── refund / admin ───────────────────────────────────────────────────────────
export async function refundPayment(paymentId: string, actorId: string, reason: string) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: { subscription: true } });
  if (!payment) throw new NotFoundError('Payment', paymentId);
  if (payment.status !== 'SUCCESS') throw new ConflictError('Only SUCCESS payments can be refunded');
  assertTransition(PAYMENT_TRANSITIONS, 'Payment', payment.status, 'REFUNDED');

  await prisma.$transaction(async (tx) => {
    await tx.payment.update({ where: { id: paymentId }, data: { status: 'REFUNDED' } });
    if (payment.subscription) {
      await tx.subscription.update({
        where: { id: payment.subscription.id },
        data: { status: 'CANCELLED', provisionStatus: 'REQUESTED' },
      });
    }
    await enqueueEvent(tx, {
      eventType: EVENT_TYPES.PAYMENT_REFUNDED, aggregateType: 'payment', aggregateId: paymentId,
      correlationId: newCorrelationId(),
      payload: { paymentId, reason, customerId: payment.customerId }, source: 'payments',
    });
  });
  await recordAudit({
    actorType: 'ADMIN', actorId, action: 'payment.refund', resourceType: 'Payment',
    resourceId: paymentId, beforeState: { status: 'SUCCESS' }, afterState: { status: 'REFUNDED', reason },
  });
  drainOutboxAsync();
}

// ── dev helper: simulate a successful callback in mock mode ──────────────────
export async function devCompletePayment(paymentId: string) {
  if (env.isProd) throw new ConflictError('devComplete unavailable in production');
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: { attempts: true } });
  if (!payment) throw new NotFoundError('Payment', paymentId);
  const attempt = payment.attempts.find((a) => a.providerRef);
  if (!attempt?.providerRef) throw new ConflictError('No STK attempt to complete');
  return handleCallback({
    Body: {
      stkCallback: {
        MerchantRequestID: 'mock-mr', CheckoutRequestID: attempt.providerRef,
        ResultCode: 0, ResultDesc: 'The service request is processed successfully.',
        CallbackMetadata: {
          Item: [
            { Name: 'Amount', Value: payment.amountKes },
            { Name: 'MpesaReceiptNumber', Value: `DEV${Date.now().toString().slice(-8)}` },
            { Name: 'PhoneNumber', Value: Number((payment.metadata as any)?.phone ?? 254700000000) },
          ],
        },
      },
    },
  });
}

// ── queries ───────────────────────────────────────────────────────────────────
export async function getPayment(id: string) {
  const p = await prisma.payment.findUnique({
    where: { id }, include: { attempts: true, customer: true, subscription: true },
  });
  if (!p) throw new NotFoundError('Payment', id);
  return p;
}

export async function listPayments(opts: {
  customerId?: string; status?: string; search?: string; page?: number; limit?: number;
} = {}) {
  const page = Math.max(1, opts.page ?? 1);
  const limit = Math.min(100, opts.limit ?? 25);
  const where: Record<string, unknown> = {};
  if (opts.customerId) where.customerId = opts.customerId;
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  if (opts.search) {
    where.OR = [
      { idempotencyKey: { contains: opts.search, mode: 'insensitive' } },
      { phone: undefined },
      { customer: { phone: { contains: opts.search } } },
      { attempts: { some: { receipt: { contains: opts.search, mode: 'insensitive' } } } },
    ];
  }
  const [rows, total] = await Promise.all([
    prisma.payment.findMany({
      where, orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit, take: limit,
      include: { customer: { select: { customerNumber: true, phone: true } }, attempts: { take: 1, orderBy: { createdAt: 'desc' } } },
    }),
    prisma.payment.count({ where }),
  ]);
  return { rows, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

// ── admin config management ──────────────────────────────────────────────────
export async function getProviderConfig(provider = 'mpesa') {
  const cfg = await prisma.paymentProviderConfig.findUnique({ where: { provider } });
  if (!cfg) return null;
  const s = openJson<ProviderSettings>(keyring(), cfg.settingsEnc);
  return {
    provider: cfg.provider, displayName: cfg.displayName, environment: cfg.environment,
    callbackUrl: cfg.callbackUrl, queryVerify: cfg.queryVerify,
    masked: {
      consumerKey: mask(s.consumerKey), consumerSecret: mask(s.consumerSecret),
      shortcode: s.shortcode, passkey: mask(s.passkey),
    },
    isActive: cfg.isActive, updatedAt: cfg.updatedAt,
  };
}

export async function updateProviderConfig(input: {
  provider?: string; environment?: string; consumerKey?: string; consumerSecret?: string;
  shortcode?: string; passkey?: string; callbackUrl?: string | null; queryVerify?: boolean;
}, actorId: string) {
  const provider = input.provider ?? 'mpesa';
  const existing = await prisma.paymentProviderConfig.findUnique({ where: { provider } });
  const current = existing
    ? openJson<ProviderSettings>(keyring(), existing.settingsEnc)
    : { consumerKey: '', consumerSecret: '', shortcode: '', passkey: '' };
  const next: ProviderSettings = {
    consumerKey: input.consumerKey ?? current.consumerKey,
    consumerSecret: input.consumerSecret ?? current.consumerSecret,
    shortcode: input.shortcode ?? current.shortcode,
    passkey: input.passkey ?? current.passkey,
  };
  const saved = await prisma.paymentProviderConfig.upsert({
    where: { provider },
    update: {
      environment: (input.environment as 'sandbox' | 'production' | 'mock') ?? undefined,
      settingsEnc: sealJson(keyring(), next),
      callbackUrl: input.callbackUrl ?? undefined,
      queryVerify: input.queryVerify ?? undefined,
      updatedBy: actorId,
    },
    create: {
      provider, displayName: 'M-Pesa (Daraja)',
      environment: (input.environment as 'sandbox' | 'production' | 'mock') ?? 'sandbox',
      settingsEnc: sealJson(keyring(), next),
      callbackUrl: input.callbackUrl ?? undefined,
      queryVerify: input.queryVerify ?? true,
      updatedBy: actorId,
    },
  });
  await recordAudit({
    actorType: 'ADMIN', actorId, action: 'payment.config.update', resourceType: 'PaymentProviderConfig',
    resourceId: provider, afterState: { environment: saved.environment, queryVerify: saved.queryVerify, updatedKeys: Object.keys(input).filter((k) => k !== 'provider') },
  });
  return { provider: saved.provider, environment: saved.environment, updated: true };
}

const mask = (s: string) => (s ? `${s.slice(0, 4)}••••${s.slice(-2)}` : '');

export type { PaymentStatus };
