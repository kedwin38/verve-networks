/**
 * Seed: RBAC (roles + granular permissions), bootstrap admin, default
 * policies/packages, system settings, notification templates, a simulated
 * router, and payment provider config (mock/sandbox).
 *
 * Run: npm run db:seed   (requires DATABASE_URL + MASTER_KEY + AUTH_SECRET)
 */
import { PrismaClient } from '@prisma/client';
import { hashPassword, sealJson, Keyring } from '@isp-os/crypto';

const prisma = new PrismaClient();
const PERMISSIONS = [
  // customer domain
  'customer.read', 'customer.write', 'customer.suspend', 'customer.disconnect',
  // packages / policies
  'package.read', 'package.write',
  'policy.read', 'policy.write', 'policy.apply', 'override.manage',
  // billing / payments
  'payment.read', 'payment.refund', 'payment.config',
  'subscription.read', 'subscription.write', 'subscription.renew',
  // network
  'router.read', 'router.manage', 'router.credentials',
  'session.read', 'session.disconnect',
  'network.read', 'network.reconcile',
  // ops
  'audit.read', 'jobs.read', 'jobs.run',
  'alert.read', 'alert.manage',
  'monitoring.read',
  'users.read', 'users.write', 'roles.read', 'roles.write',
  'settings.read', 'settings.write',
  'report.read',
];

const ROLE_MATRIX: Record<string, string[]> = {
  SUPER_ADMIN: PERMISSIONS,
  NETWORK_ADMIN: [
    'customer.read', 'customer.disconnect', 'router.read', 'router.manage', 'router.credentials',
    'session.read', 'session.disconnect', 'network.read', 'network.reconcile',
    'policy.read', 'policy.write', 'policy.apply', 'override.manage',
    'monitoring.read', 'alert.read', 'alert.manage', 'audit.read', 'jobs.read',
  ],
  BILLING_ADMIN: [
    'customer.read', 'customer.write', 'package.read', 'package.write',
    'payment.read', 'payment.refund', 'payment.config',
    'subscription.read', 'subscription.write', 'subscription.renew',
    'report.read', 'audit.read', 'settings.read', 'settings.write',
  ],
  SUPPORT_AGENT: [
    'customer.read', 'session.read', 'payment.read', 'subscription.read',
    'alert.read', 'audit.read',
  ],
  READ_ONLY: [
    'customer.read', 'package.read', 'payment.read', 'subscription.read',
    'router.read', 'session.read', 'network.read', 'audit.read',
    'jobs.read', 'alert.read', 'monitoring.read', 'report.read',
  ],
};

const SYSTEM_SETTINGS: [string, unknown, string][] = [
  ['jobs.expiry.intervalSec', 300, 'Expiry sweep interval (agent of cron schedule)'],
  ['jobs.fup.intervalSec', 300, 'FUP evaluation interval'],
  ['jobs.provisionRetry.intervalSec', 120, 'NetworkCommand retry sweep interval'],
  ['jobs.paymentReconcile.intervalSec', 600, 'Stale STK push reconciliation interval'],
  ['jobs.networkReconcile.intervalSec', 900, 'Desired-vs-actual drift sweep interval'],
  ['jobs.usageAggregate.intervalSec', 900, 'Usage aggregation interval'],
  ['jobs.routerHealth.intervalSec', 300, 'Router heartbeat staleness check'],
  ['jobs.agentWatchdog.intervalSec', 300, 'NGA heartbeat watchdog'],
  ['jobs.sessionCleanup.staleMinutes', 60, 'Session with no traffic → ENDED after this'],
  ['jobs.auditVerify.hourUtc', 3, 'Daily audit hash-chain verification hour'],
  ['dashboard.refreshSec', 10, 'NOC dashboard auto-refresh (SSE)'],
  ['retention.routerHealthDays', 30, 'RouterHealth sample retention'],
  ['retention.usageRecordsDays', 180, 'Raw UsageRecord retention (aggregates kept)'],
  ['retention.eventLogDays', 90, 'EventLog retention (AuditLog kept forever)'],
  ['retention.jobRecordsDays', 30, 'JobRecord retention'],
  ['notifications.expiryWarningHours', '[72, 24, 1]', 'Expiry warning horizons (JSON)'],
  ['security.customerLockoutAttempts', 5, 'Failed logins before lockout'],
  ['security.customerLockoutMinutes', 15, 'Lockout duration'],
  ['security.rateLimit.authPerMin', 10, 'Auth endpoint requests/min/IP'],
  ['security.rateLimit.paymentPerMin', 5, 'Payment initiation/min/IP'],
  ['payments.defaultProvider', 'mpesa', 'Active payment provider key'],
  ['provision.maxAttempts', 5, 'NetworkCommand max attempts'],
  ['provision.backoffBaseMs', 2000, 'Retry backoff base'],
];

const TEMPLATES: { key: string; channel: string; subject: string; body: string }[] = [
  { key: 'payment.confirmed', channel: 'SMS', subject: '', body: 'Payment of {{amountKes}} KES received. {{packageName}} is active until {{expiryDate}}. Enjoy!' },
  { key: 'payment.failed', channel: 'SMS', subject: '', body: 'Your payment of {{amountKes}} KES did not go through. Please try again or contact support.' },
  { key: 'subscription.expiring', channel: 'SMS', subject: '', body: 'Your {{packageName}} expires in {{hoursLeft}} hours ({{expiryDate}}). Renew to stay connected.' },
  { key: 'fup.warning', channel: 'SMS', subject: '', body: 'You have used {{usedPct}}% of your data. At 100% speed reduces to {{postFupDown}}kbps.' },
  { key: 'fup.reached', channel: 'SMS', subject: '', body: 'You have reached your data limit. Speed reduced to {{postFupDown}}kbps until renewal.' },
  { key: 'fup.reset', channel: 'SMS', subject: '', body: 'Your data has been reset. Full speed restored. Thank you for staying with us!' },
  { key: 'admin.alert', channel: 'EMAIL', subject: '[ISP OS] {{ruleKey}}: {{severity}}', body: '{{message}}\n\nSubject: {{subjectKind}} {{subjectId}}\nOpened: {{openedAt}}' },
];

/** Idempotent seed — exported for runtime bootstrap (apps/web/instrumentation). */
export async function seed(prisma: PrismaClient): Promise<void> {
  // ── schema hardening: partial unique indexes not expressible in Prisma DSL ──
  await prisma.$executeRawUnsafe(
    `CREATE UNIQUE INDEX IF NOT EXISTS one_active_subscription
     ON "Subscription"("customerId") WHERE status IN ('PENDING','ACTIVE','FUP')`,
  );
  await prisma.$executeRawUnsafe(
    `CREATE INDEX IF NOT EXISTS event_outbox_pending
     ON "EventOutbox"("createdAt") WHERE published = false`,
  );

  // ── permissions ──
  const permIds = new Map<string, string>();
  for (const key of PERMISSIONS) {
    const p = await prisma.permission.upsert({ where: { key }, update: {}, create: { key } });
    permIds.set(key, p.id);
  }
  // ── roles ──
  for (const [roleName, perms] of Object.entries(ROLE_MATRIX)) {
    const role = await prisma.role.upsert({
      where: { name: roleName as any },
      update: {},
      create: { name: roleName as any, description: `${roleName} (seeded)` },
    });
    for (const key of perms) {
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permIds.get(key)! } },
        update: {},
        create: { roleId: role.id, permissionId: permIds.get(key)! },
      });
    }
  }
  // ── bootstrap admin ──
  const email = process.env.ADMIN_EMAIL || 'admin@isp.local';
  const password = process.env.ADMIN_PASSWORD || 'ChangeMe!2026';
  const existing = await prisma.adminUser.findUnique({ where: { email } });
  if (!existing) {
    const admin = await prisma.adminUser.create({
      data: {
        email,
        passwordHash: await hashPassword(password),
        displayName: process.env.ADMIN_NAME || 'Root Admin',
        roles: { create: [{ roleId: (await prisma.role.findUnique({ where: { name: 'SUPER_ADMIN' } }))!.id }] },
      },
    });
    console.log(`Seeded admin ${email} (id ${admin.id}) — password from ADMIN_PASSWORD env`);
  } else {
    console.log(`Admin ${email} already exists — skipped`);
  }
  // ── tenant + site + simulated router ──
  await prisma.tenant.upsert({
    where: { slug: 'root' }, update: {},
    create: { id: 'root', name: 'Root ISP', slug: 'root' },
  });
  const site = await prisma.site.upsert({
    where: { id: 'site-a' }, update: {},
    create: { id: 'site-a', tenantId: 'root', name: 'Site A', location: 'Nairobi HQ' },
  });
  const keyring = Keyring.fromEnv(process.env as Record<string, string>);
  await prisma.router.upsert({
    where: { key: 'sim-edge-1' }, update: {},
    create: {
      key: 'sim-edge-1', name: 'Simulated Edge 1', vendor: 'simulated',
      model: 'virtual', address: '127.0.0.1', apiPort: 0, adapterType: 'simulated',
      siteId: site.id, status: 'UNKNOWN',
      capabilities: ['CAP_AUTH', 'CAP_RATE_LIMIT', 'CAP_SESSION_CONTROL', 'CAP_USAGE', 'CAP_HEALTH',
        'CAP_CLIENT_DISCOVERY', 'CAP_BASIC_NETWORK_CONTROL', 'CAP_SYNC_FULL'],
      configuration: { simulate: true },
      credential: {
        create: {
          username: 'sim',
          secretBundle: sealJson(keyring, { password: 'sim-secret' }),
        },
      },
    },
  });
  // ── policies + packages ──
  const mkPolicy = async (data: Parameters<typeof prisma.networkPolicy.create>[0]['data']) =>
    prisma.networkPolicy.upsert({ where: { id: data.id }, update: {}, create: data });
  await mkPolicy({
    id: 'policy-hourly-basic', name: 'Hourly Basic', downstreamKbps: 3072, upstreamKbps: 1536,
    dataAllowanceMB: 500, postFupDownstreamKbps: 512, postFupUpstreamKbps: 256,
    fupWarnPcts: [80, 90], fupResetPolicy: 'SUBSCRIPTION_PERIOD', expiryBehaviour: 'DEACTIVATE',
  });
  await mkPolicy({
    id: 'policy-daily-standard', name: 'Daily Standard', downstreamKbps: 10240, upstreamKbps: 5120,
    dataAllowanceMB: 5000, postFupDownstreamKbps: 1024, postFupUpstreamKbps: 512,
    burstDownstreamKbps: 15360, burstSeconds: 30, fupWarnPcts: [80, 90],
    fupResetPolicy: 'SUBSCRIPTION_PERIOD', expiryBehaviour: 'DEACTIVATE',
  });
  await mkPolicy({
    id: 'policy-monthly-unlimited', name: 'Monthly Unlimited 50M', downstreamKbps: 51200, upstreamKbps: 10240,
    dataAllowanceMB: null, fupWarnPcts: [80, 90], fupResetPolicy: 'SUBSCRIPTION_PERIOD',
    expiryBehaviour: 'GRACE', graceMinutes: 1440,
  });
  const mkPkg = async (data: Parameters<typeof prisma.package.create>[0]['data']) =>
    prisma.package.upsert({ where: { id: data.id }, update: {}, create: data });
  await mkPkg({ id: 'pkg-hourly-basic', name: '1 Hour Basic', description: '3 Mbps · 500MB FUP', priceKes: 10, durationDays: 1, policyId: 'policy-hourly-basic', status: 'ACTIVE', sortOrder: 1 });
  await mkPkg({ id: 'pkg-daily-standard', name: '24 Hours Standard', description: '10 Mbps · 5GB FUP', priceKes: 50, durationDays: 1, policyId: 'policy-daily-standard', status: 'ACTIVE', sortOrder: 2 });
  await mkPkg({ id: 'pkg-monthly-unlimited', name: '30 Days Unlimited', description: '50 Mbps · no FUP', priceKes: 2999, durationDays: 30, policyId: 'policy-monthly-unlimited', status: 'ACTIVE', sortOrder: 3 });
  // ── system settings ──
  for (const [key, value, description] of SYSTEM_SETTINGS) {
    await prisma.systemSetting.upsert({
      where: { key }, update: {},
      create: { key, value: value as any, description, updatedBy: 'seed' },
    });
  }
  // ── notification templates ──
  for (const t of TEMPLATES) {
    await prisma.notificationTemplate.upsert({
      where: { key: t.key }, update: {},
      create: { ...t, updatedBy: 'seed' },
    });
  }
  // ── payment provider config (mock unless env provides real creds) ──
  const mpesaEnv = process.env.MPESA_ENV || 'mock';
  await prisma.paymentProviderConfig.upsert({
    where: { provider: 'mpesa' },
    update: {},
    create: {
      provider: 'mpesa', displayName: 'M-Pesa (Daraja)', environment: mpesaEnv,
      settingsEnc: sealJson(keyring, {
        consumerKey: process.env.MPESA_CONSUMER_KEY || 'mock-consumer-key',
        consumerSecret: process.env.MPESA_CONSUMER_SECRET || 'mock-consumer-secret',
        shortcode: process.env.MPESA_SHORTCODE || '174379',
        passkey: process.env.MPESA_PASSKEY || 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919',
      }),
      callbackUrl: process.env.MPESA_CALLBACK_URL || 'http://localhost:3000/api/v1/payments/callback',
      queryVerify: process.env.MPESA_QUERY_VERIFY !== 'false',
    },
  });
  console.log('Seed complete:', {
    permissions: PERMISSIONS.length, roles: Object.keys(ROLE_MATRIX).length,
    packages: 3, policies: 3, settings: SYSTEM_SETTINGS.length, templates: TEMPLATES.length,
  });
}

// Run as a script: npm run db:seed
if (process.argv[1]?.includes('seed')) {
  seed(prisma)
    .catch((e) => { console.error(e); process.exit(1); })
    .finally(() => prisma.$disconnect());
}
