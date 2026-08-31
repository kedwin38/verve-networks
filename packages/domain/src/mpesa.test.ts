import { describe, it, expect } from 'vitest';
import { normalizePhone, isKenyanPhone, parseStkCallback, verifyCallbackAgainstAttempt, darajaTimestampToISO, kes, formatKes } from './index';

describe('M-Pesa domain (spec §14, §84, §63)', () => {
  it('normalizes all Kenyan phone forms', () => {
    expect(normalizePhone('0712345678')).toBe('254712345678');
    expect(normalizePhone('+254712345678')).toBe('254712345678');
    expect(normalizePhone('254112345678')).toBe('254112345678');
    expect(isKenyanPhone('0812345678')).toBe(false);
    expect(() => normalizePhone('+255712345678')).toThrow();
  });

  it('parses a successful STK callback body', () => {
    const parsed = parseStkCallback({
      Body: { stkCallback: {
        MerchantRequestID: 'mr-1', CheckoutRequestID: 'ck-1', ResultCode: 0,
        ResultDesc: 'The service request is processed successfully.',
        CallbackMetadata: { Item: [
          { Name: 'Amount', Value: 50 },
          { Name: 'MpesaReceiptNumber', Value: 'ABC123XYZ' },
          { Name: 'PhoneNumber', Value: 254712345678 },
        ] },
      } },
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.checkoutRequestId).toBe('ck-1');
    expect(parsed!.amount).toBe(50);
    expect(parsed!.receipt).toBe('ABC123XYZ');
  });

  it('rejects malformed callback bodies', () => {
    expect(parseStkCallback(null)).toBeNull();
    expect(parseStkCallback({ Body: {} })).toBeNull();
    expect(parseStkCallback({ Body: { stkCallback: { ResultCode: 0 } } })).toBeNull(); // no CheckoutRequestID
  });

  it('verifies callback against our attempt: ref match, amount, receipt (spec §84)', () => {
    const attempt = { providerRef: 'ck-1', amountKes: 50, receipt: null, verified: false };
    const ok = verifyCallbackAgainstAttempt(
      { checkoutRequestId: 'ck-1', merchantRequestId: '', resultCode: 0, resultDesc: '', amount: 50, receipt: 'R1' },
      attempt, 50,
    );
    expect(ok.ok).toBe(true);

    const mismatch = verifyCallbackAgainstAttempt(
      { checkoutRequestId: 'ck-1', merchantRequestId: '', resultCode: 0, resultDesc: '', amount: 5, receipt: 'R1' },
      attempt, 50,
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reason).toBe('AMOUNT_MISMATCH');

    const noReceipt = verifyCallbackAgainstAttempt(
      { checkoutRequestId: 'ck-1', merchantRequestId: '', resultCode: 0, resultDesc: '' },
      attempt, 50,
    );
    expect(noReceipt.reason).toBe('MISSING_RECEIPT');
  });

  it('duplicate processed callbacks are idempotent (spec §81)', () => {
    const done = { providerRef: 'ck-1', amountKes: 50, receipt: 'R1', verified: true };
    const dup = verifyCallbackAgainstAttempt(
      { checkoutRequestId: 'ck-1', merchantRequestId: '', resultCode: 0, resultDesc: '', amount: 50, receipt: 'R1' },
      done, 50,
    );
    expect(dup.ok).toBe(true);
    expect(dup.reason).toBe('ALREADY_PROCESSED');
  });

  it('money stays integer minor units (spec §63)', () => {
    expect(formatKes(2999)).toBe('KES 2,999');
    expect(() => kes(10.5)).toThrow();
    expect(() => kes(-1)).toThrow();
  });

  it('daraja timestamps convert to ISO', () => {
    expect(darajaTimestampToISO('20260829123045')).toBe('2026-08-29T12:30:45.000Z');
  });
});
