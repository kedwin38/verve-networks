import { describe, it, expect } from 'vitest';
import { evaluateFup, shouldResetFup } from './fup';

const POLICY = {
  dataAllowanceBytes: 100n * 1_048_576n,     // 100 MB
  warnPct: [80, 90],
  postFupDownstreamKbps: 512,
  postFupUpstreamKbps: 256,
  resetPolicy: 'SUBSCRIPTION_PERIOD' as const,
};

describe('FUP engine (spec §22–24, §103)', () => {
  it('NORMAL below warn thresholds', () => {
    const r = evaluateFup(10n * 1_048_576n, 'NORMAL', POLICY);
    expect(r.status).toBe('NORMAL');
    expect(r.usedPct).toBe(10);
    expect(r.changed).toBe(false);
  });

  it('WARNING at 80% and 90% with already-fired dedupe', () => {
    const r80 = evaluateFup(80n * 1_048_576n, 'NORMAL', POLICY);
    expect(r80.status).toBe('WARNING');
    expect(r80.warningsToFire).toEqual([80]);
    // 80% already alerted → no duplicate warning
    const r80b = evaluateFup(81n * 1_048_576n, 'WARNING', POLICY, [80]);
    expect(r80b.warningsToFire).toEqual([]);
    // crossing 90% fires only the new threshold
    const r90 = evaluateFup(90n * 1_048_576n, 'WARNING', POLICY, [80]);
    expect(r90.status).toBe('WARNING');
    expect(r90.warningsToFire).toEqual([90]);
  });

  it('FUP_REACHED at 100%+', () => {
    const r = evaluateFup(101n * 1_048_576n, 'WARNING', POLICY);
    expect(r.status).toBe('FUP_REACHED');
    expect(r.changed).toBe(true);
  });

  it('unlimited plans never throttle', () => {
    const r = evaluateFup(999n * 1_048_576n, 'NORMAL', { ...POLICY, dataAllowanceBytes: null });
    expect(r.status).toBe('NORMAL');
    expect(r.usedPct).toBeNull();
  });

  it('reset semantics are policy-driven (spec §24)', () => {
    const start = new Date('2026-08-01T00:00:00Z');
    expect(shouldResetFup({ ...POLICY, resetPolicy: 'NONE' }, start, new Date('2026-09-01'))).toBe(false);
    expect(shouldResetFup({ ...POLICY, resetPolicy: 'DAILY' }, start, new Date('2026-08-02T00:00:01Z'))).toBe(true);
    expect(shouldResetFup({ ...POLICY, resetPolicy: 'DAILY' }, start, new Date('2026-08-01T12:00:00Z'))).toBe(false);
    expect(shouldResetFup({ ...POLICY, resetPolicy: 'MONTHLY' }, start, new Date('2026-09-01T00:00:00Z'))).toBe(true);
    // renewal always resets
    expect(shouldResetFup(POLICY, start, new Date('2026-08-02'), true)).toBe(true);
  });
});
