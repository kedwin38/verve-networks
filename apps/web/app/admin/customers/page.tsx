import Link from 'next/link';
import { Card, Badge, statusTone, Table, Empty, fmtDate, fmtKes } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { listCustomers } from '@/modules/customers/service';

export const dynamic = 'force-dynamic';

export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ search?: string; status?: string; page?: string }> }) {
  await requirePermission('customer.read');
  const sp = await searchParams;
  const data = await listCustomers({ search: sp.search, status: sp.status ?? 'all', page: Number(sp.page ?? 1) });
  return (
    <Card title={`Customers (${data.total})`} actions={
      <form className="flex gap-2">
        <input name="search" defaultValue={sp.search ?? ''} className="input w-48" placeholder="Search phone / number" />
        <select name="status" defaultValue={sp.status ?? 'all'} className="input w-32">
          {['all', 'ACTIVE', 'PENDING', 'SUSPENDED', 'BLOCKED', 'GUEST'].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button className="btn-ghost">Filter</button>
      </form>
    }>
      {data.rows.length === 0 ? <Empty /> : (
        <Table head={['Number', 'Phone', 'Type', 'Status', 'Package', 'FUP', 'Revenue', 'Devices', 'Last seen']}>
          {data.rows.map((c) => (
            <tr key={c.id} className="tr-hover">
              <td className="td">
                <Link href={`/admin/customers/${c.id}`} className="text-sky-400 hover:underline">{c.customerNumber}</Link>
              </td>
              <td className="td font-mono text-xs">{c.phone}</td>
              <td className="td">{c.accountType}</td>
              <td className="td"><Badge tone={statusTone(c.status)}>{c.status}</Badge></td>
              <td className="td">{c.subscriptions[0]?.package?.name ?? '—'}</td>
              <td className="td">{c.subscriptions[0]?.fupState?.status ?? '—'}</td>
              <td className="td">{fmtKes(c._count.payments > 0 ? undefined : 0)}<span className="text-xs text-slate-500"> ({c._count.payments} pay)</span></td>
              <td className="td">{c._count.sessions > 0 ? `${c.devices.length}+` : c.devices.length}</td>
              <td className="td">{fmtDate(c.subscriptions[0]?.package ? c.lastLoginAt : c.lastLoginAt)}</td>
            </tr>
          ))}
        </Table>
      )}
      {data.totalPages > 1 && (
        <div className="mt-3 flex gap-2 text-sm">
          {Array.from({ length: Math.min(data.totalPages, 10) }, (_, i) => (
            <Link key={i} href={`/admin/customers?page=${i + 1}${sp.search ? `&search=${sp.search}` : ''}`}
              className="rounded px-2 py-1 text-slate-400 hover:bg-slate-800">{i + 1}</Link>
          ))}
        </div>
      )}
    </Card>
  );
}
