/**
 * PolicyResolver — computes the effective network policy (spec §25, §71).
 * PURE function: no IO. Inputs are plain data; output is an immutable
 * PolicySnapshot that gets stored on DesiredNetworkState + Session.
 *
 * Resolution order (lowest → highest priority):
 *   global defaults → router policy → package policy → subscription mods →
 *   FUP state → account state → admin override
 */
import type { PolicySnapshot, SubscriberIdentity } from '@isp-os/contracts';
import type { FupStatus, CustomerStatus, SubscriptionStatus } from '@isp-os/contracts';

export interface PolicyLayer {
  downstreamKbps?: number;
  upstreamKbps?: number;
  burstDownstreamKbps?: number;
  burstUpstreamKbps?: number;
  burstSeconds?: number;
  qosPriority?: number;
  dnsServers?: string[];
  vlanId?: number;
  deviceRules?: PolicySnapshot['deviceRules'];
  labels?: Record<string, string>;
}

export interface ResolvePolicyInput {
  globalDefaults: PolicyLayer;
  routerPolicy?: PolicyLayer | null;
  packagePolicy: PolicyLayer;
  subscriptionPolicy?: PolicyLayer | null;
  fup: { status: FupStatus; postFupDownstreamKbps?: number; postFupUpstreamKbps?: number };
  customerStatus: CustomerStatus;
  subscriptionStatus: SubscriptionStatus;
  activeOverride?: (PolicyLayer & { expiresAt: string; revokedAt?: string | null }) | null;
  now?: Date;
  identity?: SubscriberIdentity;
}

export interface ResolvedPolicy {
  snapshot: PolicySnapshot;
  reasons: string[];        // human-readable trace of what won and why
  quarantined: boolean;     // true → deny/quarantine profile
  overrideApplied: boolean;
}

const QUARANTINE_DOWN = 0;      // 0 kbps = fully deauthorized-equivalent
const QUARANTINE_UP = 0;

function mergeLayer(base: PolicyLayer, over: PolicyLayer, reason: string, reasons: string[]): PolicyLayer {
  const out: PolicyLayer = { ...base };
  let changed = false;
  for (const k of Object.keys(over) as (keyof PolicyLayer)[]) {
    const v = over[k];
    if (v !== undefined && v !== null) {
      (out as Record<string, unknown>)[k] = v;
      changed = true;
    }
  }
  if (changed) reasons.push(reason);
  return out;
}

export function resolveEffectivePolicy(input: ResolvePolicyInput): ResolvedPolicy {
  const now = (input.now ?? new Date()).toISOString();
  const reasons: string[] = [];

  let layer: PolicyLayer = { downstreamKbps: 1024, upstreamKbps: 1024, qosPriority: 5, ...input.globalDefaults };
  reasons.push('global defaults');

  if (input.routerPolicy) layer = mergeLayer(layer, input.routerPolicy, 'router policy', reasons);
  layer = mergeLayer(layer, input.packagePolicy, 'package policy', reasons);
  if (input.subscriptionPolicy) layer = mergeLayer(layer, input.subscriptionPolicy, 'subscription policy', reasons);

  // FUP: throttle AFTER threshold (spec §2.5 — user stays connected at reduced speed)
  if (input.fup.status === 'FUP_REACHED' || input.fup.status === 'THROTTLED') {
    const d = input.fup.postFupDownstreamKbps ?? Math.max(64, Math.floor((layer.downstreamKbps ?? 1024) / 10));
    const u = input.fup.postFupUpstreamKbps ?? Math.max(64, Math.floor((layer.upstreamKbps ?? 1024) / 10));
    layer = mergeLayer(layer, {
      downstreamKbps: d, upstreamKbps: u,
    }, `FUP throttled (${d}/${u} kbps)`, reasons);
    // throttling strips burst — remove explicitly (merge skips undefined)
    delete layer.burstDownstreamKbps;
    delete layer.burstUpstreamKbps;
    delete layer.burstSeconds;
  }

  // Account / subscription state → quarantine
  let quarantined = false;
  if (input.customerStatus === 'SUSPENDED' || input.customerStatus === 'BLOCKED') {
    layer = mergeLayer(layer, { downstreamKbps: QUARANTINE_DOWN, upstreamKbps: QUARANTINE_UP },
      `account ${input.customerStatus} → quarantine`, reasons);
    quarantined = true;
  } else if (input.subscriptionStatus === 'SUSPENDED' || input.subscriptionStatus === 'EXPIRED' || input.subscriptionStatus === 'CANCELLED') {
    layer = mergeLayer(layer, { downstreamKbps: QUARANTINE_DOWN, upstreamKbps: QUARANTINE_UP },
      `subscription ${input.subscriptionStatus} → quarantine`, reasons);
    quarantined = true;
  }

  // Admin override — highest priority, must be active (explicit, time-bound, revocable — spec §26)
  let overrideApplied = false;
  if (
    input.activeOverride &&
    !input.activeOverride.revokedAt &&
    input.activeOverride.expiresAt > now &&
    new Date(input.activeOverride.expiresAt).getTime() > Date.parse(now)
  ) {
    const { expiresAt: _e, revokedAt: _r, ...over } = input.activeOverride;
    if (over.downstreamKbps !== undefined || over.upstreamKbps !== undefined || Object.keys(over).length > 0) {
      layer = mergeLayer(layer, over, 'admin override (time-bound)', reasons);
      overrideApplied = true;
      quarantined = (layer.downstreamKbps ?? 0) === 0;
    }
  }

  const snapshot: PolicySnapshot = {
    version: Math.floor(Date.parse(now) / 1000),
    downstreamKbps: layer.downstreamKbps ?? 1024,
    upstreamKbps: layer.upstreamKbps ?? 1024,
    burstDownstreamKbps: layer.burstDownstreamKbps,
    burstUpstreamKbps: layer.burstUpstreamKbps,
    burstSeconds: layer.burstSeconds,
    qosPriority: layer.qosPriority,
    dnsServers: layer.dnsServers,
    vlanId: layer.vlanId,
    deviceRules: layer.deviceRules,
    labels: layer.labels,
  };

  return { snapshot, reasons, quarantined, overrideApplied };
}

/** Throttled snapshot for FUP — same identity/labels, reduced speeds. */
export function throttleSnapshot(base: PolicySnapshot, downKbps?: number, upKbps?: number): PolicySnapshot {
  return {
    ...base,
    downstreamKbps: downKbps ?? Math.max(64, Math.floor(base.downstreamKbps / 10)),
    upstreamKbps: upKbps ?? Math.max(64, Math.floor(base.upstreamKbps / 10)),
    burstDownstreamKbps: undefined,
    burstUpstreamKbps: undefined,
    burstSeconds: undefined,
  };
}
