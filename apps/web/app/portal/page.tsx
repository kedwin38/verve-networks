import Link from 'next/link';
import { Card, Badge, statusTone, fmtBytes, fmtDate, fmtKes } from '@/components/ui';
import { requireCustomer } from '@/modules/auth/service';
import { prisma } from '@/infrastructure/db';
import { customerUsageSummary } from '@/modules/usage/service';
import { fupStatusForCustomer } from '@/modules/fup/service';

export const dynamic = 'force-dynamic';

export default async function PortalDashboard() {
  const session = await requireCustomer();
  const [customer, usage, fup] = await Promise.all([
    prisma.customer.findUnique({
      where: { id: session.sub },
      include: {
        subscriptions: {
          where: { status: { in: ['PENDING', 'ACTIVE', 'FUP'] } },
          include: { package: true, fupState: true, desiredState: true },
        },
        devices: { orderBy: { lastSeen: 'desc' } },
      },
    }),
    customerUsageSummary(session.sub),
    fupStatusForCustomer(session.sub),
  ]);
  const sub = customer?.subscriptions[0] ?? null;
  const speed = sub ? (sub.desiredState?.policySnapshot as any)?.downstreamKbps : null;
  const connectionState = !sub
    ? 'OFFLINE — No active package'
    : sub.provisionStatus === 'APPLIED'
      ? (sub.status === 'FUP' ? 'ONLINE — FUP Throttled' : 'ONLINE — Full Speed')
      : sub.provisionStatus === 'PERMANENT_FAILURE'
        ? 'PROVISIONING FAILED — contact support'
        : 'ACTIVATING — payment verified, configuring network…';

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="kpi">
          <span className="kpi-label">Connection</span>
          <div className="mt-1"><Badge tone={statusTone(sub?.status ?? 'OFFLINE')}>{connectionState}</Badge></div>
        </div>
        <div className="kpi">
          <span className="kpi-label">Current speed</span>
          <span className="kpi-value">{speed ? `${(speed / 1024).toFixed(speed >= 10240 ? 0 : 1)} Mbps` : '—'}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Data used (today)</span>
          <span className="kpi-value">{fmtBytes(usage.todayBytes)}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Expires</span>
          <span className="kpi-value text-lg">{sub ? fmtDate(sub.expiryTime) : '—'}</span>
          {sub && <span className="text-xs text-slate-500">{sub.package.name}</span>}
        </div>
      </div>

      <Card title="Data & FUP status">
        {fup ? (
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <Badge tone={statusTone(fup.status === 'NORMAL' ? 'ACTIVE' : 'FUP')}>FUP: {fup.status}</Badge>
              <span className="text-sm text-slate-300">
                {fmtBytes(fup.usedBytes)} used{fup.limitBytes ? ` of ${fmtBytes(fup.limitBytes)}` : ' (unlimited)'}
              </span>
              {fup.usedPct !== null && <span className="text-sm text-slate-400">({fup.usedPct}%)</span>}
            </div>
            {fup.limitBytes && (() => {
              const pct = fup.usedPct ?? 0;
              return (
                <div className="h-2 rounded bg-slate-800">
                  <div
                    className={`h-2 rounded ${pct >= 100 ? 'bg-red-500' : pct >= 80 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                    style={{ width: `${Math.min(100, pct)}%` }}
                  />
                </div>
              );
            })()}
            {fup.status === 'THROTTLED' || fup.status === 'FUP_REACHED' ? (
              <p className="text-sm text-amber-300">
                Speed reduced to {fup.currentSpeedKbps ? (fup.currentSpeedKbps / 1024).toFixed(1) : '—'} Mbps.
                You stay connected — renew to restore {fup.packageDownstreamKbps ? (fup.packageDownstreamKbps / 1024).toFixed(0) : 'full'} Mbps.
              </p>
            ) : null}
          </div>
        ) : <p className="text-sm text-slate-500">No active data plan.</p>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="My devices">
          {customer?.devices.length ? (
            <ul className="space-y-2 text-sm">
              {customer.devices.map((d) => (
                <li key={d.id} className="flex items-center justify-between">
                  <span className="font-mono text-slate-300">{d.mac}</span>
                  <span className="text-slate-500">{d.ip ?? 'no IP'} · {fmtDate(d.lastSeen)}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-500">No devices registered yet — buy a package to get online.</p>}
        </Card>
        <Card title="Recent payments">
          <PaymentsList customerId={session.sub} />
        </Card>
      </div>

      {!sub && (
        <Card>
          <div className="flex items-center justify-between">
            <p className="text-sm text-slate-400">You have no active package.</p>
            <Link href="/portal/packages" className="btn-primary">Buy a package</Link>
          </div>
        </Card>
      )}
    </>
  );
}

async function PaymentsList({ customerId }: { customerId: string }) {
  const payments = await prisma.payment.findMany({
    where: { customerId }, orderBy: { createdAt: 'desc' }, take: 5,
    include: { attempts: { take: 1, orderBy: { createdAt: 'desc' } } },
  });
  if (!payments.length) return <p className="text-sm text-slate-500">No payments yet.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {payments.map((p) => (
        <li key={p.id} className="flex items-center justify-between">
          <span className="text-slate-300">{fmtKes(p.amountKes)}</span>
          <span className="flex items-center gap-2 text-slate-500">
            {p.attempts[0]?.receipt && <span className="font-mono text-xs">{p.attempts[0].receipt}</span>}
            <Badge tone={statusTone(p.status)}>{p.status}</Badge>
          </span>
        </li>
      ))}
    </ul>
  );
}
