import Link from 'next/link';
import { Card, Badge, statusTone, Table, Empty, fmtBytes, fmtDate, fmtKes } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { getCustomerDetail } from '@/modules/customers/service';

export const dynamic = 'force-dynamic';

export default async function CustomerDetail({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('customer.read');
  const { id } = await params;
  const c = await getCustomerDetail(id);
  const sub = c.activeSubscription;

  return (
    <>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">{c.customerNumber} <span className="text-sm text-slate-500">({c.accountType})</span></h1>
          <div className="text-sm text-slate-400 font-mono">{c.phone} · joined {fmtDate(c.createdAt)}</div>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={statusTone(c.status)}>{c.status}</Badge>
          <Link href="/admin/customers" className="btn-ghost">Back</Link>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Subscription & network">
          {sub ? (
            <dl className="space-y-2 text-sm">
              <Row k="Package" v={`${sub.package.name} (${fmtKes(sub.package.priceKes)})`} />
              <Row k="Status" v={<Badge tone={statusTone(sub.status)}>{sub.status}</Badge>} />
              <Row k="Provisioning" v={<Badge tone={statusTone(sub.provisionStatus)}>{sub.provisionStatus}</Badge>} />
              <Row k="Expiry" v={fmtDate(sub.expiryTime)} />
              <Row k="FUP" v={`${sub.fupState?.status ?? '—'} · ${fmtBytes(sub.fupState?.usedBytes ?? 0)}${sub.fupState?.limitBytes ? ` / ${fmtBytes(sub.fupState.limitBytes)}` : ''}`} />
              <Row k="Speed" v={sub.desiredState ? `${((sub.desiredState.policySnapshot as any).downstreamKbps / 1024).toFixed(1)} Mbps` : '—'} />
              {sub.lastProvisionError && <Row k="Last provision error" v={<span className="text-red-300">{sub.lastProvisionError}</span>} />}
            </dl>
          ) : <Empty>No active subscription</Empty>}
        </Card>

        <Card title="Operations (commands)">
          <div className="grid grid-cols-2 gap-2">
            <OpsButton id={c.id} action="suspend" label="Suspend" permission="customer.suspend" />
            <OpsButton id={c.id} action="reactivate" label="Reactivate" permission="customer.suspend" />
            <OpsButton id={c.id} action="disconnect" label="Disconnect sessions" permission="customer.disconnect" />
            <OpsButton id={c.id} action="reset-fup" label="Reset FUP" permission="override.manage" />
          </div>
        </Card>

        <Card title="Devices">
          {c.devices.length ? (
            <Table head={['MAC', 'IP', 'Status', 'Last seen']}>
              {c.devices.map((d) => (
                <tr key={d.id}><td className="td font-mono text-xs">{d.mac}</td><td className="td">{d.ip ?? '—'}</td>
                <td className="td"><Badge tone={statusTone(d.status === 'ACTIVE' ? 'ACTIVE' : 'BLOCKED')}>{d.status}</Badge></td>
                <td className="td">{fmtDate(d.lastSeen)}</td></tr>
              ))}
            </Table>
          ) : <Empty />}
        </Card>

        <Card title="Payments & revenue">
          <div className="mb-2 text-sm text-slate-400">Lifetime revenue: <span className="text-emerald-300">{fmtKes(c.lifetimeRevenueKes)}</span></div>
          {c.payments.length ? (
            <Table head={['Amount', 'Status', 'Receipt', 'Date']}>
              {c.payments.slice(0, 8).map((p) => (
                <tr key={p.id}><td className="td">{fmtKes(p.amountKes)}</td>
                <td className="td"><Badge tone={statusTone(p.status)}>{p.status}</Badge></td>
                <td className="td font-mono text-xs">{p.attempts[0]?.receipt ?? '—'}</td>
                <td className="td">{fmtDate(p.createdAt)}</td></tr>
              ))}
            </Table>
          ) : <Empty />}
        </Card>

        <Card title="Recent sessions">
          {c.sessions.length ? (
            <Table head={['Router', 'IP', 'Usage', 'Status', 'Started']}>
              {c.sessions.slice(0, 8).map((s) => (
                <tr key={s.id}><td className="td">{s.router?.key ?? '—'}</td><td className="td font-mono text-xs">{s.ipAddress ?? '—'}</td>
                <td className="td">{fmtBytes(s.downloadBytes + s.uploadBytes)}</td>
                <td className="td"><Badge tone={statusTone(s.status)}>{s.status}</Badge></td>
                <td className="td">{fmtDate(s.startTime)}</td></tr>
              ))}
            </Table>
          ) : <Empty />}
        </Card>

        <Card title="Active overrides">
          {c.policyOverrides.length ? (
            <ul className="space-y-2 text-sm">
              {c.policyOverrides.map((o) => (
                <li key={o.id} className="flex justify-between">
                  <span>{o.policy.name}</span>
                  <span className="text-slate-500">until {fmtDate(o.expiresAt)}</span>
                </li>
              ))}
            </ul>
          ) : <Empty>No active overrides</Empty>}
        </Card>
      </div>
    </>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-slate-400">{k}</dt>
      <dd className="text-slate-200 text-right">{v}</dd>
    </div>
  );
}

function OpsButton({ id, action, label, permission }: { id: string; action: string; label: string; permission: string }) {
  return (
    <form action={async (fd: FormData) => {
      'use server';
      const { adminAction } = await import('@/app/ops-actions');
      await adminAction(fd);
    }}>
      <input type="hidden" name="action" value={action} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="permission" value={permission} />
      <button className="btn-ghost w-full">{label}</button>
    </form>
  );
}
