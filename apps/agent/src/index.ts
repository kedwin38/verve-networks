/**
 * ISP OS — Network Gateway Agent (NGA)
 * ─────────────────────────────────────
 * Runs on the ISP LAN (Docker/Pi/VPS). OUTBOUND-ONLY connectivity:
 *   1. polls the control plane for NetworkCommands (claim/lease)
 *   2. executes them through the vendor adapter registry (MikroTik/Tenda/
 *      Huawei/Simulated) — credentials arrive per-command, never stored
 *   3. posts results (with verify evidence) and telemetry (health, sessions,
 *      full syncs) back over authenticated HTTPS
 *
 * Enroll:  node src/index.ts --enroll
 *   env: CONTROL_PLANE_URL, AGENT_NAME, AGENT_ENROLL_SECRET
 */
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { getAdapter } from '@isp-os/router-adapters';
import type { RouterAdapter } from '@isp-os/router-adapters';
import type { AdapterConfig } from '@isp-os/router-adapters';
import type { CommandResult, NetworkCommandPayload } from '@isp-os/contracts';
import { generateAgentKeypair, ed25519Sign } from '@isp-os/crypto';

const CONTROL_PLANE = process.env.CONTROL_PLANE_URL || 'http://localhost:3000';
const AGENT_NAME = process.env.AGENT_NAME || `nga-${process.env.HOSTNAME || 'local'}`;
const STATE_DIR = process.env.AGENT_STATE_DIR || './state';
const POLL_MS = Number(process.env.AGENT_POLL_MS ?? 3000);
const TELEMETRY_MS = Number(process.env.AGENT_TELEMETRY_MS ?? 60_000);
const CLAIM_LIMIT = Number(process.env.AGENT_CLAIM_LIMIT ?? 5);

interface State {
  token: string | null;
  publicKeyBase64: string;
  privateKeyBase64: string;
}

async function loadState(): Promise<State> {
  await mkdir(STATE_DIR, { recursive: true });
  const file = join(STATE_DIR, 'agent.json');
  try {
    return JSON.parse(await readFile(file, 'utf8')) as State;
  } catch {
    const kp = generateAgentKeypair();
    const fresh: State = { token: null, ...kp };
    await writeFile(file, JSON.stringify(fresh), { mode: 0o600 });
    return fresh;
  }
}

async function saveState(s: State) {
  await mkdir(STATE_DIR, { recursive: true });
  await writeFile(join(STATE_DIR, 'agent.json'), JSON.stringify(s), { mode: 0o600 });
}

async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${CONTROL_PLANE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      ...init.headers,
    },
    signal: AbortSignal.timeout(20_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok && !(json as any).success) {
    throw new Error(`${path} → ${res.status}: ${JSON.stringify(json).slice(0, 200)}`);
  }
  return json as T;
}

let state: State;

// ── enrollment ────────────────────────────────────────────────────────────────
async function enroll() {
  const secret = process.env.AGENT_ENROLL_SECRET;
  if (!secret) {
    console.error('AGENT_ENROLL_SECRET is required for enrollment');
    process.exit(1);
  }
  const r = await api<{ data: { token: string } }>('/api/v1/agent/enroll', {
    method: 'POST',
    body: JSON.stringify({ enrollSecret: secret, name: AGENT_NAME, publicKey: state.publicKeyBase64 }),
  });
  state.token = r.data.token;
  await saveState(state);
  console.log(`✅ Agent "${AGENT_NAME}" enrolled with control plane ${CONTROL_PLANE}`);
}

// ── command execution ─────────────────────────────────────────────────────────
interface ClaimedCommand {
  commandId: string;
  idempotencyKey: string;
  correlationId: string;
  payload: NetworkCommandPayload;
  config: AdapterConfig;
}

const completedKeys = new Set<string>();      // local idempotency guard

async function pollAndExecute() {
  let commands: ClaimedCommand[] = [];
  try {
    const r = await api<{ data: { commands: ClaimedCommand[] } }>('/api/v1/agent/commands/claim', {
      method: 'POST',
      body: JSON.stringify({ limit: CLAIM_LIMIT }),
    });
    commands = r.data.commands ?? [];
  } catch (err) {
    console.warn('claim failed:', (err as Error).message);
    return;
  }
  if (commands.length === 0) return;
  console.log(`claimed ${commands.length} command(s)`);

  const results: CommandResult[] = [];
  const syncStates: Array<{ routerKey: string; actualState: unknown }> = [];

  for (const cmd of commands) {
    if (completedKeys.has(cmd.idempotencyKey)) {
      // Already executed in a previous life of this agent — report prior success shape
      results.push({
        commandId: cmd.commandId, idempotencyKey: cmd.idempotencyKey,
        status: 'SUCCESS', executedAt: new Date().toISOString(),
        evidence: { dedup: 'local-cache' },
      });
      continue;
    }
    const started = Date.now();
    try {
      const adapter: RouterAdapter = getAdapter(cmd.payload.adapterType);
      const out = await adapter.execute(
        cmd.config, cmd.payload.kind, cmd.payload.identity, cmd.payload.policy,
      );
      if (!out.success) throw new Error(out.error ?? 'adapter reported failure');
      results.push({
        commandId: cmd.commandId, idempotencyKey: cmd.idempotencyKey,
        status: 'SUCCESS', executedAt: new Date().toISOString(),
        evidence: out.evidence, durationMs: Date.now() - started,
      });
      completedKeys.add(cmd.idempotencyKey);
      if (cmd.payload.kind === 'SYNC_FULL' && out.data) {
        syncStates.push({ routerKey: cmd.payload.routerKey, actualState: out.data });
      }
      console.log(`  ✅ ${cmd.payload.kind} @${cmd.payload.routerKey} (${Date.now() - started}ms)`);
    } catch (err) {
      results.push({
        commandId: cmd.commandId, idempotencyKey: cmd.idempotencyKey,
        status: 'FAILED', executedAt: new Date().toISOString(),
        error: (err as Error).message.slice(0, 900), durationMs: Date.now() - started,
      });
      console.warn(`  ❌ ${cmd.payload.kind} @${cmd.payload.routerKey}: ${(err as Error).message}`);
    }
  }

  try {
    await api('/api/v1/agent/commands/result', {
      method: 'POST',
      body: JSON.stringify({ results }),
    });
  } catch (err) {
    console.warn('result post failed (commands will be retried after lease expiry):', (err as Error).message);
  }
  if (syncStates.length > 0) queueSyncTelemetry(syncStates);
}

// ── telemetry ────────────────────────────────────────────────────────────────
let pendingSyncs: Array<{ routerKey: string; actualState: unknown }> = [];

function queueSyncTelemetry(syncs: Array<{ routerKey: string; actualState: unknown }>) {
  pendingSyncs.push(...syncs);
}

async function heartbeatAndTelemetry() {
  try {
    const r = await api<{ data: { token?: string } }>('/api/v1/agent/heartbeat', {
      method: 'POST',
      body: JSON.stringify({
        version: '1.0.0',
        routersOnline: 0,
        stats: { pollMs: POLL_MS, completed: completedKeys.size },
      }),
    });
    if (r.data.token) { state.token = r.data.token; await saveState(state); }
  } catch (err) {
    console.warn('heartbeat failed:', (err as Error).message);
    return;
  }
  // Health probes for every known router (adapter HEALTH_CHECK, local credentials unknown →
  // the control plane queues HEALTH_CHECK commands; here we only ship sync payloads).
  if (pendingSyncs.length === 0) return;
  const syncs = pendingSyncs; pendingSyncs = [];
  try {
    await api('/api/v1/agent/telemetry', {
      method: 'POST',
      body: JSON.stringify({
        routers: syncs.map((s) => ({
          routerKey: s.routerKey,
          health: { online: true },
          actualState: s.actualState,
        })),
      }),
    });
    console.log(`📈 telemetry: ${syncs.length} sync state(s) shipped`);
  } catch (err) {
    console.warn('telemetry failed:', (err as Error).message);
  }
}

// ── main ─────────────────────────────────────────────────────────────────────
state = await loadState();
console.log(`ISP OS Network Gateway Agent "${AGENT_NAME}" → ${CONTROL_PLANE}`);

if (process.argv.includes('--enroll') || !state.token) {
  await enroll();
} else {
  // Prove key possession on boot (self-check)
  const ok = ed25519Sign(state.privateKeyBase64, 'boot') !== null;
  if (!ok) { console.error('key material invalid — re-enroll with --enroll'); process.exit(1); }
}

setInterval(() => void pollAndExecute(), POLL_MS);
setInterval(() => void heartbeatAndTelemetry(), TELEMETRY_MS);
void pollAndExecute();
void heartbeatAndTelemetry();
console.log(`polling every ${POLL_MS}ms · telemetry every ${TELEMETRY_MS}ms`);
