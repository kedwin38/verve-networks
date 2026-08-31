import { describe, it, expect } from 'vitest';
import { Keyring, sealSecret, openSecret, sealJson, openJson, hmacSha256, safeEqual } from './envelope';
import { hashPassword, verifyPassword } from './password';
import { signJwt, verifyJwt } from './jwt';
import type { AgentJwt } from './jwt';
import { redact, maskPhone, maskMac } from './redact';

const KEY1 = Buffer.alloc(32, 1).toString('base64');
const KEY2 = Buffer.alloc(32, 2).toString('base64');

describe('envelope encryption (spec §39)', () => {
  it('round-trips secrets', () => {
    const kr = new Keyring().addVersion('1', KEY1);
    const bundle = sealSecret(kr, 'router-super-secret');
    expect(JSON.parse(bundle).ct).not.toContain('router-super-secret');
    expect(openSecret(kr, bundle)).toBe('router-super-secret');
  });

  it('supports key rotation: new key reads old bundles (spec §16 rotation)', () => {
    const kr1 = new Keyring().addVersion('1', KEY1);
    const bundle = sealSecret(kr1, 'legacy-secret');
    const kr2 = new Keyring().addVersion('1', KEY1).addVersion('2', KEY2);
    expect(openSecret(kr2, bundle)).toBe('legacy-secret');
    // writes now use newest key
    expect(JSON.parse(sealSecret(kr2, 'x')).k).toBe('2');
  });

  it('seals JSON objects (router credentials)', () => {
    const kr = new Keyring().addVersion('1', KEY1);
    const b = sealJson(kr, { username: 'admin', password: 'p@ss' });
    expect(b).not.toContain('p@ss');
    expect(openJson<{ password: string }>(kr, b).password).toBe('p@ss');
  });

  it('tampered ciphertext fails auth (GCM tag)', () => {
    const kr = new Keyring().addVersion('1', KEY1);
    const b = JSON.parse(sealSecret(kr, 'data'));
    b.ct = Buffer.from('tampered').toString('base64');
    expect(() => openSecret(kr, JSON.stringify(b))).toThrow();
  });

  it('rejects wrong key sizes', () => {
    expect(() => new Keyring().addVersion('1', 'too-short')).toThrow(/32 bytes/);
  });
});

describe('password hashing (spec §40)', () => {
  it('hashes and verifies (argon2id or scrypt fallback)', async () => {
    const hash = await hashPassword('C0rrect-Horse1');
    expect(hash).not.toContain('C0rrect-Horse1');
    expect(await verifyPassword('C0rrect-Horse1', hash)).toBe(true);
    expect(await verifyPassword('wrong', hash)).toBe(false);
  });
});

describe('JWT (HS256)', () => {
  const secret = 'a'.repeat(32);
  it('signs and verifies payloads', () => {
    const token = signJwt({ kind: 'agent', sub: 'a1', name: 'nga', ver: 1, iat: 1, exp: Math.floor(Date.now() / 1000) + 60 }, secret);
    const payload = verifyJwt<AgentJwt>(token, secret);
    expect(payload?.sub).toBe('a1');
  });
  it('rejects expired tokens', () => {
    const token = signJwt({ kind: 'agent', sub: 'a1', name: 'x', ver: 1, iat: 1, exp: 1 }, secret);
    expect(verifyJwt(token, secret)).toBeNull();
  });
  it('rejects bad signatures', () => {
    const token = signJwt({ kind: 'agent', sub: 'a1', name: 'x', ver: 1, iat: 1, exp: 9999999999 }, 'other-secret');
    expect(verifyJwt(token, secret)).toBeNull();
  });
});

describe('hmac + redaction', () => {
  it('hmac is deterministic and comparable', () => {
    expect(hmacSha256('s', 'data')).toBe(hmacSha256('s', 'data'));
    expect(safeEqual(hmacSha256('s', 'data'), hmacSha256('s', 'data'))).toBe(true);
  });
  it('redacts sensitive keys deeply (spec §39 logs)', () => {
    const out = redact({
      user: 'jane', password: 'x', router: { password: 'y', address: '10.0.0.1' },
      payments: [{ apiKey: 'k', amount: 50 }],
    }) as any;
    expect(out.user).toBe('jane');
    expect(out.password).toBe('[REDACTED]');
    expect(out.router.password).toBe('[REDACTED]');
    expect(out.router.address).toBe('10.0.0.1');
    expect(out.payments[0].apiKey).toBe('[REDACTED]');
    expect(out.payments[0].amount).toBe(50);
  });
  it('masks phone and mac', () => {
    expect(maskPhone('254712345678')).toBe('254712***678');
    expect(maskMac('AA:BB:CC:DD:EE:FF')).toBe('AA:BB:..:FF');
  });
});
