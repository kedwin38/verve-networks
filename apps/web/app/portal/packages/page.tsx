import { Card, Badge, statusTone, fmtKes } from '@/components/ui';
import { requireCustomer } from '@/modules/auth/service';
import { listPackages } from '@/modules/packages/service';
import { buyPackageAction, devCompleteAction } from '@/app/actions';
import { prisma } from '@/infrastructure/db';
import { env } from '@/infrastructure/config';

export const dynamic = 'force-dynamic';

export default async function BuyPackages({ searchParams }: { searchParams: Promise<{ payment?: string }> }) {
  const session = await requireCustomer();
  const { payment: paymentId } = await searchParams;
  const packages = await listPackages({ activeOnly: true });
  const pending = paymentId
    ? await prisma.payment.findUnique({ where: { id: paymentId }, include: { attempts: true, package: true } })
    : null;

  return (
    <>
      {pending && (
        <Card title="Complete your payment">
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <Badge tone={statusTone(pending.status)}>{pending.status}</Badge>
              <span className="text-sm text-slate-300">
                {fmtKes(pending.amountKes)} · {pending.package?.name}
              </span>
            </div>
            {pending.status === 'PENDING' && (
              <>
                <p className="text-sm text-slate-400">
                  An M-Pesa STK prompt was sent to <span className="font-mono">{session.phone}</span>.
                  Enter your PIN to complete. This page updates once the payment is confirmed.
                </p>
                {!env.isProd && (
                  <form action={devCompleteAction}>
                    <input type="hidden" name="paymentId" value={pending.id} />
                    <button className="btn-ghost">[DEV] Simulate successful callback</button>
                  </form>
                )}
              </>
            )}
            {pending.status === 'SUCCESS' && (
              <p className="text-sm text-emerald-300">
                Payment confirmed — receipt {pending.attempts[0]?.receipt}. Your service is being activated.
              </p>
            )}
            {pending.status === 'FAILED' && (
              <p className="text-sm text-red-300">Payment failed — you can try again below.</p>
            )}
          </div>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {packages.map((p) => (
          <Card key={p.id}>
            <div className="space-y-3">
              <div className="flex items-baseline justify-between">
                <h3 className="font-semibold text-slate-100">{p.name}</h3>
                <span className="text-lg font-bold text-sky-400">{fmtKes(p.priceKes)}</span>
              </div>
              <p className="text-sm text-slate-400">{p.description}</p>
              <ul className="space-y-1 text-sm text-slate-300">
                <li>⏱ {p.durationDays === 1 ? '24 hours' : `${p.durationDays} days`}</li>
                {p.policy && <li>⚡ {(p.policy.downstreamKbps / 1024).toFixed(0)} Mbps down / {(p.policy.upstreamKbps / 1024).toFixed(0)} up</li>}
                {p.policy?.dataAllowanceMB && <li>📦 {(p.policy.dataAllowanceMB / 1024).toFixed(1)} GB then {((p.policy.postFupDownstreamKbps ?? 512) / 1024).toFixed(1)} Mbps</li>}
                {!p.policy?.dataAllowanceMB && <li>📦 Unlimited data</li>}
                <li>📱 up to {p.maxDevices} device{p.maxDevices > 1 ? 's' : ''}</li>
              </ul>
              <form action={buyPackageAction} className="pt-1">
                <input type="hidden" name="packageId" value={p.id} />
                <input type="hidden" name="phone" value={session.phone} />
                <button className="btn-primary w-full">Buy with M-Pesa</button>
              </form>
            </div>
          </Card>
        ))}
      </div>
    </>
  );
}
