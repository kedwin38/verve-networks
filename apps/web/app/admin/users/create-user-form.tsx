'use client';
import { useState, useTransition } from 'react';

export function CreateUserForm({ roles }: { roles: string[] }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        start(async () => {
          const res = await fetch('/api/v1/admin/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: fd.get('email'),
              displayName: fd.get('displayName'),
              password: fd.get('password'),
              roles: fd.getAll('roles'),
            }),
          });
          const json = await res.json();
          setMsg(res.ok ? `Created ${json.data.email}` : json.error ?? 'Failed');
        });
      }}
    >
      <input name="email" type="email" className="input" placeholder="email" required />
      <input name="displayName" className="input" placeholder="Display name" required />
      <input name="password" type="password" className="input" placeholder="Password (min 8, letters+numbers)" minLength={8} required />
      <fieldset className="space-y-1">
        {roles.map((r) => (
          <label key={r} className="flex items-center gap-2 text-sm text-slate-300">
            <input type="checkbox" name="roles" value={r} defaultChecked={r === 'READ_ONLY'} className="accent-sky-500" />
            {r}
          </label>
        ))}
      </fieldset>
      <button className="btn-primary w-full" disabled={pending}>{pending ? 'Creating…' : 'Create'}</button>
      {msg && <p className="text-xs text-slate-400">{msg}</p>}
    </form>
  );
}
