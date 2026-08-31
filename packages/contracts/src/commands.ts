/**
 * NetworkCommand contract — vendor-neutral network operations (spec §5.2, §27).
 * Commands carry DESIRED state (never deltas) so retries are idempotent.
 */

export const COMMAND_KINDS = [
  'AUTHORIZE',
  'DEAUTHORIZE',
  'APPLY_POLICY',
  'REMOVE_POLICY',
  'CHANGE_SPEED',
  'DISCONNECT_SESSION',
  'ASSIGN_IP',
  'RELEASE_IP',
  'SYNC_FULL',
  'HEALTH_CHECK',
  'RESTART',
] as const;
export type CommandKind = (typeof COMMAND_KINDS)[number];

/** Identifies a subscriber on the network — mechanism varies by access tech (spec §17). */
export interface SubscriberIdentity {
  subscriptionId: string;
  customerId?: string;
  macAddress?: string;
  username?: string;           // PPPoE / hotspot user
  ipAddress?: string;
  deviceId?: string;
}

/** Immutable effective-policy snapshot applied by the adapter (spec §21). */
export interface PolicySnapshot {
  version: number;
  downstreamKbps: number;
  upstreamKbps: number;
  burstDownstreamKbps?: number;
  burstUpstreamKbps?: number;
  burstSeconds?: number;
  qosPriority?: number;
  dnsServers?: string[];
  vlanId?: number;
  deviceRules?: { maxDevices: number; macBinding: boolean; allowedMacs?: string[]; blockedMacs?: string[] };
  labels?: Record<string, string>;      // vendor-specific hints (e.g. mikrotik queue name)
}

export interface NetworkCommandPayload {
  kind: CommandKind;
  routerId: string;
  routerKey: string;                     // stable logical key, e.g. "site-a-edge-1"
  adapterType: string;                   // "mikrotik" | "tenda" | "huawei" | "simulated"
  identity?: SubscriberIdentity;
  policy?: PolicySnapshot;
  comment?: string;
}

export interface CommandResult {
  commandId: string;
  idempotencyKey: string;
  status: 'SUCCESS' | 'FAILED';
  executedAt: string;
  evidence?: Record<string, unknown>;    // read-back proof for VERIFYING stage
  error?: string;
  durationMs?: number;
}

/** Deterministic idempotency keys — retries and duplicates collapse safely (spec §5.4). */
export const commandIdempotencyKey = {
  authorize: (subscriptionId: string, policyVersion: number) =>
    `authorize:${subscriptionId}:v${policyVersion}`,
  deauthorize: (subscriptionId: string) => `deauthorize:${subscriptionId}`,
  applyPolicy: (subscriptionId: string, policyVersion: number) =>
    `policy:${subscriptionId}:v${policyVersion}`,
  changeSpeed: (subscriptionId: string, policyVersion: number, fupState: string) =>
    `speed:${subscriptionId}:v${policyVersion}:${fupState}`,
  disconnect: (sessionId: string) => `disconnect:${sessionId}`,
  sync: (routerId: string, epoch: number) => `sync:${routerId}:${epoch}`,
};
