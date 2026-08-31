/**
 * Notifications (spec §102): template-driven, multi-channel. Channels are
 * settings-configured webhooks (SMS gateway / email / WhatsApp) — swap
 * providers without code changes. DASHBOARD channel is in-app and always on.
 */
import { prisma } from '@/infrastructure/db';
import { logger } from '@/infrastructure/logger';
import { cache } from '@/infrastructure/redis';
import { getSetting } from '@/modules/settings/service';

export type TemplateKey =
  | 'payment.confirmed' | 'payment.failed' | 'subscription.expiring'
  | 'fup.warning' | 'fup.reached' | 'fup.reset' | 'admin.alert';

/** Render {{placeholders}} from a maps object. */
export function renderTemplate(tpl: string, vars: Record<string, string | number | undefined | null>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));
}

export async function queueNotification(input: {
  templateKey: TemplateKey | string; customerId?: string | null;
  channel?: string; vars: Record<string, string | number | undefined | null>;
  phone?: string | null; typeOverride?: string;   // e.g. dedupe keys like fup-warning:90
}) {
  const tpl = await prisma.notificationTemplate.findUnique({ where: { key: input.templateKey } });
  if (!tpl || !tpl.isActive) {
    logger.debug('no active template — notification skipped', { key: input.templateKey });
    return null;
  }
  const n = await prisma.notification.create({
    data: {
      customerId: input.customerId ?? null,
      type: input.typeOverride ?? input.templateKey,
      channel: input.channel ?? tpl.channel,
      subject: tpl.subject ? renderTemplate(tpl.subject, input.vars) : '',
      body: renderTemplate(tpl.body, input.vars),
      metadata: { phone: input.phone } as never,
    },
  });
  return n;
}

/** Dispatcher (consumer 'notification-dispatcher') — send with retries. */
export async function dispatchPending(limit = 25) {
  const pending = await prisma.notification.findMany({
    where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: limit,
    include: { customer: true },
  });
  let sent = 0, failed = 0;
  for (const n of pending) {
    try {
      await deliver(n);
      await prisma.notification.update({ where: { id: n.id }, data: { status: 'SENT', sentAt: new Date() } });
      sent++;
    } catch (err) {
      const attempts = ((n.metadata as any)?.attempts ?? 0) + 1;
      await prisma.notification.update({
        where: { id: n.id },
        data: {
          status: attempts >= 3 ? 'FAILED' : 'PENDING',
          error: (err as Error).message,
          metadata: { ...(n.metadata as object), attempts } as never,
        },
      });
      failed++;
    }
  }
  return { sent, failed, scanned: pending.length };
}

async function deliver(n: {
  id: string; channel: string; subject: string; body: string;
  customer: { phone: string } | null; metadata: unknown;
}) {
  const phone = (n.metadata as any)?.phone ?? n.customer?.phone;
  switch (n.channel) {
    case 'DASHBOARD':
      return;                              // in-app — already persisted
    case 'SMS': {
      const endpoint = await getSetting<string>('notifications.smsEndpoint', '');
      if (!endpoint) { logger.info('SMS (no gateway configured)', { to: phone, body: n.body }); return; }
      await postWebhook(endpoint, { to: phone, message: n.body });
      return;
    }
    case 'EMAIL': {
      const endpoint = await getSetting<string>('notifications.emailEndpoint', '');
      const to = await getSetting<string>('notifications.alertEmail', 'ops@isp.local');
      if (!endpoint) { logger.info('EMAIL (no gateway configured)', { to, subject: n.subject }); return; }
      await postWebhook(endpoint, { to, subject: n.subject, text: n.body });
      return;
    }
    case 'WHATSAPP': {
      const endpoint = await getSetting<string>('notifications.whatsappEndpoint', '');
      if (!endpoint) { logger.info('WHATSAPP (no gateway configured)', { to: phone, body: n.body }); return; }
      await postWebhook(endpoint, { to: phone, message: n.body });
      return;
    }
    case 'PUSH':
    default:
      logger.info('notification', { channel: n.channel, body: n.body });
  }
}

async function postWebhook(url: string, payload: Record<string, unknown>) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`gateway ${res.status}`);
}

export async function markTemplate(key: string, updates: { subject?: string; body?: string; isActive?: boolean }, actorId: string) {
  return prisma.notificationTemplate.update({
    where: { key },
    data: { ...updates, updatedBy: actorId },
  });
}

export async function listTemplates() {
  return prisma.notificationTemplate.findMany({ orderBy: { key: 'asc' } });
}

export async function listNotifications(opts: { customerId?: string; status?: string; limit?: number } = {}) {
  const where: Record<string, unknown> = {};
  if (opts.customerId) where.customerId = opts.customerId;
  if (opts.status && opts.status !== 'all') where.status = opts.status;
  return prisma.notification.findMany({
    where, orderBy: { createdAt: 'desc' }, take: Math.min(opts.limit ?? 50, 200),
  });
}
