/**
 * Adapter registry — adding a vendor means registering an adapter here (or
 * dynamically at runtime); zero core-code changes (spec §5.2).
 */
import { CapabilityError } from '@isp-os/contracts';
import type { CommandKind } from '@isp-os/contracts';
import type { RouterAdapter } from './types';
import { simulatedAdapter } from './simulated/adapter';
import { mikrotikAdapter } from './mikrotik/adapter';
import { tendaAdapter } from './tenda/adapter';
import { huaweiAdapter } from './huawei/adapter';

const registry = new Map<string, RouterAdapter>();

export function registerAdapter(adapter: RouterAdapter): void {
  registry.set(adapter.key, adapter);
}

export function getAdapter(key: string): RouterAdapter {
  const a = registry.get(key);
  if (!a) throw new Error(`Unknown router adapter "${key}". Registered: ${[...registry.keys()].join(', ')}`);
  return a;
}

export function listAdapters(): Array<{ key: string; displayName: string; capabilities: string[] }> {
  return [...registry.values()].map((a) => ({
    key: a.key, displayName: a.displayName, capabilities: [...a.capabilities],
  }));
}

/** Capability-checked dispatch used by the NGA executor. */
export async function executeCommand(
  adapterKey: string,
  kind: CommandKind,
  config: Parameters<RouterAdapter['healthCheck']>[0],
  identity?: Parameters<RouterAdapter['disconnectSession']>[1],
  policy?: Parameters<RouterAdapter['applyPolicy']>[2],
) {
  const adapter = getAdapter(adapterKey);
  const requiredCap: Partial<Record<CommandKind, string>> = {
    AUTHORIZE: 'CAP_AUTH', DEAUTHORIZE: 'CAP_AUTH',
    APPLY_POLICY: 'CAP_RATE_LIMIT', REMOVE_POLICY: 'CAP_RATE_LIMIT', CHANGE_SPEED: 'CAP_RATE_LIMIT',
    DISCONNECT_SESSION: 'CAP_SESSION_CONTROL',
    ASSIGN_IP: 'CAP_IP_ASSIGN', RELEASE_IP: 'CAP_IP_ASSIGN',
    SYNC_FULL: 'CAP_SYNC_FULL', HEALTH_CHECK: 'CAP_HEALTH', RESTART: 'CAP_RESTART',
  };
  const cap = requiredCap[kind];
  if (cap && !(adapter.capabilities as string[]).includes(cap)) {
    throw new CapabilityError(adapter.key, cap);
  }
  return adapter.execute(config, kind, identity, policy);
}

// ── built-ins ─────────────────────────────────────────────────────────────────
registerAdapter(simulatedAdapter);
registerAdapter(mikrotikAdapter);
registerAdapter(tendaAdapter);
registerAdapter(huaweiAdapter);
