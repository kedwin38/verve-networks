import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getCustomerSession } from '@/modules/auth/service';
import { logoutAction } from '@/app/actions';

export const dynamic = 'force-dynamic';

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const session = await getCustomerSession();
  if (!session) redirect('/login');
  return (
    <div className="min-h-screen">
      <header className="border-b border-noc-border bg-noc-panel/60">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-4">
            <span className="font-bold text-sky-400">ISP OS</span>
            <nav className="flex gap-3 text-sm text-slate-400">
              <Link href="/portal" className="hover:text-slate-200">Dashboard</Link>
              <Link href="/portal/packages" className="hover:text-slate-200">Packages</Link>
            </nav>
          </div>
          <div className="flex items-center gap-3 text-sm text-slate-400">
            <span className="hidden sm:inline">{session.phone}</span>
            <form action={logoutAction}><button className="btn-ghost">Sign out</button></form>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-6 p-4">{children}</main>
    </div>
  );
}
