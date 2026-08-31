/**
 * Password hashing (spec §40).
 * Primary: Argon2id via @node-rs/argon2 (prebuilt native).
 * Fallback: scrypt (memory-hard, in node:crypto) when the native module is
 * unavailable — hash strings are self-describing so verification always
 * picks the right algorithm.
 */
import { randomBytes, scrypt as _scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(_scrypt) as (p: string | Buffer, s: Buffer, k: number) => Promise<Buffer>;

const ARGON2_OPTS = {
  memoryCost: 19_456,      // 19 MiB (OWASP minimum)
  timeCost: 2,
  parallelism: 1,
};

let argon2: typeof import('@node-rs/argon2') | null | undefined;
async function loadArgon2() {
  if (argon2 === undefined) {
    try { argon2 = await import('@node-rs/argon2'); }
    catch { argon2 = null; }
  }
  return argon2;
}

export async function hashPassword(password: string): Promise<string> {
  const a = await loadArgon2();
  if (a) return a.hash(password, ARGON2_OPTS);
  // scrypt fallback — $scrypt$N$r$p$salt$hash
  const salt = randomBytes(16);
  const N = 2 ** 15, r = 8, p = 1;
  const derived = (await scrypt(password, salt, 64)) as unknown as Buffer;
  return `$scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    if (hash.startsWith('$scrypt$')) {
      const [, , Ns, rs, ps, saltB64, hashB64] = hash.split('$');
      const salt = Buffer.from(saltB64, 'base64');
      const expected = Buffer.from(hashB64, 'base64');
      const derived = (await scrypt(password, salt, expected.length)) as unknown as Buffer;
      return derived.length === expected.length && timingSafeEqual(derived, expected);
    }
    const a = await loadArgon2();
    if (!a) throw new Error('argon2 unavailable and hash is not scrypt');
    return a.verify(hash, password);
  } catch {
    return false;
  }
}

/** Password strength gate for customer/admin registration. */
export function assertPasswordStrength(password: string): void {
  if (password.length < 8) throw new Error('Password must be at least 8 characters');
  if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
    throw new Error('Password must contain letters and numbers');
  }
}
