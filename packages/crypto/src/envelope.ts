/**
 * Field-level envelope encryption (spec §39).
 * Neon encrypts storage at rest but has no column crypto, and Vercel KMS is
 * signing-only — so sensitive DB fields are sealed with AES-256-GCM:
 *
 *   plaintext ──DEK(CEK)──▶ ciphertext
 *   DEK ──MASTER_KEY──▶ wrapped key stored alongside
 *
 * Bundle format (JSON string stored in the column):
 *   { v: 1, k: "dkId", iv: b64, tag: b64, ct: b64, wk: b64, alg: "A256GCM" }
 *
 * Master keys come from env (MASTER_KEY, MASTER_KEY_V2 …). Writes always use
 * the newest key; reads try newest-first then fall back — enabling online
 * rotation via a re-encryption sweep.
 */
import {
  createCipheriv, createDecipheriv, createHash, randomBytes, createHmac,
  createPrivateKey, createPublicKey, sign as edSign, verify as edVerify,
  generateKeyPairSync, timingSafeEqual,
} from 'node:crypto';

export interface SecretBundle {
  v: 1;
  k: string;          // data-key id
  iv: string;         // base64
  tag: string;        // base64
  ct: string;         // base64 ciphertext
  wk: string;         // base64 wrapped DEK (encrypted with master key)
  alg: 'A256GCM';
}

export class Keyring {
  private keys: { id: string; key: Buffer }[] = [];

  /** Register a master key: version id + base64 32-byte key material. */
  addVersion(id: string, base64Key: string): this {
    const buf = Buffer.from(base64Key, 'base64');
    if (buf.length !== 32) throw new Error(`Master key ${id} must be 32 bytes (base64 of 32B), got ${buf.length}`);
    this.keys.push({ id, key: buf });
    return this;
  }

  /** Load from env-style map, e.g. { MASTER_KEY: '…', MASTER_KEY_V2: '…' }. */
  static fromEnv(env: Record<string, string | undefined>): Keyring {
    const kr = new Keyring();
    const entries: [string, string | undefined][] = [
      ['MASTER_KEY', env.MASTER_KEY],
      ['MASTER_KEY_V2', env.MASTER_KEY_V2],
      ['MASTER_KEY_V3', env.MASTER_KEY_V3],
    ];
    entries.forEach(([name, val], idx) => {
      if (val) kr.addVersion(`${idx + 1}`, val);
    });
    return kr;
  }

  get newest(): { id: string; key: Buffer } {
    if (this.keys.length === 0) {
      throw new Error(
        'No MASTER_KEY configured. Set MASTER_KEY to base64 of 32 random bytes: ' +
        'node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"',
      );
    }
    return this.keys[this.keys.length - 1];
  }

  byId(id: string): Buffer | undefined {
    return this.keys.find((k) => k.id === id)?.key;
  }

  get versionCount(): number { return this.keys.length; }
}

// ── DEK wrap/unwrap (AES-256-GCM with master key) ─────────────────────────────
function wrapDek(master: Buffer, dek: Buffer, dkId: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', master, iv);
  const ct = Buffer.concat([cipher.update(dek), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({ dkId, iv: iv.toString('base64'), tag: tag.toString('base64'), ct: ct.toString('base64') });
}

function unwrapDek(master: Buffer, wrappedJson: string): Buffer {
  const w = JSON.parse(wrappedJson) as { ct: string; iv: string; tag: string };
  const decipher = createDecipheriv('aes-256-gcm', master, Buffer.from(w.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(w.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(w.ct, 'base64')), decipher.final()]);
}

// ── Public API ────────────────────────────────────────────────────────────────
export function sealSecret(keyring: Keyring, plaintext: string): string {
  const dek = randomBytes(32);
  const master = keyring.newest;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', dek, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const bundle: SecretBundle = {
    v: 1, k: master.id,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
    wk: wrapDek(master.key, dek, master.id),
    alg: 'A256GCM',
  };
  return JSON.stringify(bundle);
}

export function openSecret(keyring: Keyring, bundleJson: string): string {
  const b = JSON.parse(bundleJson) as SecretBundle;
  const master = keyring.byId(b.k) ?? (() => { throw new Error(`Master key version ${b.k} not configured`); })();
  const dek = unwrapDek(master, b.wk);
  const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(b.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(b.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(b.ct, 'base64')), decipher.final()]).toString('utf8');
}

/** Convenience: seal a JSON-able object. */
export const sealJson = (kr: Keyring, obj: unknown) => sealSecret(kr, JSON.stringify(obj));
export const openJson = <T>(kr: Keyring, bundle: string): T => JSON.parse(openSecret(kr, bundle)) as T;

// ── Ed25519 agent identity keys (enrollment) ─────────────────────────────────
export interface Ed25519KeyPair { publicKeyBase64: string; privateKeyBase64: string; }

export function generateAgentKeypair(): Ed25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKeyBase64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKeyBase64: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

export function ed25519Sign(privateKeyBase64: string, data: string): string {
  const priv = createPrivateKey({
    key: Buffer.from(privateKeyBase64, 'base64'), format: 'der', type: 'pkcs8',
  });
  return edSign(null, Buffer.from(data), priv).toString('base64');
}

export function ed25519Verify(publicKeyBase64: string, data: string, sigBase64: string): boolean {
  try {
    const pub = createPublicKey({
      key: Buffer.from(publicKeyBase64, 'base64'), format: 'der', type: 'spki',
    });
    return edVerify(null, Buffer.from(data), pub, Buffer.from(sigBase64, 'base64'));
  } catch { return false; }
}

// ── HMAC helper (webhook/agent payload signatures) ───────────────────────────
export const hmacSha256 = (secret: string, data: string): string =>
  createHmac('sha256', secret).update(data).digest('base64');

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export const sha256Hex = (data: string): string => createHash('sha256').update(data).digest('hex');
