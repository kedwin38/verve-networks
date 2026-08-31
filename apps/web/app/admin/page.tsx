import { Kpi, Card, Badge, statusTone, Table, Empty, fmtBytes, fmtDate } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { nocKpis, systemHealth } from '@/modules/monitoring/service';
import { dashboardLiveTable } from '@/modules/billing/reports';
import { prisma } from '@/infrastructure/db';

export const dynamic = 'force-dynamic';

export default async function AdminOverview() {
  await requirePermission('monitoring.read');
  const [kpis, health, live, routers, alerts] = await Promise.all([
    nocKpis(), systemHealth(), dashboardLiveTable(25),
    prisma.router.findMany({ orderBy: { name: 'asc' } }),
    prisma.alert.findMany({ where: { status: 'OPEN' }, orderBy: [{ severity: 'desc' }, { openedAt: 'desc' }], take: 8 }),
  ]);

  return (
    <>
      <div className="grid gap-4 grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
        <Kpi label="Customers" value={kpis.totalCustomers} />
        <Kpi label="Online now" value={kpis.onlineSessions} />
        <Kpi label="Active subs" value={kpis.activeSubscriptions} />
        <Kpi label="FUP" value={kpis.fupCustomers} />
        <Kpi label="Revenue today" value={`KES ${kpis.todayRevenueKes.toLocaleString()}`} hint={`${kpis.todayPayments} payments`} />
        <Kpi label="Cmd backlog" value={kpis.commandBacklog} hint="queued network commands" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="System health">
          <ul className="space-y-2 text-sm">
            {Object.entries(health.components).map(([name, state]) => (
              <li key={name} className="flex items-center justify-between">
                <span className="text-slate-300 capitalize">{name.replace(/([A-Z])/g, ' $1').toLowerCase()}</span>
                <Badge tone={statusTone(state === 'HEALTHY' ? 'ACTIVE' : state === 'DEGRADED' ? 'DEGRADED' : 'FAILED')}>{state}</Badge>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Routers">
          <ul className="space-y-2 text-sm">
            {routers.map((r) => (
              <li key={r.id} className="flex items-center justify-between">
                <span className="text-slate-300">{r.name} <span className="text-xs text-slate-500">{r.vendor}/{r.adapterType}</span></span>
                <Badge tone={statusTone(r.status)}>{r.status}</Badge>
              </li>
            ))}
            {routers.length === 0 && <Empty />}
          </ul>
        </Card>
        <Card title="Open alerts">
          <ul className="space-y-2 text-sm">
            {alerts.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-slate-300">{a.ruleKey}</div>
                  <div className="text-xs text-slate-500 line-clamp-2">{a.message}</div>
                </div>
                <Badge tone={a.severity === 'CRITICAL' ? 'crit' : 'warn'}>{a.severity}</Badge>
              </li>
            ))}
            {alerts.length === 0 && <Empty>No open alerts 🎉</Empty>}
          </ul>
        </Card>
      </div>

      <Card title="Live customers (sessions)">
        {live.length === 0 ? <Empty>No online sessions</Empty> : (
          <Table head={['Customer', 'Phone', 'Package', 'IP / MAC', 'Router', 'Usage', 'FUP', 'Speed', 'Expiry']}>
            {live.map((s) => (
              <tr key={s.id} className="tr-hover">
                <td className="td">{s.customer.customerNumber}</td>
                <td className="td font-mono text-xs">{s.customer.phone}</td>
                <td className="td">{s.subscription?.package?.name ?? '—'}</td>
                <td className="td font-mono text-xs">{s.ipAddress ?? '—'}<br />{s.macAddress ?? ''}</td>
                <td className="td">{s.router?.key ?? '—'}</td>
                <td className="td">{fmtBytes(s.downloadBytes + s.uploadBytes)}</td>
                <td className="td">
                  <Badge tone={statusTone(s.subscription?.fupState?.status === 'NORMAL' ? 'ACTIVE' : 'FUP')}>
                    {s.subscription?.fupState?.status ?? '—'}
                  </Badge>
                </td>
                <td className="td">{(s as any).subscription ? ((s.subscription as any).fupState?.status === 'THROTTLED' ? 'throttled' : 'full') : '—'}</td>
                <td className="td">{fmtDate(s.subscription?.expiryTime)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}
