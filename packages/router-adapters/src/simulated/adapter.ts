/**
 * Simulated adapter — full-capability in-memory router used for tests, demos,
 * and dry-runs of the entire provisioning/reconciliation stack (spec §5.2).
 * State persists per routerKey for the process lifetime.
 */
import type { CommandKind } from '@isp-os/contracts';
import type {
  AdapterConfig, AdapterResult, HealthReport, RemoteSession, RouterActualState, RouterAdapter,
} from '../types';

interface SimSubscriber {
  authorized: boolean;
  downstreamKbps: number;
  upstreamKbps: number;
  downloadBytes: bigint;
  uploadBytes: bigint;
  connectedAt?: string;
}

const state = new Map<string, Map<string, SimSubscriber>>();
const subKey = (i: { subscriptionId: string }) => i.subscriptionId;
function bucket(routerKey: string) {
  let b = state.get(routerKey);
  if (!b) { b = new Map(); state.set(routerKey, b); }
  return b;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function simulate(config: AdapterConfig): Promise<void> {
  const failRate = Number((config.extras?.failRate as number) ?? 0);
  const latency = Number((config.extras?.latencyMs as number) ?? 30);
  await sleep(latency);
  if (failRate > 0 && Math.random() < failRate) {
    throw new Error('SIMULATED_FAILURE');
  }
}

export const simulatedAdapter: RouterAdapter = {
  key: 'simulated',
  displayName: 'Simulated Router (testing)',
  capabilities: [
    'CAP_AUTH', 'CAP_RATE_LIMIT', 'CAP_SESSION_CONTROL', 'CAP_USAGE', 'CAP_HEALTH',
    'CAP_CLIENT_DISCOVERY', 'CAP_BASIC_NETWORK_CONTROL', 'CAP_SYNC_FULL',
  ],

  async connect() {},
  async close() {},

  async healthCheck(config): Promise<AdapterResult<HealthReport>> {
    await simulate(config);
    const b = bucket(config.routerKey);
    return {
      success: true,
      data: {
        online: true, cpuPct: 12 + Math.random() * 8, memoryPct: 41 + Math.random() * 10,
        uptimeS: 86_400n * 7n, activeUsers: [...b.values()].filter((s) => s.connectedAt).length,
        version: '7.15-sim', model: 'SIM-X1',
      },
    };
  },

  async authorizeSubscriber(config, identity, policy): Promise<AdapterResult> {
    await simulate(config);
    const b = bucket(config.routerKey);
    const existing = b.get(subKey(identity));
    b.set(subKey(identity), {
      authorized: true,
      downstreamKbps: policy.downstreamKbps,
      upstreamKbps: policy.upstreamKbps,
      downloadBytes: existing?.downloadBytes ?? 0n,
      uploadBytes: existing?.uploadBytes ?? 0n,
      connectedAt: existing?.connectedAt ?? new Date().toISOString(),
    });
    const after = b.get(subKey(identity))!;
    return { success: true, evidence: { authorized: after.authorized, downstreamKbps: after.downstreamKbps } };
  },

  async deauthorizeSubscriber(config, identity): Promise<AdapterResult> {
    await simulate(config);
    const b = bucket(config.routerKey);
    const s = b.get(subKey(identity));
    if (s) { s.authorized = false; s.connectedAt = undefined; }
    return { success: true, evidence: { authorized: false } };
  },

  async applyPolicy(config, identity, policy): Promise<AdapterResult> {
    await simulate(config);
    const b = bucket(config.routerKey);
    const s = b.get(subKey(identity)) ?? {
      authorized: false, downstreamKbps: 0, upstreamKbps: 0, downloadBytes: 0n, uploadBytes: 0n,
    };
    s.downstreamKbps = policy.downstreamKbps;
    s.upstreamKbps = policy.upstreamKbps;
    b.set(subKey(identity), s);
    return { success: true, evidence: { downstreamKbps: s.downstreamKbps, upstreamKbps: s.upstreamKbps } };
  },

  async removePolicy(config, identity): Promise<AdapterResult> {
    const b = bucket(config.routerKey);
    b.delete(subKey(identity));
    return { success: true, evidence: { policyEntries: b.size } };
  },

  async changeSpeed(config, identity, policy): Promise<AdapterResult> {
    return this.applyPolicy!(config, identity, policy);
  },

  async disconnectSession(config, identity): Promise<AdapterResult> {
    await simulate(config);
    const b = bucket(config.routerKey);
    const s = b.get(subKey(identity));
    if (s) s.connectedAt = undefined;
    return { success: true, evidence: { connected: false } };
  },

  async getActiveSessions(config): Promise<AdapterResult<RemoteSession[]>> {
    const b = bucket(config.routerKey);
    // usage grows while connected so FUP/aggregation pipelines see movement
    for (const [key, s] of b) {
      if (s.connectedAt) {
        s.downloadBytes += BigInt(Math.floor(Math.random() * 5_000_000));
        s.uploadBytes += BigInt(Math.floor(Math.random() * 1_000_000));
      }
    }
    return {
      success: true,
      data: [...b.entries()].filter(([, s]) => s.connectedAt).map(([key, s]) => ({
        sessionId: `sim-${key}`,
        identity: { subscriptionId: key, customerId: key },
        ipAddress: `10.10.${(hash(key) % 200) + 1}.${(hash(key) % 250) + 1}`,
        macAddress: `02:00:${pad(hash(key) % 255)}:${pad(hash(key) % 254)}:${pad((hash(key) >> 3) % 253)}:${pad((hash(key) >> 5) % 252)}`,
        startedAt: s.connectedAt,
        downloadBytes: s.downloadBytes,
        uploadBytes: s.uploadBytes,
        downstreamKbps: s.downstreamKbps,
      })),
    };
  },

  async getSessionUsage(config, identity): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>> {
    const s = bucket(config.routerKey).get(subKey(identity));
    return { success: true, data: { downloadBytes: s?.downloadBytes ?? 0n, uploadBytes: s?.uploadBytes ?? 0n } };
  },

  async getRouterUsage(config): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>> {
    let d = 0n, u = 0n;
    for (const s of bucket(config.routerKey).values()) { d += s.downloadBytes; u += s.uploadBytes; }
    return { success: true, data: { downloadBytes: d, uploadBytes: u } };
  },

  async syncFull(config): Promise<AdapterResult<RouterActualState>> {
    const health = (await this.healthCheck!(config)).data!;
    const sessions = (await this.getActiveSessions(config)).data ?? [];
    const b = bucket(config.routerKey);
    return {
      success: true,
      data: {
        routerKey: config.routerKey,
        sampledAt: new Date().toISOString(),
        authorized: [...b.entries()].filter(([, s]) => s.authorized).map(([key, s]) => ({
          identity: { subscriptionId: key, customerId: key },
          downstreamKbps: s.downstreamKbps, upstreamKbps: s.upstreamKbps,
          source: 'sim-table',
        })),
        activeSessions: sessions,
        health,
      },
    };
  },

  async execute(config, kind, identity, policy): Promise<AdapterResult> {
    try {
      switch (kind) {
        case 'HEALTH_CHECK': return await this.healthCheck!(config);
        case 'AUTHORIZE': return await this.authorizeSubscriber!(config, identity!, policy!);
        case 'DEAUTHORIZE': return await this.deauthorizeSubscriber!(config, identity!);
        case 'APPLY_POLICY': case 'CHANGE_SPEED': return await this.applyPolicy!(config, identity!, policy!);
        case 'REMOVE_POLICY': return await this.removePolicy!(config, identity!);
        case 'DISCONNECT_SESSION': return await this.disconnectSession!(config, identity!);
        case 'SYNC_FULL': return await this.syncFull!(config);
        default: return { success: false, error: `Simulated adapter: ${kind} not implemented` };
      }
    } catch (err) {
      // simulated faults surface as structured failures (retry-ladder testing)
      return { success: false, error: (err as Error).message };
    }
  },
};

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
const pad = (n: number) => n.toString(16).padStart(2, '0');
