import { Card, fmtDate } from '@/components/ui';
import { requirePermission } from '@/modules/auth/service';
import { getSettings } from '@/modules/settings/service';
import { getProviderConfig } from '@/modules/payments/service';
import { listTemplates } from '@/modules/notifications/service';
import { adminAction } from '@/app/actions';

export const dynamic = 'force-dynamic';

export default async function AdminSettings() {
  const admin = await requirePermission('settings.read');
  const [settings, paymentCfg, templates] = await Promise.all([
    getSettings(), getProviderConfig('mpesa'), listTemplates(),
  ]);
  const canWrite = admin.roles.some((r) => ['SUPER_ADMIN', 'BILLING_ADMIN'].includes(r));
  const entries = Object.entries(settings);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="System settings (live — no redeploys)">
        <div className="max-h-[520px] space-y-2 overflow-y-auto pr-1">
          {entries.map(([key, value]) => (
            <form key={key} action={adminAction} className="flex items-center gap-2">
              <input type="hidden" name="__action" value="settings:update" />
              <input type="hidden" name="__permission" value="settings.write" />
              <span className="w-64 shrink-0 truncate font-mono text-xs text-slate-400" title={key}>{key}</span>
              <input name="value" defaultValue={JSON.stringify(value)} className="input flex-1 font-mono text-xs" disabled={!canWrite} />
              <input type="hidden" name="key" value={key} />
              <button className="btn-ghost text-xs" disabled={!canWrite}>Save</button>
            </form>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          Job intervals, retention periods, lockout policy, rate limits, dashboard refresh — all runtime-configurable.
        </p>
      </Card>

      <div className="space-y-4">
        <Card title="M-Pesa / payment provider (encrypted)">
          {paymentCfg ? (
            <form action={adminAction} className="space-y-3">
              <input type="hidden" name="__action" value="payment-config:update" />
              <input type="hidden" name="__permission" value="payment.config" />
              <div className="grid grid-cols-2 gap-2 text-sm">
                <label className="space-y-1">
                  <span className="text-xs text-slate-400">Environment</span>
                  <select name="environment" defaultValue={paymentCfg.environment} className="input" disabled={!canWrite}>
                    {['mock', 'sandbox', 'production'].map((e) => <option key={e}>{e}</option>)}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-slate-400">Shortcode</span>
                  <input name="shortcode" defaultValue={paymentCfg.masked.shortcode} className="input" disabled={!canWrite} />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-slate-400">Consumer key ({paymentCfg.masked.consumerKey})</span>
                  <input name="consumerKey" className="input" placeholder="leave blank to keep" disabled={!canWrite} />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-slate-400">Consumer secret ({paymentCfg.masked.consumerSecret})</span>
                  <input name="consumerSecret" type="password" className="input" placeholder="leave blank to keep" disabled={!canWrite} />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-slate-400">Passkey ({paymentCfg.masked.passkey})</span>
                  <input name="passkey" type="password" className="input" placeholder="leave blank to keep" disabled={!canWrite} />
                </label>
                <label className="space-y-1">
                  <span className="text-xs text-slate-400">Callback URL</span>
                  <input name="callbackUrl" defaultValue={paymentCfg.callbackUrl ?? ''} className="input" disabled={!canWrite} />
                </label>
              </div>
              <div className="text-xs text-slate-500">Query-API verification: {paymentCfg.queryVerify ? 'ON (recommended)' : 'off'} · updated {fmtDate(paymentCfg.updatedAt)}</div>
              <button className="btn-primary" disabled={!canWrite}>Save provider config</button>
            </form>
          ) : <p className="text-sm text-slate-500">No provider config — using env/mock.</p>}
        </Card>

        <Card title="Notification templates">
          <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
            {templates.map((t) => (
              <form key={t.key} action={adminAction} className="space-y-1">
                <input type="hidden" name="__action" value="template:update" />
                <input type="hidden" name="__permission" value="settings.write" />
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs text-sky-300">{t.key}</span>
                  <span className="text-[10px] text-slate-500">{t.channel}</span>
                </div>
                <input type="hidden" name="key" value={t.key} />
                <textarea name="body" defaultValue={t.body} rows={2} className="input text-xs" disabled={!canWrite} />
                <button className="btn-ghost text-xs" disabled={!canWrite}>Save</button>
              </form>
            ))}
          </div>
          <p className="mt-2 text-xs text-slate-500">Placeholders: {'{{amountKes}} {{packageName}} {{hoursLeft}} {{usedPct}} {{postFupDown}} {{expiryDate}}'}</p>
        </Card>
      </div>
    </div>
  );
}
