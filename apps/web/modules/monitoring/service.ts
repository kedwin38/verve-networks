/**
 * Monitoring (spec §53–56, §79): system health aggregate + Prometheus metrics
 * + NOC KPI snapshot. Metrics stored in DB counters (serverless-friendly);
 * the /metrics endpoint renders the text exposition format.
 */
import { prisma } from '@/infrastructure/db';
import { cache } from '@/infrastructure/redis';

export interface SystemHealth {
  database: 'HEALTHY' | 'DEGRADED' | 'FAILED';
  eventBus: 'HEALTHY' | 'DEGRADED' | 'FAILED';
  provisioning: 'HEALTHY' | 'DEGRADED' | 'FAILED';
  paymentGateway: 'HEALTHY' | 'DEGRADED' | 'FAILED';
  agents: 'HEALTHY' | 'DEGRADED' | 'FAILED';
  scheduler: 'HEALTHY' | 'DEGRADED' | 'FAILED';
}

export async function systemHealth(): Promise<{ overall: string; components: SystemHealth; checkedAt: string }> {
  const checkedAt = new Date().toISOString();
  let database: SystemHealth['database'] = 'HEALTHY';
  try {
    await prisma.$queryRaw`SELECT 1`;
    const pendingOutbox = await prisma.eventOutbox.count({ where: { published: false, createdAt: { lt: new Date(Date.now() - 5 * 60_000) } } });
    if (pendingOutbox > 100) database = 'DEGRADED';
  } catch {
    database = 'FAILED';
  }

  let eventBus: SystemHealth['eventBus'] = 'HEALTHY';
  try {
    const backlog = await prisma.eventOutbox.count({ where: { published: false, createdAt: { lt: new Date(Date.now() - 10 * 60_000) } } });
    const failed = await prisma.eventLog.count({ where: { error: { not: null }, processedAt: { gte: new Date(Date.now() - 15 * 60_000) } } });
    if (backlog > 200 || failed > 50) eventBus = 'DEGRADED';
  } catch { eventBus = 'UNKNOWN' as never; }

  let provisioning: SystemHealth['provisioning'] = 'HEALTHY';
  {
    const window = new Date(Date.now() - 15 * 60_000);
    const [ok, bad] = await Promise.all([
      prisma.networkCommand.count({ where: { status: 'SUCCESS', completedAt: { gte: window } } }),
      prisma.networkCommand.count({ where: { status: 'PERMANENT_FAILURE', updatedAt: { gte: window } } }),
    ]);
    if (bad > 0) provisioning = ok === 0 ? 'FAILED' : 'DEGRADED';
  }

  let paymentGateway: SystemHealth['paymentGateway'] = 'HEALTHY';
  {
    const window = new Date(Date.now() - 30 * 60_000);
    const stale = await prisma.payment.count({ where: { status: 'PENDING', createdAt: { lt: window } } });
    if (stale > 20) paymentGateway = 'DEGRADED';
  }

  let agents: SystemHealth['agents'] = 'HEALTHY';
  {
    const routers = await prisma.router.count();
    const activeAgents = await prisma.agentIdentity.count({
      where: { revokedAt: null, lastSeenAt: { gte: new Date(Date.now() - 10 * 60_000) } },
    });
    if (routers > 0 && activeAgents === 0) agents = 'FAILED';
  }

  let scheduler: SystemHealth['scheduler'] = 'HEALTHY';
  {
    const last = await prisma.jobRecord.findFirst({ where: { jobType: 'outbox-relay', status: 'SUCCESS' }, orderBy: { completedAt: 'desc' } });
    if (!last?.completedAt || Date.now() - last.completedAt.getTime() > 10 * 60_000) scheduler = 'DEGRADED';
  }

  const values = Object.values({ database, eventBus, provisioning, paymentGateway, agents, scheduler });
  const overall = values.some((v) => v === 'FAILED') ? 'FAILED'
    : values.some((v) => v === 'DEGRADED') ? 'DEGRADED' : 'HEALTHY';
  return { overall, components: { database, eventBus, provisioning, paymentGateway, agents, scheduler }, checkedAt };
}

export async function nocKpis() {
  const dayStart = new Date(); dayStart.setUTCHours(0, 0, 0, 0);
  const [
    totalCustomers, onlineSessions, activeSubs, fupSubs, expiredSubs,
    todayPayments, todayRevenue, routersOnline, routersOffline, openAlerts, commandBacklog,
  ] = await Promise.all([
    prisma.customer.count({ where: { status: { not: 'DELETED' } } }),
    prisma.session.count({ where: { status: { in: ['ONLINE', 'THROTTLED'] } } }),
    prisma.subscription.count({ where: { status: { in: ['PENDING', 'ACTIVE', 'FUP'] } } }),
    prisma.subscription.count({ where: { status: 'FUP' } }),
    prisma.subscription.count({ where: { status: 'EXPIRED', updatedAt: { gte: dayStart } } }),
    prisma.payment.count({ where: { status: 'SUCCESS', completedAt: { gte: dayStart } } }),
    prisma.payment.aggregate({ where: { status: 'SUCCESS', completedAt: { gte: dayStart } }, _sum: { amountKes: true } }),
    prisma.router.count({ where: { status: { in: ['ONLINE', 'DEGRADED'] } } }),
    prisma.router.count({ where: { status: { in: ['OFFLINE', 'UNREACHABLE'] } } }),
    prisma.alert.count({ where: { status: 'OPEN' } }),
    prisma.networkCommand.count({ where: { status: { in: ['QUEUED', 'RETRY_PENDING', 'LEASED'] } } }),
  ]);
  return {
    totalCustomers, onlineSessions, activeSubscriptions: activeSubs, fupCustomers: fupSubs,
    expiredToday: expiredSubs, todayPayments, todayRevenueKes: todayRevenue._sum.amountKes ?? 0,
    routersOnline, routersOffline, openAlerts, commandBacklog,
  };
}

/** Prometheus text exposition (spec §79 metrics). */
export async function prometheusMetrics(): Promise<string> {
  const k = await nocKpis();
  const window = new Date(Date.now() - 15 * 60_000);
  const [cmdOk, cmdFail, apiErr, apiLat, pendingPayments, failedPayments] = await Promise.all([
    prisma.networkCommand.count({ where: { status: 'SUCCESS', completedAt: { gte: window } } }),
    prisma.networkCommand.count({ where: { status: { in: ['RETRY_PENDING', 'PERMANENT_FAILURE'] }, updatedAt: { gte: window } } }),
    prisma.apiRouteMetric.count({ where: { status: { gte: 500 }, createdAt: { gte: window } } }),
    prisma.apiRouteMetric.aggregate({ where: { createdAt: { gte: window } }, _avg: { durationMs: true } }),
    prisma.payment.count({ where: { status: 'PENDING' } }),
    prisma.payment.count({ where: { status: 'FAILED', updatedAt: { gte: window } } }),
  ]);
  const lines: string[] = [
    '# HELP ispos_active_sessions Currently online sessions',
    '# TYPE ispos_active_sessions gauge',
    `ispos_active_sessions ${k.onlineSessions}`,
    '# HELP ispos_fup_customers Subscriptions in FUP state',
    '# TYPE ispos_fup_customers gauge',
    `ispos_fup_customers ${k.fupCustomers}`,
    '# HELP ispos_router_online_count Routers online',
    '# TYPE ispos_router_online_count gauge',
    `ispos_router_online_count ${k.routersOnline}`,
    '# HELP ispos_router_offline_count Routers offline',
    '# TYPE ispos_router_offline_count gauge',
    `ispos_router_offline_count ${k.routersOffline}`,
    '# HELP ispos_network_provision_success_total Successful network commands (15m)',
    '# TYPE ispos_network_provision_success_total counter',
    `ispos_network_provision_success_total ${cmdOk}`,
    '# HELP ispos_network_provision_failure_total Failed network commands (15m)',
    '# TYPE ispos_network_provision_failure_total counter',
    `ispos_network_provision_failure_total ${cmdFail}`,
    '# HELP ispos_payments_pending Payments awaiting provider result',
    '# TYPE ispos_payments_pending gauge',
    `ispos_payments_pending ${pendingPayments}`,
    '# HELP ispos_payments_failed_total Failed payments (15m)',
    '# TYPE ispos_payments_failed_total counter',
    `ispos_payments_failed_total ${failedPayments}`,
    '# HELP ispos_api_error_total 5xx responses (15m)',
    '# TYPE ispos_api_error_total counter',
    `ispos_api_error_total ${apiErr}`,
    '# HELP ispos_api_latency_ms_avg Average API latency ms (15m)',
    '# TYPE ispos_api_latency_ms_avg gauge',
    `ispos_api_latency_ms_avg ${Math.round(apiLat._avg.durationMs ?? 0)}`,
    '# HELP ispos_event_queue_depth Unpublished outbox events',
    '# TYPE ispos_event_queue_depth gauge',
    `ispos_event_queue_depth ${k.commandBacklog}`,
  ];
  return lines.join('\n') + '\n';
}
