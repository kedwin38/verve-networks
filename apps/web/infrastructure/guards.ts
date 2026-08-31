/** Route-level guards: RBAC, cron secret, agent JWT. */
import { AuthError, ForbiddenError } from '@isp-os/contracts';
import { env } from './config';
import { verifyToken } from '@/modules/auth/service';
import type { AgentJwt } from '@isp-os/crypto';

export async function requirePermissionOrThrow(permission: string) {
  const { requirePermission } = await import('@/modules/auth/service');
  return requirePermission(permission);
}

export async function requireCustomerOrThrow() {
  const { requireCustomer } = await import('@/modules/auth/service');
  return requireCustomer();
}

export function assertCronAuthorized(req: Request): void {
  if (!env.CRON_SECRET) {
    if (env.isProd) throw new ForbiddenError('CRON_SECRET not configured');
    return;                                    // dev convenience
  }
  const auth = req.headers.get('authorization');
  if (auth !== `Bearer ${env.CRON_SECRET}`) throw new AuthError('Invalid cron authorization');
}

export function requireAgent(req: Request): AgentJwt {
  const auth = req.headers.get('authorization');
  if (!auth?.startsWith('Bearer ')) throw new AuthError('Agent token required');
  const payload = verifyToken<AgentJwt>(auth.slice(7));
  if (!payload || payload.kind !== 'agent') throw new AuthError('Invalid agent token');
  return payload;
}
