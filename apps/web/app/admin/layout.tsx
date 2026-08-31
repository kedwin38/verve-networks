import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getAdminSession } from '@/modules/auth/service';
import { logoutAction } from '@/app/actions';

export const dynamic = 'force-dynamic';

const NAV = [
  { href: '/admin', label: 'Overview' },
  { href: '/admin/customers', label: 'Customers' },
  { href: '/admin/packages', label: 'Packages' },
  { href: '/admin/policies', label: 'Policies' },
  { href: '/admin/routers', label: 'Routers' },
  { href: '/admin/payments', label: 'Payments' },
  { href: '/admin/ops', label: 'Operations' },
  { href: '/admin/settings', label: 'Settings' },
  { href: '/admin/users', label: 'Admins' },
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await getAdminSession();
  if (!admin) redirect('/login');
  return (
    <div className="min-h-screen">
      <header className="border-b border-noc-border bg-noc-panel/60">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-3">
            <span className="font-bold text-sky-400">ISP OS <span className="text-slate-500 text-xs font-normal">/ NOC</span></span>
          </div>
          <div className="flex items-center gap-3 text-sm text-slate-400">
            <span className="hidden md:inline">{admin.email} · {admin.roles.join(', ')}</span>
            <form action={logoutAction}><button className="btn-ghost">Sign out</button></form>
          </div>
        </div>
        <nav className="mx-auto flex max-w-7xl flex-wrap gap-1 px-4 pb-2">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} className="rounded px-3 py-1 text-sm text-slate-400 hover:bg-slate-800 hover:text-slate-200">
              {n.label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-7xl space-y-6 p-4">{children}</main>
    </div>
  );
}
