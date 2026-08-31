'use server';
/** Server actions used by portal and admin pages. */
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  loginCustomer, issueCustomerSession, registerCustomer, logout,
  loginAdmin, issueAdminSession,
} from '@/modules/auth/service';
import { initiatePayment } from '@/modules/payments/service';
import { devCompletePayment } from '@/modules/payments/service';
import {
  requirePermission, requireCustomer,
} from '@/modules/auth/service';

export async function loginAction(formData: FormData) {
  const phone = String(formData.get('phone') ?? '');
  const password = String(formData.get('password') ?? '');
  const customer = await loginCustomer({ phone, password });
  await issueCustomerSession(customer.id, customer.phone);
  redirect('/portal');
}

export async function registerAction(formData: FormData) {
  const customer = await registerCustomer({
    phone: String(formData.get('phone') ?? ''),
    password: String(formData.get('password') ?? ''),
    email: (formData.get('email') as string) || undefined,
  });
  await issueCustomerSession(customer.id, customer.phone);
  redirect('/portal');
}

export async function adminLoginAction(formData: FormData) {
  const email = String(formData.get('email') ?? '');
  const password = String(formData.get('password') ?? '');
  const { admin, roles } = await loginAdmin({ email, password });
  await issueAdminSession({ id: admin.id, email: admin.email }, roles);
  redirect('/admin');
}

export async function logoutAction() {
  await logout('all');
  redirect('/login');
}

export async function buyPackageAction(formData: FormData) {
  const session = await requireCustomer();
  const r = await initiatePayment({
    customerId: session.sub,
    phone: String(formData.get('phone') ?? session.phone),
    packageId: String(formData.get('packageId') ?? ''),
    idempotencyKey: undefined,
  });
  revalidatePath('/portal/packages');
  redirect(`/portal/packages?payment=${r.payment.id}`);
}

export async function devCompleteAction(formData: FormData) {
  await devCompletePayment(String(formData.get('paymentId') ?? ''));
  revalidatePath('/portal/packages');
  revalidatePath('/portal');
}

export async function adminAction(formData: FormData) {
  // Generic admin command dispatcher from forms: /admin pages post here.
  const permission = String(formData.get('__permission') ?? '');
  await requirePermission(permission);
  const action = String(formData.get('__action') ?? '');
  const module = action.split(':')[0];
  const op = action.split(':')[1] ?? '';
  const id = String(formData.get('id') ?? '');

  switch (module) {
    case 'settings': {
      const { setSetting } = await import('@/modules/settings/service');
      const key = String(formData.get('key') ?? '');
      const raw = String(formData.get('value') ?? '');
      let value: unknown = raw;
      try { value = JSON.parse(raw); } catch { /* plain string/number stays */ }
      if (/^\d+(\.\d+)?$/.test(raw)) value = Number(raw);
      await setSetting(key, value, 'admin-form');
      break;
    }
    case 'payment-config': {
      const { updateProviderConfig } = await import('@/modules/payments/service');
      const { requirePermission: rp } = await import('@/modules/auth/service');
      const admin = await rp('payment.config');
      await updateProviderConfig({
        environment: (formData.get('environment') as string) || undefined,
        consumerKey: (formData.get('consumerKey') as string) || undefined,
        consumerSecret: (formData.get('consumerSecret') as string) || undefined,
        shortcode: (formData.get('shortcode') as string) || undefined,
        passkey: (formData.get('passkey') as string) || undefined,
        callbackUrl: (formData.get('callbackUrl') as string) || undefined,
      }, admin.sub);
      break;
    }
    case 'template': {
      const { markTemplate } = await import('@/modules/notifications/service');
      await markTemplate(String(formData.get('key') ?? ''), {
        body: String(formData.get('body') ?? ''),
        subject: (formData.get('subject') as string) || undefined,
      }, 'admin-form');
      break;
    }
    case 'package': {
      const { requirePermission: rp } = await import('@/modules/auth/service');
      const admin = await rp('package.write');
      const { createPackage, updatePackage } = await import('@/modules/packages/service');
      const payload = {
        name: String(formData.get('name') ?? ''),
        description: (formData.get('description') as string) || undefined,
        priceKes: Number(formData.get('priceKes') ?? 0),
        durationDays: Number(formData.get('durationDays') ?? 1),
        maxDevices: Number(formData.get('maxDevices') ?? 1),
        priority: Number(formData.get('priority') ?? 3),
        policyId: (formData.get('policyId') as string) || null,
        status: (formData.get('status') as 'DRAFT' | 'ACTIVE' | 'RETIRED') || 'ACTIVE',
      };
      if (op === 'create') await createPackage(payload, admin.sub);
      if (op === 'update') await updatePackage(id, payload, admin.sub);
      break;
    }
    case 'policy': {
      const { requirePermission: rp } = await import('@/modules/auth/service');
      const admin = await rp('policy.write');
      const { createPolicy, updatePolicy } = await import('@/modules/policies/service');
      const payload = {
        name: String(formData.get('name') ?? ''),
        downstreamKbps: Number(formData.get('downstreamKbps') ?? 1024),
        upstreamKbps: Number(formData.get('upstreamKbps') ?? 1024),
        dataAllowanceMB: formData.get('dataAllowanceMB') ? Number(formData.get('dataAllowanceMB')) : null,
        postFupDownstreamKbps: formData.get('postFupDownstreamKbps') ? Number(formData.get('postFupDownstreamKbps')) : undefined,
        postFupUpstreamKbps: formData.get('postFupUpstreamKbps') ? Number(formData.get('postFupUpstreamKbps')) : undefined,
        fupResetPolicy: (formData.get('fupResetPolicy') as string) || 'SUBSCRIPTION_PERIOD',
        expiryBehaviour: (formData.get('expiryBehaviour') as string) || 'DEACTIVATE',
        graceMinutes: Number(formData.get('graceMinutes') ?? 0),
      };
      if (op === 'create') await createPolicy(payload, admin.sub);
      if (op === 'update') await updatePolicy(id, payload, admin.sub);
      break;
    }
    case 'router': {
      const { requirePermission: rp } = await import('@/modules/auth/service');
      const admin = await rp('router.manage');
      const { createRouter, requestHealthCheck, requestSync } = await import('@/modules/routers/service');
      if (op === 'create') {
        await createRouter({
          key: String(formData.get('key') ?? ''),
          name: String(formData.get('name') ?? ''),
          vendor: String(formData.get('vendor') ?? ''),
          model: (formData.get('model') as string) || undefined,
          address: String(formData.get('address') ?? ''),
          apiPort: Number(formData.get('apiPort') ?? 0),
          adapterType: String(formData.get('adapterType') ?? 'simulated'),
          credentials: {
            username: String(formData.get('username') ?? 'admin'),
            password: String(formData.get('password') ?? ''),
          },
        }, admin.sub);
      } else if (op === 'health-check') {
        await requestHealthCheck(id, admin.sub);
      } else if (op === 'sync') {
        await requestSync(id, admin.sub);
      }
      break;
    }
    case 'job': {
      const { runJob, jobOutboxRelay, jobExpiry, jobFup, jobNetworkReconcile, jobPaymentReconcile } = await import('@/modules/jobs/scheduler');
      const map: Record<string, () => Promise<Record<string, unknown>>> = {
        'outbox-relay': jobOutboxRelay, expiry: jobExpiry, fup: jobFup,
        'network-reconcile': jobNetworkReconcile, 'payment-reconcile': jobPaymentReconcile,
      };
      const fn = map[id];
      if (fn) await runJob(id as never, fn, 'MANUAL');
      break;
    }
    case 'alert': {
      const { acknowledgeAlert, resolveAlert } = await import('@/modules/alerts/service');
      const { requirePermission: rp } = await import('@/modules/auth/service');
      const admin = await rp('alert.manage');
      if (op === 'ack') await acknowledgeAlert(id, admin.sub);
      if (op === 'resolve') await resolveAlert(id);
      break;
    }
  }
  revalidatePath('/admin');
  revalidatePath('/admin/' + (formData.get('__path') ?? ''));
}
