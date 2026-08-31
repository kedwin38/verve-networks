/**
 * Router adapter capability flags (spec §5.2, §29).
 * Adapters DECLARE what they support; the planner refuses unsupported
 * commands at plan time — core billing never depends on a vendor feature.
 */

export const CAPABILITIES = [
  'CAP_AUTH',                 // authorize / deauthorize subscribers
  'CAP_RATE_LIMIT',           // per-subscriber bandwidth policies
  'CAP_SESSION_CONTROL',      // disconnect / list active sessions
  'CAP_USAGE',                // per-subscriber byte accounting
  'CAP_HEALTH',               // cpu / memory / uptime telemetry
  'CAP_BASIC_NETWORK_CONTROL',// basic client kick / wlan toggle
  'CAP_CLIENT_DISCOVERY',     // list associated clients
  'CAP_VLAN',                 // assign VLANs
  'CAP_IP_ASSIGN',            // static IP / DHCP binding
  'CAP_RESTART',              // device restart
  'CAP_SYNC_FULL',            // full actual-state dump for reconciliation
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** Which capability each CommandKind requires. */
export const REQUIRED_CAPABILITY: Record<string, Capability> = {
  AUTHORIZE: 'CAP_AUTH',
  DEAUTHORIZE: 'CAP_AUTH',
  APPLY_POLICY: 'CAP_RATE_LIMIT',
  REMOVE_POLICY: 'CAP_RATE_LIMIT',
  CHANGE_SPEED: 'CAP_RATE_LIMIT',
  DISCONNECT_SESSION: 'CAP_SESSION_CONTROL',
  ASSIGN_IP: 'CAP_IP_ASSIGN',
  RELEASE_IP: 'CAP_IP_ASSIGN',
  SYNC_FULL: 'CAP_SYNC_FULL',
  HEALTH_CHECK: 'CAP_HEALTH',
  RESTART: 'CAP_RESTART',
};

export function supportsAll(
  declared: readonly Capability[] | string[],
  required: readonly Capability[],
): boolean {
  const set = new Set<string>(declared as string[]);
  return required.every((c) => set.has(c));
}

export function supportsCommand(
  declared: readonly Capability[] | string[],
  kind: string,
): boolean {
  const required = REQUIRED_CAPABILITY[kind];
  return !required || (declared as string[]).includes(required);
}
