/**
 * Huawei adapter — ISP/enterprise VRP devices (spec: Huawei requirement).
 * Strategy: local subscriber + QoS profile provisioning over SSH CLI
 * (netconf/REST where present) and session control via RADIUS Disconnect-CoA
 * against the device's RADIUS-style management (CoA/Disconnect, RFC 5176).
 *
 * When extras.simulate is set, responses are simulated — the architecture is
 * the real one; hardware simply isn't required to exercise it.
 */
import { randomBytes, createHash, createHmac } from 'node:crypto';
import dgram from 'node:dgram';
import type { CommandKind } from '@isp-os/contracts';
import type {
  AdapterConfig, AdapterResult, HealthReport, RemoteSession, RouterActualState, RouterAdapter,
} from '../types';

// ── RADIUS CoA/Disconnect packet (RFC 5176) ──────────────────────────────────
const CODE_DISCONNECT = 40, CODE_COA = 43, CODE_ACK = 41, CODE_NAK = 42;

function buildRadiusPacket(
  code: number, identifier: number, secret: string,
  attrs: Array<[type: number, value: Buffer]>,
): Buffer {
  const attrBuf = Buffer.concat(attrs.map(([t, v]) => {
    const len = 2 + v.length;
    return Buffer.concat([Buffer.from([t, len]), v]);
  }));
  const header = Buffer.alloc(20);
  header.writeUInt8(code, 0);
  header.writeUInt8(identifier, 1);
  header.writeUInt16BE(20 + attrBuf.length, 2);
  randomBytes(16).copy(header, 4);          // Request Authenticator
  const body = Buffer.concat([header, attrBuf]);
  // Message-Authenticator (type 80) placeholder zeroed, computed over packet
  const maDummy = Buffer.from([80, 18, ...new Array(16).fill(0)]);
  const withMa = Buffer.concat([body, maDummy]);
  const mac = createHmac('md5', secret).update(withMa).digest();
  mac.copy(withMa, body.length + 2);
  return withMa;
}

async function radiusDisconnect(
  host: string, secret: string, username: string, port = 3799,
): Promise<{ acked: boolean; detail: string }> {
  return new Promise((resolve) => {
    const id = randomBytes(1)[0] & 0xff;
    const attrs: Array<[number, Buffer]> = [
      [1, Buffer.from(username)],                       // User-Name
      [24, Buffer.from('10.0.0.1')],                   // NAS-IP-Address (best-effort)
    ];
    const packet = buildRadiusPacket(CODE_DISCONNECT, id, secret, attrs);
    const sock = dgram.createSocket('udp4');
    const timer = setTimeout(() => { sock.close(); resolve({ acked: false, detail: 'timeout' }); }, 4_000);
    sock.on('message', (msg) => {
      clearTimeout(timer); sock.close();
      const code = msg[0];
      resolve({ acked: code === CODE_ACK, detail: code === CODE_ACK ? 'disconnect-ack' : `code-${code}` });
    });
    sock.on('error', (e) => { clearTimeout(timer); try { sock.close(); } catch { /* */ } resolve({ acked: false, detail: e.message }); });
    sock.send(packet, port, host);
  });
}

// ── SSH CLI executor (ssh2 optional dependency; simulated fallback) ──────────
interface SshRunner { exec(cmd: string): Promise<string>; close(): void; }

async function makeRunner(config: AdapterConfig): Promise<SshRunner> {
  if (config.extras?.simulate) {
    return {
      async exec(cmd: string) {
        // Simulated VRP responses
        if (cmd.includes('display resource')) return 'CPU utilization: 18%\nMemory: 45%\\nUptime: 30 days';
        if (cmd.includes('display access-user')) return 'UserID Name IP 2201 sub-abc 10.10.1.44';
        return '(simulated) Configuration successful.';
      },
      close() {},
    };
  }
  // ssh2 is an optional dependency (no bundled types) — load dynamically
  const mod = (await import('ssh2' as string).catch(() => null)) as any;
  if (!mod) throw new Error('ssh2 not installed — run npm i ssh2 or set extras.simulate');
  const conn = new mod.Client();
  await new Promise<void>((resolve, reject) => {
    conn.on('ready', () => resolve())
      .on('error', reject)
      .connect({
        host: config.address, port: config.apiPort ?? 22,
        username: config.username, password: config.password,
        readyTimeout: config.timeoutMs ?? 10_000,
      });
  });
  return {
    exec(cmd: string) {
      return new Promise<string>((resolve, reject) => {
        conn.exec(cmd, (err: Error | null, stream: any) => {
          if (err) return reject(err);
          let out = '';
          stream.on('data', (d: Buffer) => { out += d.toString(); });
          stream.stderr?.on('data', (d: Buffer) => { out += d.toString(); });
          stream.on('close', () => resolve(out));
        });
      });
    },
    close() { conn.end(); },
  };
}

async function withHuawei<T>(
  config: AdapterConfig, fn: (run: SshRunner) => Promise<T>,
): Promise<AdapterResult<T>> {
  const started = Date.now();
  let run: SshRunner;
  try { run = await makeRunner(config); } catch (err) {
    return { success: false, error: `huawei(${config.routerKey}) ssh: ${(err as Error).message}`, durationMs: Date.now() - started };
  }
  try {
    const data = await fn(run);
    return { success: true, data, durationMs: Date.now() - started };
  } catch (err) {
    return { success: false, error: `huawei(${config.routerKey}): ${(err as Error).message}`, durationMs: Date.now() - started };
  } finally { run.close(); }
}

const vrpUser = (identity: { subscriptionId: string }) => `ispos-${identity.subscriptionId.slice(0, 10)}`;
const vrpProfile = (p: { downstreamKbps: number; upstreamKbps: number }) => `ISPOS-${p.downstreamKbps}D${p.upstreamKbps}U`;

export const huaweiAdapter: RouterAdapter = {
  key: 'huawei',
  displayName: 'Huawei VRP (SSH + RADIUS CoA)',
  capabilities: [
    'CAP_AUTH', 'CAP_RATE_LIMIT', 'CAP_SESSION_CONTROL', 'CAP_USAGE', 'CAP_HEALTH', 'CAP_SYNC_FULL',
  ],

  async connect() {}, async close() {},

  async healthCheck(config): Promise<AdapterResult<HealthReport>> {
    return withHuawei(config, async (run) => {
      const out = await run.exec('display resource');
      return {
        online: true,
        cpuPct: Number(/(\d+)%/.exec(out)?.[1] ?? 0),
        memoryPct: Number(/(\d+)%.*[Mm]emory[^%]*(\d+)%/.exec(out)?.[2] ?? 0),
        raw: { output: out.slice(0, 500) },
      };
    });
  },

  async authorizeSubscriber(config, identity, policy): Promise<AdapterResult> {
    return withHuawei(config, async (run) => {
      const cmds = [
        // QoS profile with car both directions (kbps)
        `qos profile ${vrpProfile(policy)}`,
        `car cir ${policy.downstreamKbps} pir ${policy.downstreamKbps} outbound`,
        `car cir ${policy.upstreamKbps} pir ${policy.upstreamKbps} inbound`,
        'quit',
        // local AAA subscriber bound to profile
        'aaa',
        `local-user ${vrpUser(identity)} password cipher ${config.extras?.userPassword ?? randomHex(12)}`,
        `local-user ${vrpUser(identity)} service-type web`,
        `local-user ${vrpUser(identity)} qos-profile ${vrpProfile(policy)}`,
        'quit',
      ].join('\n');
      const out = await run.exec(cmds);
      return { evidence: { configured: true, user: vrpUser(identity), profile: vrpProfile(policy), out: out.slice(0, 200) } } as never;
    });
  },

  async deauthorizeSubscriber(config, identity): Promise<AdapterResult> {
    const out = await withHuawei(config, async (run) =>
      run.exec(`aaa\nundo local-user ${vrpUser(identity)}\nquit`));
    const coa = await radiusDisconnect(
      config.address, String(config.extras?.radiusSecret ?? 'ispos-coa-secret'), vrpUser(identity),
      Number(config.extras?.coaPort ?? 3799),
    );
    return { ...out, evidence: { ...out.evidence, coa } } as never;
  },

  async applyPolicy(config, identity, policy): Promise<AdapterResult> {
    return this.authorizeSubscriber!(config, identity, policy);
  },

  async removePolicy(config, identity): Promise<AdapterResult> {
    return this.deauthorizeSubscriber!(config, identity);
  },

  async changeSpeed(config, identity, policy): Promise<AdapterResult> {
    return this.authorizeSubscriber!(config, identity, policy);
  },

  async disconnectSession(config, identity): Promise<AdapterResult> {
    const coa = await radiusDisconnect(
      config.address, String(config.extras?.radiusSecret ?? 'ispos-coa-secret'),
      identity.username ?? vrpUser(identity), Number(config.extras?.coaPort ?? 3799),
    );
    return { success: coa.acked, evidence: { coa }, error: coa.acked ? undefined : coa.detail };
  },

  async getActiveSessions(config): Promise<AdapterResult<RemoteSession[]>> {
    return withHuawei(config, async (run) => {
      const out = await run.exec('display access-user');
      const sessions: RemoteSession[] = [];
      for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s+(\S+)\s+(\d+\.\d+\.\d+\.\d+)/.exec(line);
        if (m) {
          sessions.push({
            sessionId: m[1],
            identity: { subscriptionId: m[2].replace('ispos-', ''), customerId: '', username: m[2] },
            ipAddress: m[3],
          });
        }
      }
      return sessions;
    });
  },

  async getSessionUsage(config, identity): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>> {
    return withHuawei(config, async (run) => {
      const out = await run.exec(`display access-user user-id ${vrpUser(identity)} statistics`);
      const down = BigInt(/inbound.*?(\d+)/s.exec(out)?.[1] ?? '0');
      const up = BigInt(/outbound.*?(\d+)/s.exec(out)?.[1] ?? '0');
      return { downloadBytes: down, uploadBytes: up };
    });
  },

  async getRouterUsage(config): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>> {
    return withHuawei(config, async (run) => {
      const out = await run.exec('display traffic statistics');
      return { downloadBytes: BigInt(/inbound.*?(\d+)/s.exec(out)?.[1] ?? '0'), uploadBytes: BigInt(/outbound.*?(\d+)/s.exec(out)?.[1] ?? '0') };
    });
  },

  async syncFull(config): Promise<AdapterResult<RouterActualState>> {
    const health = (await this.healthCheck!(config)).data ?? { online: true };
    const sessions = (await this.getActiveSessions!(config)).data ?? [];
    return {
      success: true,
      data: {
        routerKey: config.routerKey, sampledAt: new Date().toISOString(),
        authorized: sessions.map((s) => ({ identity: s.identity, source: 'access-user' })),
        activeSessions: sessions, health,
      },
    };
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
      default: return { success: false, error: `huawei adapter: ${kind} not implemented` };
    }
  },
};

const randomHex = (n: number) => randomBytes(n).toString('hex');
