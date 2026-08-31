/**
 * M-Pesa Daraja domain logic — pure parsing/validation (spec §14, §84).
 * HTTP lives in the adapter; this module is fully unit-testable.
 */

export const KENYAN_PHONE_RE = /^(?:\+254|254|0)([17]\d{8})$/;

/** Normalize any accepted Kenyan mobile form to 2547XXXXXXXX / 2541XXXXXXXX. */
export function normalizePhone(phone: string): string {
  const m = KENYAN_PHONE_RE.exec(phone.trim());
  if (!m) throw new Error(`Invalid Kenyan phone number: ${phone}`);
  return `254${m[1]}`;
}

export function isKenyanPhone(phone: string): boolean {
  try { normalizePhone(phone); return true; } catch { return false; }
}

export interface StkCallbackParsed {
  checkoutRequestId: string;
  merchantRequestId: string;
  resultCode: number;
  resultDesc: string;
  amount?: number;
  receipt?: string;
  transactionDate?: string;
  phone?: string;
}

/** Parse Daraja STK callback body → typed result. Returns null on malformed input. */
export function parseStkCallback(body: unknown): StkCallbackParsed | null {
  if (!body || typeof body !== 'object') return null;
  const stk = (body as Record<string, any>)?.Body?.stkCallback;
  if (!stk || typeof stk.CheckoutRequestID !== 'string') return null;

  const items: { Name: string; Value?: unknown }[] = Array.isArray(stk.CallbackMetadata?.Item)
    ? stk.CallbackMetadata.Item
    : [];

  const get = (name: string) => items.find((i) => i.Name === name)?.Value;

  return {
    checkoutRequestId: stk.CheckoutRequestID,
    merchantRequestId: String(stk.MerchantRequestID ?? ''),
    resultCode: Number(stk.ResultCode),
    resultDesc: String(stk.ResultDesc ?? ''),
    amount: get('Amount') != null ? Number(get('Amount')) : undefined,
    receipt: get('MpesaReceiptNumber') != null ? String(get('MpesaReceiptNumber')) : undefined,
    transactionDate: get('TransactionDate') != null ? String(get('TransactionDate')) : undefined,
    phone: get('PhoneNumber') != null ? String(get('PhoneNumber')) : undefined,
  };
}

export interface CallbackVerification {
  ok: boolean;
  reason?: string;
}

/**
 * Validate a parsed callback against our own attempt record (spec §84):
 * reference must match, amount must match exactly, receipt must be present on success.
 */
export function verifyCallbackAgainstAttempt(
  parsed: StkCallbackParsed,
  attempt: { providerRef: string | null; amountKes: number; receipt: string | null; verified: boolean },
  expectedAmount: number,
): CallbackVerification {
  if (!attempt.providerRef || attempt.providerRef !== parsed.checkoutRequestId) {
    return { ok: false, reason: 'CHECKOUT_REF_MISMATCH' };
  }
  if (attempt.receipt && attempt.verified) {
    return { ok: true, reason: 'ALREADY_PROCESSED' };   // idempotent duplicate (spec §81)
  }
  if (parsed.resultCode !== 0) return { ok: true };      // failure callbacks are final
  if (parsed.amount != null && parsed.amount !== expectedAmount) {
    return { ok: false, reason: 'AMOUNT_MISMATCH' };
  }
  if (!parsed.receipt) return { ok: false, reason: 'MISSING_RECEIPT' };
  return { ok: true };
}

/** Timestamp YYYYMMDDHHmmss (UTC) → ISO. */
export function darajaTimestampToISO(ts: string): string {
  if (!/^\d{14}$/.test(ts)) return new Date().toISOString();
  return new Date(Date.UTC(
    Number(ts.slice(0, 4)), Number(ts.slice(4, 6)) - 1, Number(ts.slice(6, 8)),
    Number(ts.slice(8, 10)), Number(ts.slice(10, 12)), Number(ts.slice(12, 14)),
  )).toISOString();
}
