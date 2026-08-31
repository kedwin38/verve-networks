/**
 * MikroTik adapter — full RouterOS support (spec §28):
 *   authorization      → /ip/hotspot/ip-binding (bypassed) + optional PPPoE secret
 *   rate limiting      → /queue/simple per subscriber (target = IP when known)
 *   session control    → /ip/hotspot/active remove
 *   usage accounting   → queue byte counters (per-subscriber, monotonic)
 *   health             → /system/resource/print
 *   reconciliation     → full dump of bindings + queues + active
 *
 * The control plane converges IP targets: telemetry discovers the client IP,
 * desired-state re-issues APPLY_POLICY with the IP filled in.
 */
import type { CommandKind } from '@isp-os/contracts';
import type {
  AdapterConfig, AdapterResult, HealthReport, RemoteSession, RouterActualState, RouterAdapter,
} from '../types';
import { kbpsToMikrotikRate } from '../types';
import { RosApiClient, RosApiError } from './rosapi';

const queueName = (identity: { subscriptionId: string }) => `ispos-q-${identity.subscriptionId.slice(0, 12)}`;
const bindingComment = (identity: { subscriptionId: string }) => `isp-os:sub=${identity.subscriptionId}`;

async function withClient<T>(
  config: AdapterConfig,
  fn: (client: RosApiClient) => Promise<T>,
): Promise<AdapterResult<T>> {
  const client = new RosApiClient(
    config.address, config.apiPort ?? 8728, config.username, config.password, config.timeoutMs ?? 10_000,
  );
  const started = Date.now();
  try {
    await client.connect();
    await client.login();
    const data = await fn(client);
    return { success: true, data, durationMs: Date.now() - started };
  } catch (err) {
    const message = err instanceof RosApiError ? err.message : (err as Error).message;
    return { success: false, error: `mikrotik(${config.routerKey}): ${message}`, durationMs: Date.now() - started };
  } finally {
    client.close();
  }
}

/** up/down burst string for max-limit; e.g. "10240k/5120k". */
const rate = (down: number, up: number) => `${kbpsToMikrotikRate(down)}/${kbpsToMikrotikRate(up)}`;

export const mikrotikAdapter: RouterAdapter = {
  key: 'mikrotik',
  displayName: 'MikroTik RouterOS',
  capabilities: [
    'CAP_AUTH', 'CAP_RATE_LIMIT', 'CAP_SESSION_CONTROL', 'CAP_USAGE', 'CAP_HEALTH',
    'CAP_CLIENT_DISCOVERY', 'CAP_BASIC_NETWORK_CONTROL', 'CAP_SYNC_FULL', 'CAP_IP_ASSIGN', 'CAP_RESTART',
  ],

  async connect() {},
  async close() {},

  async healthCheck(config): Promise<AdapterResult<HealthReport>> {
    return withClient(config, async (c) => {
      const replies = await c.exec('/system/resource/print', {});
      const r = replies.find((x) => x.type === '!re')?.words ?? {};
      const totalMem = Number(r['total-memory'] ?? 0);
      const freeMem = Number(r['free-memory'] ?? 0);
      return {
        online: true,
        cpuPct: Number(r['cpu-load'] ?? 0),
        memoryPct: totalMem > 0 ? Math.round(((totalMem - freeMem) / totalMem) * 100) : undefined,
        uptimeS: parseUptime(r['uptime'] ?? ''),
        version: r['version'],
        model: r['board-name'],
        activeUsers: undefined,
        raw: r as Record<string, unknown>,
      };
    });
  },

  async authorizeSubscriber(config, identity, policy): Promise<AdapterResult> {
    return withClient(config, async (c) => {
      // 1) MAC bypass binding — device gets online without portal login
      if (identity.macAddress) {
        await c.exec('/ip/hotspot/ip-binding/add', {
          'mac-address': identity.macAddress, type: 'bypassed',
          comment: bindingComment(identity),
        });
      }
      // 2) Per-subscriber simple queue when we know the target IP
      if (identity.ipAddress) {
        await c.exec('/queue/simple/add', {
          name: queueName(identity),
          target: `${identity.ipAddress}/32`,
          'max-limit': rate(policy.downstreamKbps, policy.upstreamKbps),
          burstLimit: policy.burstDownstreamKbps
            ? rate(policy.burstDownstreamKbps ?? policy.downstreamKbps, policy.burstUpstreamKbps ?? policy.upstreamKbps)
            : undefined,
          'burst-time': policy.burstSeconds ? `${policy.burstSeconds}s/0` : undefined,
          priority: policy.qosPriority,
          comment: bindingComment(identity),
        });
      }
      // verify read-back
      const bindingOk = identity.macAddress
        ? (await c.exec('/ip/hotspot/ip-binding/print', {}, { 'mac-address': identity.macAddress }))
            .some((x) => x.type === '!re')
        : true;
      return { evidence: { bindingOk, queue: identity.ipAddress ? queueName(identity) : 'deferred-until-ip-known' } };
    });
  },

  async deauthorizeSubscriber(config, identity): Promise<AdapterResult> {
    return withClient(config, async (c) => {
      // remove queue(s)
      const queues = await c.exec('/queue/simple/print', {}, { name: queueName(identity) });
      for (const q of queues.filter((x) => x.type === '!re')) {
        await c.exec('/queue/simple/remove', { '.id': q.words['.id'] });
      }
      // remove ip-binding
      const bindings = identity.macAddress
        ? await c.exec('/ip/hotspot/ip-binding/print', {}, { 'mac-address': identity.macAddress })
        : [];
      for (const b of bindings.filter((x) => x.type === '!re')) {
        await c.exec('/ip/hotspot/ip-binding/remove', { '.id': b.words['.id'] });
      }
      return { evidence: { removedQueues: queues.filter((x) => x.type === '!re').length, removedBindings: bindings.filter((x) => x.type === '!re').length } };
    });
  },

  async applyPolicy(config, identity, policy): Promise<AdapterResult> {
    return withClient(config, async (c) => {
      const name = queueName(identity);
      const existing = (await c.exec('/queue/simple/print', {}, { name })).find((x) => x.type === '!re');
      if (existing && identity.ipAddress) {
        await c.exec('/queue/simple/set', {
          '.id': existing.words['.id'],
          target: `${identity.ipAddress}/32`,
          'max-limit': rate(policy.downstreamKbps, policy.upstreamKbps),
          priority: policy.qosPriority,
        });
      } else if (identity.ipAddress) {
        await c.exec('/queue/simple/add', {
          name, target: `${identity.ipAddress}/32`,
          'max-limit': rate(policy.downstreamKbps, policy.upstreamKbps),
          priority: policy.qosPriority, comment: bindingComment(identity),
        });
      } else {
        return { evidence: { deferred: 'no IP known yet — queue deferred' } } as never;
      }
      const after = (await c.exec('/queue/simple/print', {}, { name })).find((x) => x.type === '!re');
      return { evidence: { maxLimit: after?.words['max-limit'] } };
    });
  },

  async removePolicy(config, identity): Promise<AdapterResult> {
    return this.deauthorizeSubscriber!(config, identity);
  },

  async changeSpeed(config, identity, policy): Promise<AdapterResult> {
    return withClient(config, async (c) => {
      const name = queueName(identity);
      const existing = (await c.exec('/queue/simple/print', {}, { name })).find((x) => x.type === '!re');
      if (!existing) return { evidence: { note: 'no queue — nothing to change' } } as never;
      await c.exec('/queue/simple/set', {
        '.id': existing.words['.id'],
        'max-limit': rate(policy.downstreamKbps, policy.upstreamKbps),
      });
      const after = (await c.exec('/queue/simple/print', {}, { name })).find((x) => x.type === '!re');
      return { evidence: { maxLimit: after?.words['max-limit'] } };
    });
  },

  async disconnectSession(config, identity): Promise<AdapterResult> {
    return withClient(config, async (c) => {
      let removed = 0;
      const queries: Record<string, string>[] = [];
      if (identity.macAddress) queries.push({ 'mac-address': identity.macAddress });
      if (identity.username) queries.push({ user: identity.username });
      for (const q of queries) {
        const actives = await c.exec('/ip/hotspot/active/print', {}, q);
        for (const a of actives.filter((x) => x.type === '!re')) {
          await c.exec('/ip/hotspot/active/remove', { '.id': a.words['.id'] });
          removed++;
        }
      }
      return { evidence: { removedActiveSessions: removed } };
    });
  },

  async getActiveSessions(config): Promise<AdapterResult<RemoteSession[]>> {
    return withClient(config, async (c) => {
      const queues = (await c.exec('/queue/simple/print', {})).filter((x) => x.type === '!re');
      const sessions: RemoteSession[] = [];
      for (const q of queues) {
        const comment = q.words['comment'] ?? '';
        const m = /isp-os:sub=([0-9a-f-]+)/.exec(comment);
        if (!m) continue;
        const target = (q.words['target'] ?? '').replace('/32', '');
        sessions.push({
          sessionId: q.words['.id'] ?? queueName({ subscriptionId: m[1] }),
          identity: { subscriptionId: m[1], customerId: m[1], ipAddress: target },
          ipAddress: target,
          downloadBytes: BigInt(q.words['bytes']?.split('/')[0] ?? '0'),
          uploadBytes: BigInt(q.words['bytes']?.split('/')[1] ?? '0'),
          downstreamKbps: parseRateToKbps(q.words['max-limit']?.split('/')[0]),
        });
      }
      // hotspot logged-in users (non-bypassed)
      const actives = (await c.exec('/ip/hotspot/active/print', {})).filter((x) => x.type === '!re');
      for (const a of actives) {
        sessions.push({
          sessionId: a.words['.id'] ?? '',
          identity: { subscriptionId: `hs:${a.words['user'] ?? a.words['mac-address']}`, customerId: '', username: a.words['user'] },
          ipAddress: a.words['address'],
          macAddress: a.words['mac-address'],
          startedAt: a.words['uptime'] ? undefined : undefined,
        });
      }
      return sessions;
    });
  },

  async getSessionUsage(config, identity): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>> {
    return withClient(config, async (c) => {
      const q = (await c.exec('/queue/simple/print', {}, { name: queueName(identity) }))
        .find((x) => x.type === '!re');
      const bytes = q?.words['bytes']?.split('/') ?? ['0', '0'];
      return { downloadBytes: BigInt(bytes[0]), uploadBytes: BigInt(bytes[1]) };
    });
  },

  async getRouterUsage(config): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>> {
    return withClient(config, async (c) => {
      let d = 0n, u = 0n;
      for (const q of (await c.exec('/queue/simple/print', {})).filter((x) => x.type === '!re')) {
        const b = (q.words['bytes'] ?? '0/0').split('/');
        d += BigInt(b[0] || '0'); u += BigInt(b[1] || '0');
      }
      return { downloadBytes: d, uploadBytes: u };
    });
  },

  async syncFull(config): Promise<AdapterResult<RouterActualState>> {
    return withClient(config, async (c) => {
      const bindings = (await c.exec('/ip/hotspot/ip-binding/print', {})).filter((x) => x.type === '!re');
      const queues = (await c.exec('/queue/simple/print', {})).filter((x) => x.type === '!re');
      const health = (await this.healthCheck!(config)).data!;
      const authorized = [
        ...bindings.map((b) => ({
          identity: { subscriptionId: subFromComment(b.words['comment'] ?? '') ?? b.words['mac-address']!, customerId: '', macAddress: b.words['mac-address'] },
          source: 'ip-binding',
        })),
        ...queues.map((q) => ({
          identity: { subscriptionId: subFromComment(q.words['comment'] ?? '') ?? q.words['name']!, customerId: '', ipAddress: (q.words['target'] ?? '').replace('/32', '') },
          downstreamKbps: parseRateToKbps(q.words['max-limit']?.split('/')[0]),
          upstreamKbps: parseRateToKbps(q.words['max-limit']?.split('/')[1]),
          source: 'simple-queue',
        })),
      ];
      const sessions: RemoteSession[] = queues.map((q) => ({
        sessionId: q.words['.id'] ?? q.words['name'] ?? '',
        identity: { subscriptionId: subFromComment(q.words['comment'] ?? '') ?? q.words['name']!, customerId: '', ipAddress: (q.words['target'] ?? '').replace('/32', '') },
        ipAddress: (q.words['target'] ?? '').replace('/32', ''),
        downloadBytes: BigInt((q.words['bytes'] ?? '0/0').split('/')[0] || '0'),
        uploadBytes: BigInt((q.words['bytes'] ?? '0/0').split('/')[1] || '0'),
        downstreamKbps: parseRateToKbps(q.words['max-limit']?.split('/')[0]),
      }));
      return { routerKey: config.routerKey, sampledAt: new Date().toISOString(), authorized, activeSessions: sessions, health };
    });
  },

  async execute(config, kind, identity, policy): Promise<AdapterResult> {
    switch (kind) {
      case 'HEALTH_CHECK': return this.healthCheck!(config);
      case 'AUTHORIZE': return this.authorizeSubscriber!(config, identity!, policy!);
      case 'DEAUTHORIZE': return this.deauthorizeSubscriber!(config, identity!);
      case 'APPLY_POLICY': case 'CHANGE_SPEED': return this.applyPolicy!(config, identity!, policy!);
      case 'REMOVE_POLICY': return this.removePolicy!(config, identity!);
      case 'DISCONNECT_SESSION': return this.disconnectSession!(config, identity!);
      case 'SYNC_FULL': return this.syncFull!(config);
      case 'RESTART':
        return withClient(config, async (c) => {
          await c.exec('/system/reboot', {});
          return { evidence: { reboot: 'requested' } } as never;
        });
      default:
        return { success: false, error: `mikrotik adapter: ${kind} not implemented` };
    }
  },
};

function subFromComment(comment: string): string | null {
  return /isp-os:sub=([0-9a-f-]+)/.exec(comment)?.[1] ?? null;
}
function parseRateToKbps(v?: string): number | undefined {
  if (!v) return undefined;
  const m = /^(\d+)([kM])?/.exec(v);
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] === 'M' ? n * 1024 : n;      // RouterOS default unit is bits/sec; 'k' = kbit
}
function parseUptime(s: string): bigint {
  let total = 0n;
  for (const [num, unit] of s.matchAll(/(\d+)([wdhms])/g)) {
    const mult = { w: 604800n, d: 86400n, h: 3600n, m: 60n, s: 1n }[unit as 'w' | 'd' | 'h' | 'm' | 's'];
    total += BigInt(num) * mult;
  }
  return total;
}
