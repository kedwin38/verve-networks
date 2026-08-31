import { describe, it, expect } from 'vitest';
import { resolveEffectivePolicy, throttleSnapshot } from './policy-resolver';

const base = {
  globalDefaults: { downstreamKbps: 1024, upstreamKbps: 1024 },
  packagePolicy: { downstreamKbps: 51200, upstreamKbps: 10240 },
  fup: { status: 'NORMAL' as const },
  customerStatus: 'ACTIVE' as const,
  subscriptionStatus: 'ACTIVE' as const,
  now: new Date('2026-08-29T12:00:00Z'),
};

describe('PolicyResolver (spec §25, §71)', () => {
  it('package policy beats global defaults', () => {
    const r = resolveEffectivePolicy(base);
    expect(r.snapshot.downstreamKbps).toBe(51200);
    expect(r.quarantined).toBe(false);
    expect(r.reasons).toContain('package policy');
  });

  it('router policy layer overrides package when higher priority later in chain', () => {
    const r = resolveEffectivePolicy({
      ...base,
      routerPolicy: { downstreamKbps: 20480, qosPriority: 2 },
    });
    // router merges over global, then package merges over router → package wins for speed, router wins for qos (unset in package)
    expect(r.snapshot.downstreamKbps).toBe(51200);
    expect(r.snapshot.qosPriority).toBe(2);
  });

  it('FUP throttles to post-FUP speeds and strips burst (spec §2.5)', () => {
    const r = resolveEffectivePolicy({
      ...base,
      packagePolicy: { ...base.packagePolicy, burstDownstreamKbps: 61440 },
      fup: { status: 'THROTTLED', postFupDownstreamKbps: 5120, postFupUpstreamKbps: 1024 },
    });
    expect(r.snapshot.downstreamKbps).toBe(5120);
    expect(r.snapshot.upstreamKbps).toBe(1024);
    expect(r.snapshot.burstDownstreamKbps).toBeUndefined();
    expect(r.quarantined).toBe(false);        // throttled ≠ disconnected
  });

  it('suspended accounts get quarantined to 0 kbps', () => {
    const r = resolveEffectivePolicy({ ...base, customerStatus: 'SUSPENDED' });
    expect(r.quarantined).toBe(true);
    expect(r.snapshot.downstreamKbps).toBe(0);
    expect(r.reasons.join(' ')).toContain('SUSPENDED');
  });

  it('expired subscription quarantines even if package says 50M', () => {
    const r = resolveEffectivePolicy({ ...base, subscriptionStatus: 'EXPIRED' });
    expect(r.quarantined).toBe(true);
    expect(r.snapshot.downstreamKbps).toBe(0);
  });

  it('admin override wins over everything and is time-bound (spec §26)', () => {
    const r = resolveEffectivePolicy({
      ...base,
      fup: { status: 'THROTTLED', postFupDownstreamKbps: 512 },
      activeOverride: { downstreamKbps: 102400, upstreamKbps: 20480, expiresAt: '2026-08-29T18:00:00.000Z', revokedAt: null },
    });
    expect(r.overrideApplied).toBe(true);
    expect(r.snapshot.downstreamKbps).toBe(102400);
  });

  it('expired or revoked overrides are ignored', () => {
    const expired = resolveEffectivePolicy({
      ...base,
      activeOverride: { downstreamKbps: 102400, expiresAt: '2026-08-29T11:00:00.000Z', revokedAt: null },
    });
    expect(expired.overrideApplied).toBe(false);
    expect(expired.snapshot.downstreamKbps).toBe(51200);
    const revoked = resolveEffectivePolicy({
      ...base,
      activeOverride: { downstreamKbps: 102400, expiresAt: '2099-01-01', revokedAt: '2026-08-28' },
    });
    expect(revoked.overrideApplied).toBe(false);
  });

  it('throttleSnapshot computes 10% default', () => {
    const t = throttleSnapshot({ version: 1, downstreamKbps: 10240, upstreamKbps: 5120 });
    expect(t.downstreamKbps).toBe(1024);
    expect(t.upstreamKbps).toBe(512);
  });
});
