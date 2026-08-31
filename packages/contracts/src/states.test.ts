import { describe, it, expect } from 'vitest';
import { canTransition, assertTransition, TransitionError, SUBSCRIPTION_TRANSITIONS, PAYMENT_TRANSITIONS } from './states';

describe('state machines (spec §94, §13)', () => {
  it('allows valid subscription transitions', () => {
    expect(canTransition(SUBSCRIPTION_TRANSITIONS, 'PENDING', 'ACTIVE')).toBe(true);
    expect(canTransition(SUBSCRIPTION_TRANSITIONS, 'ACTIVE', 'FUP')).toBe(true);
    expect(canTransition(SUBSCRIPTION_TRANSITIONS, 'FUP', 'ACTIVE')).toBe(true);       // reset restores
    expect(canTransition(SUBSCRIPTION_TRANSITIONS, 'FUP', 'EXPIRED')).toBe(true);      // throttled at expiry
    expect(canTransition(SUBSCRIPTION_TRANSITIONS, 'SUSPENDED', 'ACTIVE')).toBe(true); // reactivate
  });

  it('rejects invalid subscription transitions', () => {
    expect(canTransition(SUBSCRIPTION_TRANSITIONS, 'EXPIRED', 'ACTIVE')).toBe(false);  // terminal — renewal creates new
    expect(canTransition(SUBSCRIPTION_TRANSITIONS, 'CANCELLED', 'ACTIVE')).toBe(false);
    expect(canTransition(SUBSCRIPTION_TRANSITIONS, 'PENDING', 'FUP')).toBe(false);
  });

  it('assertTransition throws typed errors', () => {
    expect(() => assertTransition(SUBSCRIPTION_TRANSITIONS, 'Subscription', 'EXPIRED', 'ACTIVE'))
      .throws(TransitionError);
  });

  it('payment success can only move to REVERSED/REFUNDED', () => {
    expect(canTransition(PAYMENT_TRANSITIONS, 'SUCCESS', 'PENDING')).toBe(false);
    expect(canTransition(PAYMENT_TRANSITIONS, 'SUCCESS', 'REFUNDED')).toBe(true);
    expect(canTransition(PAYMENT_TRANSITIONS, 'PENDING', 'SUCCESS')).toBe(true);
    expect(canTransition(PAYMENT_TRANSITIONS, 'REFUNDED', 'SUCCESS')).toBe(false);
  });
});
