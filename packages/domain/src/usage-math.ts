/**
 * Usage accounting math (spec §20–21, §96).
 * Handles monotonic router counters, wraparound, and reconciliation tolerance.
 */

/** Delta between two cumulative counters, treating 64-bit wraparound. */
export function counterDelta(prev: bigint, curr: bigint, bits = 64): bigint {
  if (curr >= prev) return curr - prev;
  const wrap = 1n << BigInt(bits);
  return wrap - prev + curr;    // counter wrapped
}

export interface UsageTotals { download: bigint; upload: bigint; }

export function totalBytes(t: UsageTotals): bigint {
  return t.download + t.upload;
}

/** Merge a usage delta into session totals (never negative). */
export function applyDelta(session: UsageTotals, delta: UsageTotals): UsageTotals {
  return {
    download: session.download + (delta.download < 0n ? 0n : delta.download),
    upload: session.upload + (delta.upload < 0n ? 0n : delta.upload),
  };
}

export const RECONCILIATION_TOLERANCE_PCT = 5;

/**
 * Compare usage from multiple sources (AAA / router / DB — spec §21).
 * Returns null when consistent, or a flag payload when discrepancy exceeds tolerance.
 */
export function reconcileUsage(
  sources: Record<string, bigint>,
  tolerancePct = RECONCILIATION_TOLERANCE_PCT,
): { consistent: boolean; flag?: { sources: Record<string, string>; spreadPct: number } } {
  const values = Object.entries(sources).filter(([, v]) => v >= 0n);
  if (values.length < 2) return { consistent: true };
  let min = values[0][1], max = values[0][1];
  for (const [, v] of values) { if (v < min) min = v; if (v > max) max = v; }
  if (min === 0n) return { consistent: true };
  const spreadPct = Number(((max - min) * 100n) / min);
  if (spreadPct > tolerancePct) {
    const str: Record<string, string> = {};
    for (const [k, v] of values) str[k] = v.toString();
    return { consistent: false, flag: { sources: str, spreadPct } };
  }
  return { consistent: true };
}

/** Human-readable byte formatting for UI. */
export function formatBytes(bytes: bigint | number): string {
  const n = typeof bytes === 'bigint' ? Number(bytes) : bytes;
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}
