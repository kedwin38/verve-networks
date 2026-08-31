/**
 * Log redaction (spec §39): router passwords, API secrets, M-Pesa credentials
 * and auth tokens must never reach logs. Phones/MACs/IPs are masked.
 */

const SENSITIVE_KEY_RE =
  /(pass(word)?|secret|token|apikey|api_key|authorization|cookie|credential|passkey|privatekey|private_key|mfa)/i;

export function maskPhone(phone?: string | null): string | null | undefined {
  if (!phone) return phone;
  const s = String(phone);
  return s.length <= 4 ? '****' : `${s.slice(0, 6)}***${s.slice(-3)}`;
}

export function maskMac(mac?: string | null): string | null | undefined {
  if (!mac) return mac;
  const parts = String(mac).split(':');
  return parts.length >= 6 ? `${parts.slice(0, 2).join(':')}:..:${parts[5]}` : '**:**';
}

export function maskIp(ip?: string | null): string | null | undefined {
  if (!ip) return ip;
  const m = /^(\d+\.\d+)\.\d+\.(\d+)$/.exec(String(ip));
  return m ? `${m[1]}.x.x` : 'x.x.x.x';
}

/** Deep-clone an object with sensitive keys redacted. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redact(v, depth + 1);
  }
  return out;
}
