/**
 * Payment provider abstraction (spec §2.3, §13–14). Providers are configured
 * from PaymentProviderConfig (admin-editable, encrypted) with env fallback.
 * The domain only sees initiate/verify/refund — M-Pesa specifics live here.
 */
import { ProviderError } from '@isp-os/contracts';
import { cache } from '@/infrastructure/redis';
import { logger } from '@/infrastructure/logger';

export interface ProviderSettings {
  consumerKey: string;
  consumerSecret: string;
  shortcode: string;
  passkey: string;
}

export interface InitiateInput {
  phone: string;                 // 2547XXXXXXXX
  amountKes: number;
  accountReference: string;      // our idempotency/payment key
  description: string;
  callbackUrl: string;
}

export interface InitiateResult {
  providerRef: string | null;    // CheckoutRequestID
  merchantRef: string | null;
  accepted: boolean;
  raw?: unknown;
}

export interface VerifyInput {
  providerRef: string;
  expectedAmountKes: number;
}

export interface VerifyResult {
  confirmed: boolean;
  resultCode: number | null;
  receipt: string | null;
  amount: number | null;
  raw?: unknown;
}

export interface PaymentProvider {
  readonly key: string;
  readonly mode: 'sandbox' | 'production' | 'mock';
  initiate(input: InitiateInput): Promise<InitiateResult>;
  /** Server-side status query — the anti-forgery backstop for callbacks (spec §84). */
  verify(input: VerifyInput): Promise<VerifyResult>;
}

// ── M-Pesa Daraja ─────────────────────────────────────────────────────────────
export class MpesaDarajaProvider implements PaymentProvider {
  readonly key = 'mpesa';
  constructor(
    private readonly settings: ProviderSettings,
    public readonly mode: 'sandbox' | 'production' | 'mock',
    private readonly timeoutMs = 15_000,
  ) {}

  private get baseUrl() {
    return this.mode === 'production'
      ? 'https://api.safaricom.co.ke'
      : 'https://sandbox.safaricom.co.ke';
  }

  private async accessToken(): Promise<string> {
    const cached = await cache.get('mpesa:token');
    if (cached) return cached;
    const auth = Buffer.from(`${this.settings.consumerKey}:${this.settings.consumerSecret}`).toString('base64');
    const res = await fetch(`${this.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new ProviderError(`Daraja auth failed (${res.status})`);
    const json = (await res.json()) as { access_token: string; expires_in: string };
    await cache.set('mpesa:token', json.access_token, Math.max(60, Number(json.expires_in ?? 3599) - 240));
    return json.access_token;
  }

  private async stkPassword(): Promise<{ timestamp: string; password: string }> {
    const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
    const password = Buffer.from(`${this.settings.shortcode}${this.settings.passkey}${timestamp}`).toString('base64');
    return { timestamp, password };
  }

  async initiate(input: InitiateInput): Promise<InitiateResult> {
    if (this.mode === 'mock') return mockInitiate(input);
    const token = await this.accessToken();
    const { timestamp, password } = await this.stkPassword();
    const res = await fetch(`${this.baseUrl}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: this.settings.shortcode,
        Password: password, Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: input.amountKes,
        PartyA: input.phone, PartyB: this.settings.shortcode,
        PhoneNumber: input.phone,
        CallBackURL: input.callbackUrl,
        AccountReference: input.accountReference.slice(0, 12),
        TransactionDesc: input.description.slice(0, 20),
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, string>;
    if (json.ResponseCode === '0') {
      return { providerRef: json.CheckoutRequestID, merchantRef: json.MerchantRequestID, accepted: true, raw: json };
    }
    logger.warn('STK push rejected', { responseCode: json.ResponseCode, description: json.ResponseDescription });
    return { providerRef: null, merchantRef: null, accepted: false, raw: json };
  }

  async verify(input: VerifyInput): Promise<VerifyResult> {
    if (this.mode === 'mock') {
      return { confirmed: true, resultCode: 0, receipt: `MOCK${input.providerRef.slice(-6)}`, amount: input.expectedAmountKes };
    }
    const token = await this.accessToken();
    const { timestamp, password } = await this.stkPassword();
    const res = await fetch(`${this.baseUrl}/mpesa/stkpushquery/v1/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: this.settings.shortcode,
        Password: password, Timestamp: timestamp,
        CheckoutRequestID: input.providerRef,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, string>;
    const code = json.ResultCode !== undefined ? Number(json.ResultCode) : null;
    return {
      confirmed: code === 0,
      resultCode: code,
      receipt: null,
      amount: null,               // Query API returns no amount — amount equality enforced at callback parse
      raw: json,
    };
  }
}

// ── Mock provider (dev/demo without Safaricom credentials) ───────────────────
async function mockInitiate(input: InitiateInput): Promise<InitiateResult> {
  const ref = `MOCK-CK-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  return { providerRef: ref, merchantRef: `MOCK-MR-${Date.now()}`, accepted: true, raw: { mocked: true, phone: input.phone } };
}

export class MockProvider implements PaymentProvider {
  readonly key = 'mock';
  readonly mode = 'mock' as const;
  async initiate(input: InitiateInput) { return mockInitiate(input); }
  async verify(input: VerifyInput) {
    return { confirmed: true, resultCode: 0, receipt: `MOCK${input.providerRef.slice(-6)}`, amount: input.expectedAmountKes };
  }
}
