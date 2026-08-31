/**
 * Vendor-neutral router adapter contract (spec §5.2, §27).
 * EVERY vendor integration implements exactly this interface. The core system
 * (billing, FUP, sessions, provisioning, reconciliation) is written against
 * these capabilities only and can never import vendor SDKs.
 */
import type { Capability, CommandKind, PolicySnapshot, SubscriberIdentity } from '@isp-os/contracts';

/** Connection/config handed to an adapter — credentials are already decrypted. */
export interface AdapterConfig {
  routerId: string;
  routerKey: string;
  address: string;
  apiPort?: number;
  username: string;
  password: string;
  timeoutMs?: number;
  extras?: Record<string, unknown>;      // adapter-specific knobs from Router.configuration
}

export interface AdapterResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  /** Read-back evidence proving the desired state now exists (VERIFYING stage). */
  evidence?: Record<string, unknown>;
  durationMs?: number;
}

export interface HealthReport {
  online: boolean;
  cpuPct?: number;
  memoryPct?: number;
  uptimeS?: bigint;
  activeUsers?: number;
  version?: string;
  model?: string;
  raw?: Record<string, unknown>;
}

export interface RemoteSession {
  sessionId: string;                     // vendor session identifier
  identity: SubscriberIdentity;
  ipAddress?: string;
  macAddress?: string;
  startedAt?: string;
  rxBytes?: bigint;                      // cumulative counters (monotonic)
  txBytes?: bigint;
  rxBytesDown?: bigint;                  // download bytes cumulative (vendor naming varies)
  txBytesUp?: bigint;
  downloadBytes?: bigint;
  uploadBytes?: bigint;
  downstreamKbps?: number;
}

export interface RouterActualState {
  routerKey: string;
  sampledAt: string;
  authorized: Array<{
    identity: SubscriberIdentity;
    downstreamKbps?: number;
    upstreamKbps?: number;
    source: string;                      // e.g. "ip-binding", "ppp-secret", "access-user"
  }>;
  activeSessions: RemoteSession[];
  health: HealthReport;
}

/**
 * The capability-declaring adapter interface (spec §27).
 * Implementations MUST throw CapabilityError when asked to perform an
 * operation outside their declared capabilities.
 */
export interface RouterAdapter {
  readonly key: string;                       // "mikrotik" | "tenda" | "huawei" | "simulated"
  readonly displayName: string;
  readonly capabilities: readonly Capability[];

  /** Detect actual capabilities against this specific device (firmware-dependent). */
  detectCapabilities?(config: AdapterConfig): Promise<Capability[]>;

  connect(config: AdapterConfig): Promise<void>;
  close(): Promise<void>;

  healthCheck(config: AdapterConfig): Promise<AdapterResult<HealthReport>>;

  authorizeSubscriber(config: AdapterConfig, identity: SubscriberIdentity, policy: PolicySnapshot): Promise<AdapterResult>;
  deauthorizeSubscriber(config: AdapterConfig, identity: SubscriberIdentity): Promise<AdapterResult>;

  applyPolicy(config: AdapterConfig, identity: SubscriberIdentity, policy: PolicySnapshot): Promise<AdapterResult>;
  removePolicy(config: AdapterConfig, identity: SubscriberIdentity): Promise<AdapterResult>;

  changeSpeed(config: AdapterConfig, identity: SubscriberIdentity, policy: PolicySnapshot): Promise<AdapterResult>;

  disconnectSession(config: AdapterConfig, identity: SubscriberIdentity): Promise<AdapterResult>;

  getActiveSessions(config: AdapterConfig): Promise<AdapterResult<RemoteSession[]>>;
  getSessionUsage(config: AdapterConfig, identity: SubscriberIdentity): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>>;
  getRouterUsage(config: AdapterConfig): Promise<AdapterResult<{ downloadBytes: bigint; uploadBytes: bigint }>>;

  /** Full actual-state dump — input to the reconciliation engine (spec §69). */
  syncFull(config: AdapterConfig): Promise<AdapterResult<RouterActualState>>;

  /** Execute a capability-checked command — what the NGA executor calls. */
  execute(config: AdapterConfig, kind: CommandKind, identity?: SubscriberIdentity, policy?: PolicySnapshot): Promise<AdapterResult>;
}

export const kbpsToMikrotikRate = (kbps: number): string =>
  kbps <= 0 ? '0' : `${kbps}k`;
