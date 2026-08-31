import { describe, it, expect } from 'vitest';
import { supportsCommand, supportsAll, REQUIRED_CAPABILITY } from '@isp-os/contracts';
import { getAdapter, listAdapters, executeCommand } from './registry';
import type { AdapterConfig } from './types';

const CONFIG: AdapterConfig = {
  routerId: 'r1', routerKey: 'sim-1', address: '127.0.0.1',
  username: 'sim', password: 'sim', timeoutMs: 1000, extras: { latencyMs: 1 },
};
const IDENTITY = { subscriptionId: 'sub-1', customerId: 'cust-1', macAddress: '02:00:00:00:00:01' };
const POLICY = { version: 1, downstreamKbps: 10240, upstreamKbps: 5120 };

describe('adapter registry + capabilities (spec §5.2, §29)', () => {
  it('registers all four built-in vendors', () => {
    const keys = listAdapters().map((a) => a.key).sort();
    expect(keys).toEqual(['huawei', 'mikrotik', 'simulated', 'tenda']);
  });

  it('maps command kinds to required capabilities', () => {
    expect(REQUIRED_CAPABILITY.APPLY_POLICY).toBe('CAP_RATE_LIMIT');
    expect(REQUIRED_CAPABILITY.DISCONNECT_SESSION).toBe('CAP_SESSION_CONTROL');
    expect(supportsCommand(['CAP_AUTH'], 'AUTHORIZE')).toBe(true);
    expect(supportsCommand(['CAP_HEALTH'], 'AUTHORIZE')).toBe(false);
    expect(supportsAll(['CAP_AUTH', 'CAP_HEALTH'], ['CAP_HEALTH'])).toBe(true);
  });

  it('Tenda honestly declares its limits — planner refuses rate-limit ops', async () => {
    const tenda = getAdapter('tenda');
    expect(tenda.capabilities).not.toContain('CAP_RATE_LIMIT');
    await expect(executeCommand('tenda', 'APPLY_POLICY', CONFIG, IDENTITY, POLICY)).rejects.toThrow(/does not support/);
  });
});

describe('simulated adapter (full-stack dry run)', () => {
  it('authorizes → applies policy → verifies via syncFull (the closed loop)', async () => {
    const sim = getAdapter('simulated');
    const auth = await sim.execute(CONFIG, 'AUTHORIZE', IDENTITY, POLICY);
    expect(auth.success).toBe(true);
    expect(auth.evidence?.authorized).toBe(true);

    const sessions1 = await sim.getActiveSessions(CONFIG);
    expect(sessions1.data?.length).toBe(1);

    // FUP throttle path: change speed and verify read-back
    const throttled = await sim.execute(CONFIG, 'CHANGE_SPEED', IDENTITY, { ...POLICY, downstreamKbps: 1024 });
    expect(throttled.success).toBe(true);
    const usage = await sim.getSessionUsage(CONFIG, IDENTITY);
    expect(usage.success).toBe(true);

    const sync = await sim.syncFull(CONFIG);
    expect(sync.success).toBe(true);
    expect(sync.data!.authorized.length).toBe(1);
    expect(sync.data!.authorized[0].downstreamKbps).toBe(1024);
    expect(sync.data!.health.online).toBe(true);

    // Deauthorize → drift engine would see removal
    const deauth = await sim.execute(CONFIG, 'DEAUTHORIZE', IDENTITY);
    expect(deauth.success).toBe(true);
    const sync2 = await sim.syncFull(CONFIG);
    expect(sync2.data!.authorized.length).toBe(0);
  });

  it('simulates failures for retry-ladder testing (failRate)', async () => {
    const cfg: AdapterConfig = { ...CONFIG, extras: { failRate: 1, latencyMs: 1 } };   // always fail
    const sim = getAdapter('simulated');
    const out = await sim.execute(cfg, 'AUTHORIZE', IDENTITY, POLICY);
    expect(out.success).toBe(false);
    expect(out.error).toContain('SIMULATED_FAILURE');
  });

  it('disconnect removes the active session', async () => {
    const sim = getAdapter('simulated');
    await sim.execute(CONFIG, 'AUTHORIZE', IDENTITY, POLICY);
    const disc = await sim.execute(CONFIG, 'DISCONNECT_SESSION', IDENTITY);
    expect(disc.success).toBe(true);
    const sessions = await sim.getActiveSessions(CONFIG);
    expect(sessions.data?.length).toBe(0);
  });
});

describe('MikroTik adapter units (no hardware)', () => {
  it('exposes full ISP capabilities', () => {
    const mt = getAdapter('mikrotik');
    expect(mt.capabilities).toContain('CAP_AUTH');
    expect(mt.capabilities).toContain('CAP_RATE_LIMIT');
    expect(mt.capabilities).toContain('CAP_SYNC_FULL');
  });
  it('unreachable routers return structured failure (not throw)', async () => {
    const mt = getAdapter('mikrotik');
    const out = await mt.healthCheck({
      ...CONFIG, routerKey: 'dead-1', address: '127.0.0.1', apiPort: 1, timeoutMs: 500,
    });
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/connect|timeout|mikrotik/i);
  });
});
