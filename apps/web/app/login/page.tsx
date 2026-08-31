import Link from 'next/link';
import { loginAction, adminLoginAction } from '@/app/actions';

export default function LoginPage() {
  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-1">
          <div className="text-2xl font-bold text-sky-400">ISP OS</div>
          <div className="text-sm text-slate-400">Subscriber portal — sign in with your phone number</div>
        </div>

        <form action={loginAction} className="panel p-6 space-y-4">
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Phone number</label>
            <input name="phone" className="input" placeholder="0712345678" required autoFocus />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Password</label>
            <input name="password" type="password" className="input" required />
          </div>
          <button className="btn-primary w-full">Sign in</button>
          <div className="text-center text-xs text-slate-500">
            No account? <Link href="/register" className="text-sky-400 hover:underline">Create one</Link>
          </div>
        </form>

        <details className="panel p-4">
          <summary className="cursor-pointer text-sm text-slate-400">Administrator sign-in</summary>
          <form action={adminLoginAction} className="mt-4 space-y-3">
            <input name="email" type="email" className="input" placeholder="admin@isp.local" required />
            <input name="password" type="password" className="input" placeholder="Password" required />
            <button className="btn-ghost w-full">Enter Network Operations Center</button>
          </form>
        </details>
      </div>
    </main>
  );
}
