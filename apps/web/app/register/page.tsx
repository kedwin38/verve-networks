import Link from 'next/link';
import { registerAction } from '@/app/actions';

export default function RegisterPage() {
  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center space-y-1">
          <div className="text-2xl font-bold text-sky-400">Create account</div>
          <div className="text-sm text-slate-400">Phone + password (min 8 chars, letters and numbers)</div>
        </div>
        <form action={registerAction} className="panel p-6 space-y-4">
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Phone number (Safaricom/other KE)</label>
            <input name="phone" className="input" placeholder="0712345678" required autoFocus />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Email (optional)</label>
            <input name="email" type="email" className="input" placeholder="you@example.com" />
          </div>
          <div className="space-y-1">
            <label className="text-xs text-slate-400">Password</label>
            <input name="password" type="password" className="input" minLength={8} required />
          </div>
          <button className="btn-primary w-full">Create account</button>
          <div className="text-center text-xs text-slate-500">
            Already registered? <Link href="/login" className="text-sky-400 hover:underline">Sign in</Link>
          </div>
        </form>
      </div>
    </main>
  );
}
