import { Card, Badge, statusTone, Table, Empty, fmtDate } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { listRouters, listAdapterTypes } from '@/modules/routers/service';
import { adminAction } from '@/app/actions';

export const dynamic = 'force-dynamic';

export default async function AdminRouters() {
  const admin = await requirePermission('router.read');
  const [routers, adapters] = await Promise.all([listRouters(), Promise.resolve(listAdapterTypes())]);
  const canManage = admin.roles.includes('NETWORK_ADMIN') || admin.roles.includes('SUPER_ADMIN');

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="lg:col-span-2 space-y-4">
        <Card title={`Router registry (${routers.length}) — vendor-agnostic via adapters`}>
          <Table head={['Key', 'Name', 'Vendor', 'Adapter', 'Address', 'Capabilities', 'Status', 'Last seen', '']}>
            {routers.map((r) => (
              <tr key={r.id} className="tr-hover">
                <td className="td font-mono text-xs">{r.key}</td>
                <td className="td">{r.name}</td>
                <td className="td">{r.vendor}{r.model ? ` (${r.model})` : ''}</td>
                <td className="td"><Badge tone="info">{r.adapterType}</Badge></td>
                <td className="td font-mono text-xs">{r.address}:{r.apiPort}</td>
                <td className="td">
                  <div className="flex flex-wrap gap-1">
                    {((r.capabilities as string[]) ?? []).slice(0, 4).map((c) => (
                      <span key={c} className="rounded bg-slate-800 px-1 py-0.5 text-[10px] text-slate-400">{c.replace('CAP_', '')}</span>
                    ))}
                    {((r.capabilities as string[]) ?? []).length > 4 && (
                      <span className="text-[10px] text-slate-500">+{((r.capabilities as string[])).length - 4}</span>
                    )}
                  </div>
                </td>
                <td className="td"><Badge tone={statusTone(r.status)}>{r.status}</Badge></td>
                <td className="td text-xs">{fmtDate(r.lastSeenAt)}</td>
                <td className="td">
                  {canManage && (
                    <div className="flex gap-1">
                      <form action={adminAction}>
                        <input type="hidden" name="__action" value="router:health-check" />
                        <input type="hidden" name="__permission" value="router.manage" />
                        <input type="hidden" name="id" value={r.id} />
                        <button className="btn-ghost text-xs">Health</button>
                      </form>
                      <form action={adminAction}>
                        <input type="hidden" name="__action" value="router:sync" />
                        <input type="hidden" name="__permission" value="network.reconcile" />
                        <input type="hidden" name="id" value={r.id} />
                        <button className="btn-ghost text-xs">Sync</button>
                      </form>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
          {routers.length === 0 && <Empty>No routers — add one, or use the seeded simulated router for testing</Empty>}
        </Card>

        <Card title="Available adapters (pluggable — add a vendor without core changes)">
          <Table head={['Adapter', 'Display name', 'Capabilities']}>
            {adapters.map((a) => (
              <tr key={a.key}>
                <td className="td font-mono text-xs">{a.key}</td>
                <td className="td">{a.displayName}</td>
                <td className="td">
                  <div className="flex flex-wrap gap-1">
                    {a.capabilities.map((c) => (
                      <span key={c} className="rounded bg-sky-900/40 px-1 py-0.5 text-[10px] text-sky-300">{c.replace('CAP_', '')}</span>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>

      {canManage && (
        <Card title="Add router (any vendor)">
          <form action={adminAction} className="space-y-3">
            <input type="hidden" name="__action" value="router:create" />
            <input type="hidden" name="__permission" value="router.manage" />
            <input name="key" className="input" placeholder="router-key (e.g. site-a-edge-1)" pattern="[a-z0-9-]+" required />
            <input name="name" className="input" placeholder="Display name" required />
            <div className="grid grid-cols-2 gap-2">
              <input name="vendor" className="input" placeholder="Vendor (mikrotik…)" required />
              <input name="model" className="input" placeholder="Model (RB750…)" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input name="address" className="input" placeholder="IP/hostname (LAN)" required />
              <input name="apiPort" type="number" min="0" className="input" placeholder="API port" />
            </div>
            <select name="adapterType" className="input" required defaultValue="simulated">
              {adapters.map((a) => <option key={a.key} value={a.key}>{a.displayName}</option>)}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input name="username" className="input" placeholder="API username" defaultValue="admin" />
              <input name="password" type="password" className="input" placeholder="API password (encrypted at rest)" />
            </div>
            <button className="btn-primary w-full">Register router</button>
            <p className="text-xs text-slate-500">
              Credentials are sealed with AES-256-GCM before storage and only decrypted for the on-prem agent.
            </p>
          </form>
        </Card>
      )}
    </div>
  );
}
