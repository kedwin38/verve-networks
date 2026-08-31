import { Card, Badge, statusTone, Table, Empty, fmtKes, fmtDate } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { listPayments } from '@/modules/payments/service';
import { revenueSummary } from '@/modules/billing/reports';
import { adminAction } from '@/app/actions';

export const dynamic = 'force-dynamic';

export default async function AdminPayments({ searchParams }: { searchParams: Promise<{ status?: string; search?: string; page?: string }> }) {
  const admin = await requirePermission('payment.read');
  const sp = await searchParams;
  const [data, revenue] = await Promise.all([
    listPayments({ status: sp.status, search: sp.search, page: Number(sp.page ?? 1) }),
    revenueSummary(30),
  ]);
  const canRefund = admin.roles.some((r) => ['BILLING_ADMIN', 'SUPER_ADMIN'].includes(r));

  return (
    <>
      <div className="grid gap-4 grid-cols-2 md:grid-cols-4">
        <div className="kpi"><span className="kpi-label">Revenue 30d</span><span className="kpi-value">{fmtKes(revenue.grossRevenueKes)}</span></div>
        <div className="kpi"><span className="kpi-label">Payments 30d</span><span className="kpi-value">{revenue.paymentCount}</span></div>
        <div className="kpi"><span className="kpi-label">Success rate</span><span className="kpi-value">{revenue.successRatePct ?? '—'}%</span></div>
        <div className="kpi"><span className="kpi-label">Refunded</span><span className="kpi-value">{fmtKes(revenue.refundedKes)}</span></div>
      </div>

      <Card title={`Payments (${data.total})`} actions={
        <form className="flex gap-2">
          <input name="search" defaultValue={sp.search ?? ''} className="input w-44" placeholder="Search receipt" />
          <select name="status" defaultValue={sp.status ?? 'all'} className="input w-32">
            {['all', 'PENDING', 'SUCCESS', 'FAILED', 'REFUNDED'].map((s) => <option key={s}>{s}</option>)}
          </select>
          <button className="btn-ghost">Filter</button>
        </form>
      }>
        {data.rows.length === 0 ? <Empty /> : (
          <Table head={['Date', 'Customer', 'Amount', 'Status', 'Receipt', 'Provider ref', '']}>
            {data.rows.map((p) => (
              <tr key={p.id} className="tr-hover">
                <td className="td text-xs">{fmtDate(p.createdAt)}</td>
                <td className="td font-mono text-xs">{p.customer?.phone ?? 'guest'}</td>
                <td className="td">{fmtKes(p.amountKes)}</td>
                <td className="td"><Badge tone={statusTone(p.status)}>{p.status}</Badge></td>
                <td className="td font-mono text-xs">{p.attempts[0]?.receipt ?? '—'}</td>
                <td className="td font-mono text-[10px] text-slate-500">{p.attempts[0]?.providerRef?.slice(0, 18) ?? ''}</td>
                <td className="td">
                  {canRefund && p.status === 'SUCCESS' && (
                    <form action={adminAction}>
                      <input type="hidden" name="__action" value="payment:refund" />
                      <input type="hidden" name="__permission" value="payment.refund" />
                      <input type="hidden" name="id" value={p.id} />
                      <button className="btn-danger text-xs">Refund</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>

      <Card title="Revenue by package (30d)">
        {revenue.byPackage.length ? (
          <Table head={['Package', 'Purchases', 'Revenue']}>
            {revenue.byPackage.map((r) => (
              <tr key={r.package}><td className="td">{r.package}</td><td className="td">{r.purchases}</td><td className="td">{fmtKes(r.revenueKes)}</td></tr>
            ))}
          </Table>
        ) : <Empty />}
      </Card>
    </>
  );
}
