/** Minimal NOC-styled UI primitives (server-component safe). */
import Link from 'next/link';

export function Card({ title, children, actions }: { title?: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="panel">
      {title && (
        <header className="flex items-center justify-between border-b border-noc-border px-4 py-2">
          <h2 className="text-sm font-semibold tracking-wide text-slate-300">{title}</h2>
          {actions}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

const badgeStyles: Record<string, string> = {
  ok: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  warn: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  crit: 'bg-red-500/15 text-red-300 border-red-500/30',
  info: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  mute: 'bg-slate-500/15 text-slate-300 border-slate-500/30',
};

export function Badge({ tone = 'mute', children }: { tone?: keyof typeof badgeStyles; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium ${badgeStyles[tone]}`}>
      {children}
    </span>
  );
}

export function statusTone(status: string): keyof typeof badgeStyles {
  switch (status) {
    case 'ACTIVE': case 'ONLINE': case 'SUCCESS': case 'APPLIED': case 'SENT': case 'HEALTHY': case 'NORMAL':
      return 'ok';
    case 'PENDING': case 'STK_SENT': case 'QUEUED': case 'PROVISIONING': case 'RETRYING': case 'WARNING': case 'DEGRADED': case 'FUP': case 'THROTTLED':
      return 'warn';
    case 'FAILED': case 'OFFLINE': case 'PERMANENT_FAILURE': case 'EXPIRED': case 'SUSPENDED': case 'BLOCKED': case 'CRITICAL':
      return 'crit';
    default:
      return 'mute';
  }
}

export function Kpi({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="kpi">
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{value}</span>
      {hint && <span className="text-xs text-slate-500">{hint}</span>}
    </div>
  );
}

export function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full divide-y divide-noc-border">
        <thead><tr>{head.map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-noc-border/60">{children}</tbody>
      </table>
    </div>
  );
}

export function Empty({ children = 'No data' }: { children?: React.ReactNode }) {
  return <div className="py-8 text-center text-sm text-slate-500">{children}</div>;
}

export function NavBar({ items, active }: { items: Array<{ href: string; label: string }>; active: string }) {
  return (
    <nav className="flex flex-wrap gap-1">
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          className={`rounded px-3 py-1.5 text-sm ${active === i.href ? 'bg-sky-600/20 text-sky-300' : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'}`}
        >
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

export function fmtBytes(n: bigint | number | string | null | undefined): string {
  if (n === null || n === undefined) return '—';
  const v = typeof n === 'bigint' ? Number(n) : typeof n === 'string' ? Number(n) : n;
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, x = v;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return `${x.toFixed(x >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function fmtKes(n: number | null | undefined): string {
  return `KES ${(n ?? 0).toLocaleString('en-KE')}`;
}

export function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return '—';
  return new Date(d).toISOString().replace('T', ' ').slice(0, 16) + 'Z';
}
