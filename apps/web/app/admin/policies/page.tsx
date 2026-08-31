import { Card, Table, Empty, Badge, statusTone } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { listPolicies } from '@/modules/policies/service';
import { adminAction } from '@/app/actions';

export const dynamic = 'force-dynamic';

export default async function AdminPolicies() {
  const admin = await requirePermission('policy.read');
  const policies = await listPolicies();
  const canWrite = admin.roles.includes('NETWORK_ADMIN') || admin.roles.includes('SUPER_ADMIN');

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="lg:col-span-2">
        <Card title={`Network policies (${policies.length})`}>
          <Table head={['Name', 'Down/Up', 'FUP', 'Post-FUP', 'Reset', 'Expiry', 'v', 'Status']}>
            {policies.map((p) => (
              <tr key={p.id} className="tr-hover">
                <td className="td">{p.name}</td>
                <td className="td">{(p.downstreamKbps / 1024).toFixed(0)}M / {(p.upstreamKbps / 1024).toFixed(0)}M</td>
                <td className="td">{p.dataAllowanceMB ? `${(p.dataAllowanceMB / 1024).toFixed(1)}GB` : '∞'}</td>
                <td className="td">{p.postFupDownstreamKbps ? `${(p.postFupDownstreamKbps / 1024).toFixed(1)}M` : '—'}</td>
                <td className="td text-xs">{p.fupResetPolicy}</td>
                <td className="td text-xs">{p.expiryBehaviour}{p.graceMinutes ? ` (${p.graceMinutes}m)` : ''}</td>
                <td className="td">v{p.version}</td>
                <td className="td"><Badge tone={statusTone(p.isActive ? 'ACTIVE' : 'RETIRED')}>{p.isActive ? 'ACTIVE' : 'INACTIVE'}</Badge></td>
              </tr>
            ))}
          </Table>
          {policies.length === 0 && <Empty />}
        </Card>
      </div>

      {canWrite && (
        <Card title="Create policy">
          <form action={adminAction} className="space-y-3">
            <input type="hidden" name="__action" value="policy:create" />
            <input type="hidden" name="__permission" value="policy.write" />
            <input name="name" className="input" placeholder="Policy name" required />
            <div className="grid grid-cols-2 gap-2">
              <input name="downstreamKbps" type="number" min="64" className="input" placeholder="Down kbps" required />
              <input name="upstreamKbps" type="number" min="64" className="input" placeholder="Up kbps" required />
              <input name="dataAllowanceMB" type="number" min="0" className="input" placeholder="FUP MB (blank=∞)" />
              <input name="graceMinutes" type="number" min="0" defaultValue={0} className="input" placeholder="Grace minutes" />
              <input name="postFupDownstreamKbps" type="number" min="64" className="input" placeholder="Post-FUP down" />
              <input name="postFupUpstreamKbps" type="number" min="64" className="input" placeholder="Post-FUP up" />
            </div>
            <select name="fupResetPolicy" className="input" defaultValue="SUBSCRIPTION_PERIOD">
              {['SUBSCRIPTION_PERIOD', 'DAILY', 'WEEKLY', 'MONTHLY', 'NONE'].map((s) => <option key={s}>{s}</option>)}
            </select>
            <select name="expiryBehaviour" className="input" defaultValue="DEACTIVATE">
              {['DEACTIVATE', 'GRACE', 'RESTRICTED'].map((s) => <option key={s}>{s}</option>)}
            </select>
            <button className="btn-primary w-full">Create</button>
          </form>
        </Card>
      )}
    </div>
  );
}
