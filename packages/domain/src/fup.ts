/**
 * FUP decision engine — pure (spec §22–24, §103).
 * thresholds are percentages from policy; never hard-coded.
 */
import type { FupStatus } from '@isp-os/contracts';

export interface FupPolicyConfig {
  dataAllowanceBytes: bigint | null;      // null → unlimited, FUP not applicable
  warnPct: number[];                        // e.g. [80, 90]
  postFupDownstreamKbps?: number;
  postFupUpstreamKbps?: number;
  resetPolicy: 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'SUBSCRIPTION_PERIOD';
}

export interface FupEvaluation {
  status: FupStatus;
  usedPct: number | null;
  remainingBytes: bigint | null;
  changed: boolean;          // vs previous status
  warningsToFire: number[]; // warn thresholds newly crossed
}

export function evaluateFup(
  usedBytes: bigint,
  previousStatus: FupStatus,
  policy: FupPolicyConfig,
  alreadyFiredPcts: number[] = [],
): FupEvaluation {
  const limit = policy.dataAllowanceBytes;
  if (!limit || limit <= 0) {
    return { status: 'NORMAL', usedPct: null, remainingBytes: null, changed: previousStatus !== 'NORMAL', warningsToFire: [] };
  }
  const used = Number(usedBytes);
  const pct = (used / Number(limit)) * 100;
  const remaining = BigInt(Math.max(0, Number(limit) - used));

  let status: FupStatus;
  const crossed = policy.warnPct.filter((w) => pct >= w);

  if (pct >= 100) status = 'FUP_REACHED';
  else if (crossed.length > 0) status = 'WARNING';
  else status = 'NORMAL';

  // THROTTLED is the operational consequence of FUP_REACHED (spec §23);
  // the throttle workflow moves FUP_REACHED → THROTTLED once the network change lands.
  const changed = status !== previousStatus;
  // Fire warnings for thresholds crossed that we have not alerted yet (dedupe by caller state)
  const warningsToFire =
    status === 'WARNING' ? crossed.filter((w) => !alreadyFiredPcts.includes(w)) : [];

  return { status, usedPct: Math.round(pct * 10) / 10, remainingBytes: remaining, changed, warningsToFire };
}

/** Should the FUP period reset at `now`? (spec §24 — semantics are policy-driven) */
export function shouldResetFup(
  policy: FupPolicyConfig,
  periodStart: Date,
  now: Date,
  renewedThisPeriod = false,
): boolean {
  if (policy.resetPolicy === 'NONE') return renewedThisPeriod;
  if (renewedThisPeriod) return true;
  const msDay = 86_400_000;
  switch (policy.resetPolicy) {
    case 'DAILY':   return now.getTime() - periodStart.getTime() >= msDay;
    case 'WEEKLY':  return now.getTime() - periodStart.getTime() >= 7 * msDay;
    case 'MONTHLY': {
      const m = new Date(periodStart);
      m.setMonth(m.getMonth() + 1);
      return now >= m;
    }
    case 'SUBSCRIPTION_PERIOD':
    default:
      return false; // reset happens on renewal event only
  }
}

/** Next evaluation targets after a reset (fresh period). */
export function freshPeriod(now = new Date()): { periodStart: Date; periodEnd: Date | null } {
  return { periodStart: now, periodEnd: null };
}
