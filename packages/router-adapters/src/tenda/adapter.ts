/**
 * Tenda adapter — capability-limited consumer-grade integration (spec §29).
 * Declares ONLY: CAP_HEALTH, CAP_CLIENT_DISCOVERY, CAP_BASIC_NETWORK_CONTROL.
 * Rate limiting / per-subscriber policy is NOT available on most Tenda
 * firmware — the planner refuses those commands with CapabilityError instead
 * of pretending. Authorization degrades to "allowlist via MAC filter".
 */
import { createHash } from 'node:crypto';
import { CapabilityError } from '@isp-os/contracts';
import type { CommandKind } from '@isp-os/contracts';
import type {
  AdapterConfig, AdapterResult, HealthReport, RemoteSession, RouterActualState, RouterAdapter,
} from '../types';

/** Tenda HTTP CGI session. */
class TendaClient {
  private cookie = '';
  constructor(
    private readonly base: string,
    private readonly password: string,
    private readonly timeoutMs = 8_000,
  ) {}

  private async call(path: string, body?: Record<string, string>): Promise<Record<string, string>> {
    const res = await fetch(`${this.base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        Referer: this.base,
      },
      body: body ? new URLSearchParams(body).toString() : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    const text = await res.text();
    try { return JSON.parse(text) as Record<string, string>; } catch { return { raw: text }; }
  }

  /** Tenda login: md5(password) posted to /cgi-bin/luci (firmware families vary). */
  async login(): Promise<void> {
    const hash = createHash('md5').update(this.password).digest('hex');
    const r = await this.call('/cgi-bin/luci/admin/login', { password: hash });
    if (r.error && Number(r.error) !== 0) throw new Error(`Tenda login failed: ${r.error ?? 'unknown'}`);
  }

  clients() { return this.call('/cgi-bin/luci/admin/station'); }
  wanStatus() { return this.call('/cgi-bin/luci/admin/status'); }
  sysInfo() { return this.call('/cgi-bin/luci/admin/sysinfo'); }
  kick(mac: string) { return this.call('/cgi/bin/luci/admin/station/offline', { mac }); }
  macFilterAdd(mac: string) { return this.call('/cgi-bin/luci/admin/mac_filter', { list: mac, mode: 'black' }); }
  macFilterRemove(mac: string) { return this.call('/cgi-bin/luci/admin/mac_filter', { list: '', mode: 'black', del: mac }); }
  reboot() { return this.call('/cgi-bin/luci/admin/reboot'); }
}

async function withTenda<T>(config: AdapterConfig, fn: (c: TendaClient) => Promise<T>): Promise<AdapterResult<T>> {
  const started = Date.now();
  try {
    const client = new TendaClient(`http://${config.address}`, config.password, config.timeoutMs ?? 8_000);
    await client.login();
    const data = await fn(client);
    return { success: true, data, durationMs: Date.now() - started };
  } catch (err) {
    return { success: false, error: `tenda(${config.routerKey}): ${(err as Error).message}`, durationMs: Date.now() - started };
  }
}

export const tendaAdapter: RouterAdapter = {
  key: 'tenda',
  displayName: 'Tenda (basic capabilities)',
  capabilities: ['CAP_HEALTH', 'CAP_CLIENT_DISCOVERY', 'CAP_BASIC_NETWORK_CONTROL'],

  async connect() {}, async close() {},

  async healthCheck(config): Promise<AdapterResult<HealthReport>> {
    return withTenda(config, async (c) => {
      const sys = await c.sysInfo();
      return {
        online: true,
        memoryPct: sys['mem_use'] ? Number(sys['mem_use']) : undefined,
        version: sys['fw_ver'], model: sys['model'] ?? 'Tenda',
        raw: sys,
      };
    });
  },

  async authorizeSubscriber(config, identity): Promise<AdapterResult> {
    // Tenda cannot enforce bandwidth; "authorization" = remove from MAC blacklist.
    return withTenda(config, async (c) => {
      if (identity.macAddress) await c.macFilterRemove(identity.macAddress);
      return { evidence: { method: 'mac-filter-remove', mac: identity.macAddress } } as never;
    });
  },

  async deauthorizeSubscriber(config, identity): Promise<AdapterResult> {
    return withTenda(config, async (c) => {
      if (identity.macAddress) await c.macFilterAdd(identity.macAddress);
      return { evidence: { method: 'mac-filter-add', mac: identity.macAddress } } as never;
    });
  },

  // ── explicitly unsupported on this hardware class (spec §29) ──
  async applyPolicy(): Promise<AdapterResult> {
    throw new CapabilityError('tenda', 'CAP_RATE_LIMIT');
  },
  async removePolicy(): Promise<AdapterResult> {
    throw new CapabilityError('tenda', 'CAP_RATE_LIMIT');
  },
  async changeSpeed(): Promise<AdapterResult> {
    throw new CapabilityError('tenda', 'CAP_RATE_LIMIT');
  },

  async disconnectSession(config, identity): Promise<AdapterResult> {
    return withTenda(config, async (c) => {
      if (identity.macAddress) await c.kick(identity.macAddress);
      return { evidence: { kicked: identity.macAddress } } as never;
    });
  },

  async getActiveSessions(config): Promise<AdapterResult<RemoteSession[]>> {
    return withTenda(config, async (c) => {
      const r = await c.clients();
      const list = (r as unknown as { station_list?: Array<Record<string, string>> }).station_list ?? [];
      return list.map((s) => ({
        sessionId: s['mac'] ?? '',
        identity: { subscriptionId: `tenda:${s['mac']}`, customerId: '', macAddress: s['mac'] },
        ipAddress: s['ip'],
        macAddress: s['mac'],
        downstreamKbps: undefined,           // no per-client accounting on Tenda
      }));
    });
  },

  async getSessionUsage(): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>> {
    throw new CapabilityError('tenda', 'CAP_USAGE');
  },

  async getRouterUsage(config): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>> {
    return withTenda(config, async (c) => {
      const wan = await c.wanStatus();
      return { downloadBytes: BigInt(String(wan['rx_bytes'] ?? '0')), uploadBytes: BigInt(String(wan['tx_bytes'] ?? '0')) };
    });
  },

  async syncFull(config): Promise<AdapterResult<RouterActualState>> {
    const sessions = (await this.getActiveSessions!(config)).data ?? [];
    const health = (await this.healthCheck!(config)).data ?? { online: true };
    return {
      success: true,
      data: {
        routerKey: config.routerKey, sampledAt: new Date().toISOString(),
        authorized: [],                        // Tenda exposes no per-subscriber policy table
        activeSessions: sessions, health,
      },
    };
  },

  async execute(config, kind, identity): Promise<AdapterResult> {
    switch (kind) {
      case 'HEALTH_CHECK': return this.healthCheck!(config);
      case 'DISCONNECT_SESSION': return this.disconnectSession!(config, identity!);
      case 'AUTHORIZE': return this.authorizeSubscriber!(config, identity!, undefined as never);
      case 'DEAUTHORIZE': return this.deauthorizeSubscriber!(config, identity!);
      case 'SYNC_FULL': return this.syncFull!(config);
      case 'RESTART': return withTenda(config, async (c) => { await c.reboot(); return { evidence: { reboot: true } } as never; });
      default: throw new CapabilityError('tenda', kind);
    }
  },
};
