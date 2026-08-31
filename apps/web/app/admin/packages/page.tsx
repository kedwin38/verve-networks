import { Card, Badge, statusTone, Table, Empty, fmtKes } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { listPackages } from '@/modules/packages/service';
import { listPolicies } from '@/modules/policies/service';
import { adminAction } from '@/app/actions';

export const dynamic = 'force-dynamic';

export default async function AdminPackages() {
  const admin = await requirePermission('package.read');
  const [packages, policies] = await Promise.all([listPackages(), listPolicies()]);
  const canWrite = admin.roles.includes('BILLING_ADMIN') || admin.roles.includes('SUPER_ADMIN');

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="lg:col-span-2">
        <Card title={`Packages (${packages.length})`}>
          <Table head={['Name', 'Price', 'Duration', 'Speed', 'FUP', 'Policy', 'Status', '']}>
            {packages.map((p) => (
              <tr key={p.id} className="tr-hover">
                <td className="td">{p.name}</td>
                <td className="td">{fmtKes(p.priceKes)}</td>
                <td className="td">{p.durationDays === 1 ? '24h' : `${p.durationDays}d`}</td>
                <td className="td">{p.policy ? `${(p.policy.downstreamKbps / 1024).toFixed(0)}M` : '—'}</td>
                <td className="td">{p.policy?.dataAllowanceMB ? `${(p.policy.dataAllowanceMB / 1024).toFixed(1)}GB` : '∞'}</td>
                <td className="td text-xs text-slate-400">{p.policy?.name ?? '—'}</td>
                <td className="td"><Badge tone={statusTone(p.status)}>{p.status}</Badge></td>
                <td className="td">
                  {canWrite && (
                    <form action={adminAction} className="flex items-center gap-1">
                      <input type="hidden" name="__action" value={`package:update`} />
                      <input type="hidden" name="__permission" value="package.write" />
                      <input type="hidden" name="id" value={p.id} />
                      <input type="hidden" name="name" value={p.name} />
                      <input type="hidden" name="priceKes" value={p.priceKes} />
                      <input type="hidden" name="durationDays" value={p.durationDays} />
                      <input type="hidden" name="maxDevices" value={p.maxDevices} />
                      <input type="hidden" name="priority" value={p.priority} />
                      <input type="hidden" name="policyId" value={p.policyId ?? ''} />
                      <select name="status" defaultValue={p.status} className="input w-24 text-xs">
                        {['DRAFT', 'ACTIVE', 'RETIRED'].map((s) => <option key={s}>{s}</option>)}
                      </select>
                      <button className="btn-ghost text-xs">Save</button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </Table>
          {packages.length === 0 && <Empty />}
        </Card>
      </div>

      {canWrite && (
        <Card title="Create package">
          <form action={adminAction} className="space-y-3">
            <input type="hidden" name="__action" value="package:create" />
            <input type="hidden" name="__permission" value="package.write" />
            <input name="name" className="input" placeholder="Package name" required />
            <input name="description" className="input" placeholder="Description (shown to customers)" />
            <div className="grid grid-cols-2 gap-2">
              <input name="priceKes" type="number" min="0" className="input" placeholder="Price KES" required />
              <input name="durationDays" type="number" min="1" className="input" placeholder="Duration days" required />
              <input name="maxDevices" type="number" min="1" defaultValue={1} className="input" placeholder="Max devices" />
              <input name="priority" type="number" min="1" max="10" defaultValue={3} className="input" placeholder="Priority" />
            </div>
            <select name="policyId" className="input" required>
              <option value="">— select network policy —</option>
              {policies.filter((p) => p.isActive).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select name="status" className="input" defaultValue="ACTIVE">
              {['DRAFT', 'ACTIVE'].map((s) => <option key={s}>{s}</option>)}
            </select>
            <button className="btn-primary w-full">Create</button>
          </form>
        </Card>
      )}
    </div>
  );
}
