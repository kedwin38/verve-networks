import { describe, it, expect } from 'vitest';
import { counterDelta, applyDelta, reconcileUsage, formatBytes } from './usage-math';

describe('usage math (spec §20–21, §96)', () => {
  it('counter deltas are monotonic-safe', () => {
    expect(counterDelta(100n, 250n)).toBe(150n);
    expect(counterDelta(250n, 250n)).toBe(0n);
  });

  it('handles 64-bit counter wraparound', () => {
    const max = (1n << 64n) - 1n;
    expect(counterDelta(max - 10n, 15n)).toBe(26n);    // wrapped past 2^64
  });

  it('applyDelta never goes negative', () => {
    const r = applyDelta({ download: 1000n, upload: 500n }, { download: -50n, upload: 10n });
    expect(r.download).toBe(1000n);
    expect(r.upload).toBe(510n);
  });

  it('flags USAGE_RECONCILIATION_REQUIRED beyond tolerance (spec §21)', () => {
    const ok = reconcileUsage({ aaa: 8_400_000_000n, router: 8_500_000_000n });   // ~1.2% spread
    expect(ok.consistent).toBe(true);
    const bad = reconcileUsage({ aaa: 8_400_000_000n, router: 8_700_000_000n, db: 7_900_000_000n });
    expect(bad.consistent).toBe(false);
    expect(bad.flag?.sources.aaa).toBe('8400000000');
    expect(bad.flag!.spreadPct).toBeGreaterThan(5);
  });

  it('formatBytes renders human units', () => {
    expect(formatBytes(500n)).toBe('500 B');
    expect(formatBytes(5_500_000_000n)).toBe('5.1 GB');
  });
});
