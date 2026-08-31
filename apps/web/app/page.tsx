import { redirect } from 'next/navigation';
import { getCustomerSession, getAdminSession } from '@/modules/auth/service';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const [customer, admin] = await Promise.all([getCustomerSession(), getAdminSession()]);
  if (admin) redirect('/admin');
  if (customer) redirect('/portal');
  redirect('/login');
}
