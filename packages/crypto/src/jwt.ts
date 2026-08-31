/**
 * Minimal dependency-free HS256 JWT (node:crypto).
 * Payloads are typed per principal kind: customer | admin | agent.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface CustomerJwt {
  kind: 'customer';
  sub: string;            // customerId
  phone: string;
  exp: number;
  iat: number;
}
export interface AdminJwt {
  kind: 'admin';
  sub: string;            // adminUserId
  email: string;
  roles: string[];
  exp: number;
  iat: number;
}
export interface AgentJwt {
  kind: 'agent';
  sub: string;            // agentIdentity id
  name: string;
  siteId?: string | null;
  ver: number;            // tokenVersion — bump to revoke all
  exp: number;
  iat: number;
}
export type JwtPayload = CustomerJwt | AdminJwt | AgentJwt;

const b64u = (buf: Buffer | string) =>
  Buffer.from(buf).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const b64uDecode = (s: string) =>
  Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

export function signJwt(payload: JwtPayload, secret: string): string {
  const header = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify(payload));
  const data = `${header}.${body}`;
  const sig = b64u(createHmac('sha256', secret).update(data).digest());
  return `${data}.${sig}`;
}

export function verifyJwt<T extends JwtPayload>(token: string, secret: string): T | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  const expected = b64u(createHmac('sha256', secret).update(`${header}.${body}`).digest());
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(b64uDecode(body)) as T;
    if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch { return null; }
}

export const SESSION_TTL_SEC = {
  customer: 60 * 60 * 24 * 7,       // 7 days
  admin: 60 * 15,                   // 15 minutes (re-issued on activity)
  agent: 60 * 15,                   // agent re-auths each poll window
};
