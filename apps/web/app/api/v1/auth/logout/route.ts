import { handler, ok } from '@/infrastructure/http';
import { logout } from '@/modules/auth/service';

export const POST = handler('auth.logout', async () => {
  await logout('all');
  return ok({ loggedOut: true });
});
