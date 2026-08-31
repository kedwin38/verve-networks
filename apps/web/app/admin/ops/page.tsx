import { Card, Badge, statusTone, Table, Empty, fmtDate } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { listJobs } from '@/modules/jobs/scheduler';
import { listAlerts } from '@/modules/alerts/service';
import { queryAudit } from '@/modules/audit/service';
import { listCommands, driftReports } from '@/modules/network/service';
import { prisma } from '@/infrastructure/db';
import { adminAction } from '@/app/actions';

export const dynamic = 'force-dynamic';

export default async function AdminOps() {
  const admin = await requirePermission('jobs.read');
  const [jobs, alerts, audit, commands, drift, events] = await Promise.all([
    listJobs({ limit: 30 }),
    listAlerts({ status: 'OPEN' }),
    queryAudit({ limit: 30 }),
    listCommands({ limit: 30 }),
    driftReports(10),
    prisma.eventLog.findMany({ orderBy: { processedAt: 'desc' }, take: 30 }),
  ]);
  const canRun = admin.roles.some((r) => ['SUPER_ADMIN', 'NETWORK_ADMIN'].includes(r));

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Background jobs">
        <div className="mb-3 flex flex-wrap gap-2">
          {['outbox-relay', 'expiry', 'fup', 'payment-reconcile', 'network-reconcile'].map((j) => (
            <form key={j} action={adminAction}>
              <input type="hidden" name="__action" value="job:run" />
              <input type="hidden" name="__permission" value="jobs.run" />
              <input type="hidden" name="id" value={j} />
              <button className="btn-ghost text-xs" disabled={!canRun}>▶ {j}</button>
            </form>
          ))}
        </div>
        <Table head={['Type', 'Status', 'Started', 'Duration', 'Result / error']}>
          {jobs.rows.slice(0, 12).map((j) => (
            <tr key={j.id} className="tr-hover">
              <td className="td font-mono text-xs">{j.jobType}</td>
              <td className="td"><Badge tone={statusTone(j.status)}>{j.status}</Badge></td>
              <td className="td text-xs">{fmtDate(j.startedAt)}</td>
              <td className="td text-xs">{j.completedAt && j.startedAt ? `${(new Date(j.completedAt).getTime() - new Date(j.startedAt).getTime()) / 1000}s` : '—'}</td>
              <td className="td text-xs text-slate-400 max-w-48 truncate">{j.error ?? JSON.stringify(j.result).slice(0, 60)}</td>
            </tr>
          ))}
        </Table>
        {jobs.rows.length === 0 && <Empty />}
      </Card>

      <Card title={`Open alerts (${alerts.length})`}>
        {alerts.length ? (
          <ul className="space-y-3">
            {alerts.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3 border-b border-noc-border/50 pb-2">
                <div>
                  <div className="flex items-center gap-2">
                    <Badge tone={a.severity === 'CRITICAL' ? 'crit' : 'warn'}>{a.severity}</Badge>
                    <span className="text-sm text-slate-200 font-mono">{a.ruleKey}</span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{a.message}</p>
                  <span className="text-[10px] text-slate-500">{fmtDate(a.openedAt)}</span>
                </div>
                {canRun && (
                  <div className="flex gap-1">
                    <form action={adminAction}>
                      <input type="hidden" name="__action" value="alert:ack" />
                      <input type="hidden" name="__permission" value="alert.manage" />
                      <input type="hidden" name="id" value={a.id} />
                      <button className="btn-ghost text-xs">Ack</button>
                    </form>
                    <form action={adminAction}>
                      <input type="hidden" name="__action" value="alert:resolve" />
                      <input type="hidden" name="__permission" value="alert.manage" />
                      <input type="hidden" name="id" value={a.id} />
                      <button className="btn-ghost text-xs">Resolve</button>
                    </form>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : <Empty>No open alerts</Empty>}
      </Card>

      <Card title="Network commands (queue + ladder)">
        <Table head={['Kind', 'Router', 'Status', 'Attempts', 'Error']}>
          {commands.map((c) => (
            <tr key={c.id} className="tr-hover">
              <td className="td font-mono text-xs">{c.kind}</td>
              <td className="td text-xs">{c.router?.key}</td>
              <td className="td"><Badge tone={statusTone(c.status)}>{c.status}</Badge></td>
              <td className="td">{c.attempts}/{c.maxAttempts}</td>
              <td className="td text-xs text-red-300 max-w-40 truncate">{c.lastError ?? ''}</td>
            </tr>
          ))}
        </Table>
        {commands.length === 0 && <Empty />}
      </Card>

      <Card title="Reconciliation drift">
        {drift.length ? (
          <Table head={['Router', 'Subject', 'Drift', 'Action', 'Detected']}>
            {drift.map((d) => (
              <tr key={d.id}>
                <td className="td text-xs">{d.router?.key}</td>
                <td className="td font-mono text-[10px]">{d.subjectId.slice(0, 12)}</td>
                <td className="td text-xs">{(d.drift as any)?.kind ?? '—'}</td>
                <td className="td"><Badge tone={(d.drift as any)?.kind?.includes('ORPHAN') ? 'warn' : 'info'}>{d.action}</Badge></td>
                <td className="td text-xs">{fmtDate(d.detectedAt)}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty>No drift detected</Empty>}
      </Card>

      <Card title="Event log (consumers)">
        <Table head={['Event', 'Group', 'When', 'Error']}>
          {events.map((e) => (
            <tr key={e.id} className="tr-hover">
              <td className="td font-mono text-xs">{e.eventType}</td>
              <td className="td text-xs">{e.consumerGroup}</td>
              <td className="td text-xs">{fmtDate(e.processedAt)}</td>
              <td className="td text-xs text-red-300">{e.error ?? ''}</td>
            </tr>
          ))}
        </Table>
        {events.length === 0 && <Empty />}
      </Card>

      <Card title="Audit trail (hash-chained)">
        <Table head={['Seq', 'Actor', 'Action', 'Resource', 'Result']}>
          {audit.rows.slice(0, 12).map((a) => (
            <tr key={a.id} className="tr-hover">
              <td className="td text-xs">{a.seq.toString()}</td>
              <td className="td text-xs">{a.actorType}</td>
              <td className="td font-mono text-xs">{a.action}</td>
              <td className="td text-xs">{a.resourceType}:{a.resourceId.slice(0, 8)}</td>
              <td className="td"><Badge tone={a.result === 'SUCCESS' ? 'ok' : 'crit'}>{a.result}</Badge></td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
