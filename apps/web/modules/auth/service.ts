/**
 * Authentication (spec §38–40, §82):
 *  - customers: phone+password, Argon2id, JWT (JWE-style HS256) in HttpOnly cookie
 *  - admins: email+password, RBAC permissions from role matrix
 *  - lockout, rate limiting, audit hooks
 */
import { cookies } from 'next/headers';
import { randomUUID } from 'node:crypto';
import {
  AuthError, ForbiddenError, NotFoundError, ValidationError,
} from '@isp-os/contracts';
import type { AdminJwt, CustomerJwt, JwtPayload } from '@isp-os/crypto';
import {
  assertPasswordStrength, hashPassword, signJwt, verifyJwt, verifyPassword,
} from '@isp-os/crypto';
import { isKenyanPhone, normalizePhone } from '@isp-os/domain';
import { prisma } from '@/infrastructure/db';
import { env } from '@/infrastructure/config';
import { getNumber } from '@/modules/settings/service';

export const CUSTOMER_COOKIE = 'ispos_customer';
export const ADMIN_COOKIE = 'ispos_admin';

// ── customers ────────────────────────────────────────────────────────────────
export async function registerCustomer(input: { phone: string; password: string; email?: string }) {
  if (!isKenyanPhone(input.phone)) throw new ValidationError('Valid Kenyan phone number required');
  assertPasswordStrength(input.password);
  const phone = normalizePhone(input.phone);
  const existing = await prisma.customer.findUnique({ where: { phone } });
  if (existing) throw new ValidationError('An account with this phone number already exists');

  const count = await prisma.customer.count();
  const customer = await prisma.customer.create({
    data: {
      customerNumber: `CUST-${String(count + 1).padStart(6, '0')}`,
      phone,
      email: input.email,
      status: 'ACTIVE',
      accountType: 'REGISTERED',
      credential: { create: { passwordHash: await hashPassword(input.password) } },
    },
  });
  return customer;
}

export async function loginCustomer(input: { phone: string; password: string }) {
  const phone = normalizePhone(input.phone);
  const maxAttempts = await getNumber('security.customerLockoutAttempts', 5);
  const lockMinutes = await getNumber('security.customerLockoutMinutes', 15);

  const customer = await prisma.customer.findUnique({
    where: { phone }, include: { credential: true },
  });
  if (!customer?.credential) throw new AuthError('Invalid phone or password');
  if (customer.status === 'BLOCKED' || customer.status === 'DELETED') throw new ForbiddenError('Account blocked');
  if (customer.credential.lockedUntil && customer.credential.lockedUntil > new Date()) {
    throw new AuthError('Account temporarily locked — try again later');
  }

  const valid = await verifyPassword(input.password, customer.credential.passwordHash);
  if (!valid) {
    const failed = customer.credential.failedAttempts + 1;
    await prisma.userCredential.update({
      where: { customerId: customer.id },
      data: {
        failedAttempts: failed,
        lockedUntil: failed >= maxAttempts ? new Date(Date.now() + lockMinutes * 60_000) : null,
      },
    });
    throw new AuthError('Invalid phone or password');
  }

  await prisma.userCredential.update({
    where: { customerId: customer.id }, data: { failedAttempts: 0, lockedUntil: null },
  });
  await prisma.customer.update({ where: { id: customer.id }, data: { lastLoginAt: new Date() } });
  return customer;
}

export async function issueCustomerSession(customerId: string, phone: string) {
  const payload: CustomerJwt = {
    kind: 'customer', sub: customerId, phone,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 7 * 86_400,
  };
  const token = signJwt(payload, env.AUTH_SECRET);
  const jar = await cookies();
  jar.set(CUSTOMER_COOKIE, token, {
    httpOnly: true, secure: env.isProd, sameSite: 'lax', path: '/',
    maxAge: 7 * 86_400,
  });
}

// ── admins ───────────────────────────────────────────────────────────────────
export async function loginAdmin(input: { email: string; password: string }) {
  const admin = await prisma.adminUser.findUnique({
    where: { email: input.email.toLowerCase().trim() },
    include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } },
  });
  if (!admin || !admin.isActive) throw new AuthError('Invalid email or password');
  const valid = await verifyPassword(input.password, admin.passwordHash);
  if (!valid) throw new AuthError('Invalid email or password');

  await prisma.adminUser.update({ where: { id: admin.id }, data: { lastLoginAt: new Date() } });
  const permissions = new Set<string>();
  const roles: string[] = [];
  for (const ar of admin.roles) {
    roles.push(ar.role.name);
    for (const rp of ar.role.permissions) permissions.add(rp.permission.key);
  }
  return { admin, roles, permissions: [...permissions] };
}

export async function issueAdminSession(admin: { id: string; email: string }, roles: string[]) {
  const payload: AdminJwt = {
    kind: 'admin', sub: admin.id, email: admin.email, roles,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 15 * 60,
  };
  const token = signJwt(payload, env.AUTH_SECRET);
  const jar = await cookies();
  jar.set(ADMIN_COOKIE, token, {
    httpOnly: true, secure: env.isProd, sameSite: 'lax', path: '/',
    maxAge: 15 * 60,
  });
}

export async function logout(kind: 'customer' | 'admin' | 'all' = 'all') {
  const jar = await cookies();
  if (kind === 'customer' || kind === 'all') jar.delete(CUSTOMER_COOKIE);
  if (kind === 'admin' || kind === 'all') jar.delete(ADMIN_COOKIE);
}

// ── current principals ───────────────────────────────────────────────────────
export async function getCustomerSession(): Promise<CustomerJwt | null> {
  const jar = await cookies();
  const token = jar.get(CUSTOMER_COOKIE)?.value;
  if (!token) return null;
  const payload = verifyJwt<CustomerJwt>(token, env.AUTH_SECRET);
  return payload?.kind === 'customer' ? payload : null;
}

export async function requireCustomer(): Promise<CustomerJwt> {
  const s = await getCustomerSession();
  if (!s) throw new AuthError();
  return s;
}

export async function getAdminSession(): Promise<AdminJwt | null> {
  const jar = await cookies();
  const token = jar.get(ADMIN_COOKIE)?.value;
  if (!token) return null;
  const payload = verifyJwt<AdminJwt>(token, env.AUTH_SECRET);
  return payload?.kind === 'admin' ? payload : null;
}

export async function requireAdmin(): Promise<AdminJwt> {
  const s = await getAdminSession();
  if (!s) throw new AuthError('Admin authentication required');
  return s;
}

/** RBAC guard — verifies the admin holds a permission (spec §38, §83). */
export async function requirePermission(permission: string): Promise<AdminJwt> {
  const s = await requireAdmin();
  const admin = await prisma.adminUser.findUnique({
    where: { id: s.sub },
    include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } },
  });
  if (!admin?.isActive) throw new AuthError('Admin no longer active');
  const has = admin.roles.some((ar) => ar.role.permissions.some((rp) => rp.permission.key === permission));
  if (!has) throw new ForbiddenError(permission);
  return { ...s, roles: admin.roles.map((ar) => ar.role.name) };
}

export async function adminPermissions(adminId: string): Promise<string[]> {
  const admin = await prisma.adminUser.findUnique({
    where: { id: adminId },
    include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } },
  });
  if (!admin) throw new NotFoundError('AdminUser', adminId);
  const set = new Set<string>();
  for (const ar of admin.roles) for (const rp of ar.role.permissions) set.add(rp.permission.key);
  return [...set];
}

export function verifyToken<T extends JwtPayload>(token: string): T | null {
  return verifyJwt<T>(token, env.AUTH_SECRET);
}

export const newId = randomUUID;
