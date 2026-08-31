/**
 * Consumer registration — the event-driven composition root (spec §5.3, §116).
 * Each consumer is idempotent (EventLog dedupe) and independently grouped.
 * Importing this module registers everything; route handlers import it once
 * via the scheduler/bootstrap.
 */
import { registerConsumer } from './dispatcher';
import type { DispatchedEvent } from './dispatcher';
import { prisma } from '@/infrastructure/db';
import { logger } from '@/infrastructure/logger';

// ── network-provisioner: converge desired state on provisioning-relevant events ──
registerConsumer({
  group: 'network-provisioner',
  topics: ['subscription.events', 'customer.events', 'fup.events'],
  async handle(event: DispatchedEvent) {
    const payload = event.payload as Record<string, string>;
    const subscriptionId = payload.subscriptionId;
    const needsProvision = ['SUBSCRIPTION_ACTIVATED', 'SUBSCRIPTION_RENEWED', 'SUBSCRIPTION_SUSPENDED',
      'SUBSCRIPTION_EXPIRED', 'SUBSCRIPTION_CANCELLED', 'CUSTOMER_SUSPENDED', 'FUP_THROTTLED', 'FUP_RESET'];
    if (!needsProvision.includes(event.eventType) || !subscriptionId) return;
    const { ensureDesiredState } = await import('@/modules/network/service');
    const r = await ensureDesiredState(subscriptionId, event.correlationId, event.eventId);
    logger.info('provisioner converged desired state', {
      subscriptionId, eventType: event.eventType, deferred: r.deferred, correlationId: event.correlationId,
    });
  },
});

// ── notification-dispatcher: queue + send customer/admin messages ────────────
registerConsumer({
  group: 'notification-dispatcher',
  topics: ['payment.events', 'subscription.events', 'fup.events', 'alert.events'],
  async handle(event: DispatchedEvent) {
    const { queueNotification, dispatchPending } = await import('@/modules/notifications/service');
    const p = event.payload as Record<string, string | number>;
    const customerId = (p.customerId as string) ?? null;
    switch (event.eventType) {
      case 'PAYMENT_CONFIRMED':
        await queueNotification({
          templateKey: 'payment.confirmed', customerId,
          phone: p.phone as string | null,
          vars: { amountKes: p.amountKes, packageName: p.packageName ?? 'package', expiryDate: '' },
        });
        break;
      case 'PAYMENT_FAILED':
        await queueNotification({
          templateKey: 'payment.failed', customerId,
          phone: p.phone as string | null,
          vars: { amountKes: p.amountKes ?? '' },
        });
        break;
      case 'SUBSCRIPTION_UPDATED':
        if (p.kind === 'expiry-warning') {
          await queueNotification({
            templateKey: 'subscription.expiring', customerId, phone: p.phone as string | null,
            vars: { packageName: p.packageName, hoursLeft: p.hoursLeft, expiryDate: p.expiryDate },
          });
        }
        break;
      case 'FUP_WARNING':
        await queueNotification({
          templateKey: 'fup.warning', customerId, phone: p.phone as string | null,
          typeOverride: `fup-warning:${p.usedPct}`,
          vars: { usedPct: p.usedPct, postFupDown: p.postFupDown },
        });
        break;
      case 'FUP_REACHED':
      case 'FUP_THROTTLED':
        await queueNotification({
          templateKey: 'fup.reached', customerId, phone: p.phone as string | null,
          vars: { postFupDown: p.postFupDown },
        });
        break;
      case 'FUP_RESET':
        await queueNotification({ templateKey: 'fup.reset', customerId, phone: p.phone as string | null, vars: {} });
        break;
      case 'ALERT_OPENED':
        await queueNotification({
          templateKey: 'admin.alert', channel: 'EMAIL',
          vars: {
            ruleKey: p.ruleKey, severity: p.severity, message: p.message,
            subjectKind: p.subjectKind ?? '', subjectId: p.subjectId ?? '', openedAt: new Date().toISOString(),
          },
        });
        break;
      default:
        return;
    }
    await dispatchPending(10);
  },
});

// ── fup-evaluator: re-evaluate FUP after usage movement ──────────────────────
registerConsumer({
  group: 'fup-evaluator',
  topics: ['usage.events'],
  async handle(event: DispatchedEvent) {
    const p = event.payload as Record<string, string>;
    if (event.eventType !== 'USAGE_UPDATED' || !p.subscriptionId) return;
    const { evaluateSubscriptionFup } = await import('@/modules/fup/service');
    await evaluateSubscriptionFup(p.subscriptionId);
  },
});

// ── session-keeper: keep sessions fresh from network events ──────────────────
registerConsumer({
  group: 'session-keeper',
  topics: ['network.events'],
  async handle(event: DispatchedEvent) {
    if (event.eventType !== 'NETWORK_PROVISIONED') return;
    const p = event.payload as Record<string, string>;
    if (!p.subscriptionId) return;
    // Provisioned → refresh desired snapshot onto any open session
    await prisma.session.updateMany({
      where: { subscriptionId: p.subscriptionId, status: { in: ['ONLINE', 'THROTTLED'] } },
      data: { status: 'ONLINE' },
    });
  },
});

// ── alert-watcher: provisioning failure rate + terminal failures ─────────────
registerConsumer({
  group: 'alert-watcher',
  topics: ['network.events'],
  async handle(event: DispatchedEvent) {
    if (event.eventType !== 'NETWORK_PROVISION_FAILED') return;
    const p = event.payload as Record<string, unknown>;
    const { openAlert } = await import('@/modules/alerts/service');
    if (p.terminal) {
      await openAlert({
        ruleKey: 'PROVISION_PERMANENT_FAILURE', severity: 'CRITICAL',
        subjectKind: 'SUBSCRIPTION', subjectId: p.subscriptionId as string,
        message: `Provisioning failed permanently after ${p.attempts} attempts: ${p.error}`,
        metadata: { commandId: p.commandId },
      });
    }
    // failure-rate window
    const windowStart = new Date(Date.now() - 15 * 60_000);
    const [ok, fail] = await Promise.all([
      prisma.networkCommand.count({ where: { status: 'SUCCESS', completedAt: { gte: windowStart } } }),
      prisma.networkCommand.count({ where: { status: { in: ['RETRY_PENDING', 'PERMANENT_FAILURE'] }, updatedAt: { gte: windowStart } } }),
    ]);
    if (ok + fail >= 10 && fail / (ok + fail) > 0.25) {
      await openAlert({
        ruleKey: 'PROVISION_FAILURE_RATE', severity: 'WARNING',
        message: `Provisioning failure rate ${(100 * fail / (ok + fail)).toFixed(0)}% in last 15m (${fail}/${ok + fail})`,
      });
    }
  },
});

// ── usage-aggregator: reconciliation sampling on usage events ────────────────
registerConsumer({
  group: 'usage-aggregator',
  topics: ['usage.events'],
  async handle(event: DispatchedEvent) {
    const p = event.payload as Record<string, string>;
    if (event.eventType !== 'USAGE_UPDATED' || !p.subscriptionId) return;
    // Every Nth update triggers a consistency check (cheap sampling)
    if (Math.random() < 0.05) {
      const { checkUsageReconciliation } = await import('@/modules/usage/service');
      await checkUsageReconciliation(p.subscriptionId);
    }
  },
});

// ── audit-mirror: system events land in the audit trail ──────────────────────
registerConsumer({
  group: 'audit-mirror',
  topics: '*',
  async handle(event: DispatchedEvent) {
    const { recordAudit } = await import('@/modules/audit/service');
    const sensitive = ['PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'PAYMENT_REFUNDED', 'ADMIN_ACTION_PERFORMED',
      'SUBSCRIPTION_ACTIVATED', 'SUBSCRIPTION_EXPIRED', 'NETWORK_DRIFT'];
    if (!sensitive.includes(event.eventType)) return;
    await recordAudit({
      actorType: 'SYSTEM', action: `event.${event.eventType.toLowerCase()}`,
      resourceType: event.aggregateType, resourceId: event.aggregateId,
      correlationId: event.correlationId,
      afterState: { topic: event.topic },
    });
  },
});

// ── drift-repair monitor ─────────────────────────────────────────────────────
registerConsumer({
  group: 'drift-monitor',
  topics: ['network.events'],
  async handle(event: DispatchedEvent) {
    if (event.eventType !== 'NETWORK_DRIFT') return;
    logger.warn('network drift detected', { payload: event.payload, correlationId: event.correlationId });
  },
});

export const REGISTERED_GROUPS = [
  'network-provisioner', 'notification-dispatcher', 'fup-evaluator', 'session-keeper',
  'alert-watcher', 'usage-aggregator', 'audit-mirror', 'drift-monitor',
];
