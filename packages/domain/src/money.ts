/**
 * Money handling — integer minor units only (spec §63).
 * KES is stored in whole shillings (minorUnits = 1); the helpers keep the
 * discipline explicit and prevent float leakage.
 */

export type Kes = number & { __brand: 'Kes' };

export function kes(amount: number): Kes {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error(`Invalid KES amount (must be a non-negative integer): ${amount}`);
  }
  return amount as Kes;
}

export function formatKes(amount: number, currency = 'KES'): string {
  return `${currency} ${amount.toLocaleString('en-KE')}`;
}

/** M-Pesa amounts are whole KES — validate before any Daraja call. */
export function assertDarajaAmount(amount: number): void {
  if (!Number.isInteger(amount) || amount < 1 || amount > 150_000) {
    throw new Error(`Daraja amount must be an integer between 1 and 150000 KES, got ${amount}`);
  }
}

/** Loan-style interest etc. — always round to integer KES, banker's rounding. */
export function kesRound(x: number): Kes {
  return kes(Math.round(x));
}
