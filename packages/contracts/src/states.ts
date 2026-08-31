/**
 * Canonical state enumerations and transition maps for every stateful entity.
 * Single source of truth — Prisma enums mirror these strings exactly.
 * Invalid transitions are rejected by domain services via assertTransition().
 */

// ── Customer (spec §7) ────────────────────────────────────────────────────────
export const CUSTOMER_STATUSES = ['PENDING', 'ACTIVE', 'SUSPENDED', 'BLOCKED', 'DELETED'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

// ── Subscription (spec §12, §94, §99) ─────────────────────────────────────────
export const SUBSCRIPTION_STATUSES = [
  'PENDING', 'ACTIVE', 'FUP', 'EXPIRED', 'SUSPENDED', 'CANCELLED', 'FAILED',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Allowed subscription transitions — spec §94 state-machine discipline. */
export const SUBSCRIPTION_TRANSITIONS: Record<SubscriptionStatus, SubscriptionStatus[]> = {
  PENDING:   ['ACTIVE', 'CANCELLED', 'FAILED'],
  ACTIVE:    ['FUP', 'SUSPENDED', 'EXPIRED', 'CANCELLED'],
  FUP:       ['ACTIVE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'],
  SUSPENDED: ['ACTIVE', 'EXPIRED', 'CANCELLED'],
  EXPIRED:   [],                    // terminal (renewal creates a new subscription)
  CANCELLED: [],
  FAILED:    [],
};

// ── Network provisioning, decoupled from business state (spec §68, §95) ───────
export const PROVISION_STATUSES = [
  'NOT_REQUIRED', 'REQUESTED', 'QUEUED', 'APPLYING', 'VERIFYING',
  'APPLIED', 'FAILED', 'RETRYING', 'PERMANENT_FAILURE',
] as const;
export type ProvisionStatus = (typeof PROVISION_STATUSES)[number];

export const PROVISION_TRANSITIONS: Record<ProvisionStatus, ProvisionStatus[]> = {
  NOT_REQUIRED:     ['REQUESTED'],
  REQUESTED:        ['QUEUED', 'APPLYING', 'FAILED'],
  QUEUED:           ['APPLYING', 'FAILED', 'RETRYING'],
  APPLYING:         ['VERIFYING', 'FAILED', 'RETRYING'],
  VERIFYING:        ['APPLIED', 'FAILED', 'RETRYING'],
  FAILED:           ['RETRYING', 'PERMANENT_FAILURE'],
  RETRYING:         ['QUEUED', 'APPLYING', 'FAILED'],
  APPLIED:          ['REQUESTED'],        // re-apply on policy change
  PERMANENT_FAILURE:['RETRYING'],         // manual operator retry
};

// ── Payment (spec §13) ────────────────────────────────────────────────────────
export const PAYMENT_STATUSES = [
  'INITIATED', 'PENDING', 'SUCCESS', 'FAILED', 'CANCELLED', 'REVERSED', 'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> = {
  INITIATED: ['PENDING', 'FAILED', 'CANCELLED'],
  PENDING:   ['SUCCESS', 'FAILED', 'CANCELLED'],
  SUCCESS:   ['REVERSED', 'REFUNDED'],
  FAILED:    ['PENDING'],                 // retry after failure
  CANCELLED: ['INITIATED'],
  REVERSED:  [],
  REFUNDED:  [],
};

// ── Session (spec §18) ────────────────────────────────────────────────────────
export const SESSION_STATUSES = [
  'CREATED', 'AUTHENTICATING', 'AUTHENTICATED', 'AUTHORIZED', 'ONLINE',
  'THROTTLED', 'DISCONNECTING', 'ENDED',
  'AUTH_FAILED', 'PROVISIONING_FAILED', 'NETWORK_ERROR', 'ACCOUNT_EXPIRED',
] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SESSION_TRANSITIONS: Record<SessionStatus, SessionStatus[]> = {
  CREATED:            ['AUTHENTICATING', 'AUTH_FAILED', 'ENDED'],
  AUTHENTICATING:     ['AUTHENTICATED', 'AUTH_FAILED', 'ENDED'],
  AUTHENTICATED:      ['AUTHORIZED', 'ACCOUNT_EXPIRED', 'ENDED'],
  AUTHORIZED:         ['ONLINE', 'PROVISIONING_FAILED', 'ENDED'],
  ONLINE:             ['THROTTLED', 'DISCONNECTING', 'NETWORK_ERROR', 'ENDED'],
  THROTTLED:          ['ONLINE', 'DISCONNECTING', 'ACCOUNT_EXPIRED', 'ENDED'],
  DISCONNECTING:      ['ENDED'],
  ENDED:              [],
  AUTH_FAILED:        ['ENDED'],
  PROVISIONING_FAILED:['ENDED'],
  NETWORK_ERROR:      ['ONLINE', 'ENDED'],
  ACCOUNT_EXPIRED:    ['ENDED'],
};

// ── FUP (spec §23) ────────────────────────────────────────────────────────────
export const FUP_STATUSES = ['NORMAL', 'WARNING', 'FUP_REACHED', 'THROTTLED'] as const;
export type FupStatus = (typeof FUP_STATUSES)[number];

export const FUP_TRANSITIONS: Record<FupStatus, FupStatus[]> = {
  NORMAL:     ['WARNING', 'FUP_REACHED'],
  WARNING:    ['NORMAL', 'FUP_REACHED'],
  FUP_REACHED:['THROTTLED', 'NORMAL'],
  THROTTLED:  ['NORMAL', 'WARNING'],      // THROTTLED → EXPIRED handled by subscription
};

// ── NetworkCommand (spec §32, §59) ────────────────────────────────────────────
export const COMMAND_STATUSES = [
  'QUEUED', 'LEASED', 'EXECUTING', 'VERIFYING', 'SUCCESS',
  'FAILED', 'RETRY_PENDING', 'PERMANENT_FAILURE', 'EXPIRED',
] as const;
export type CommandStatus = (typeof COMMAND_STATUSES)[number];

// ── Job (spec §59) ────────────────────────────────────────────────────────────
export const JOB_STATUSES = ['QUEUED', 'RUNNING', 'SUCCESS', 'FAILED', 'RETRYING', 'CANCELLED'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

// ── Router health (spec §31) ──────────────────────────────────────────────────
export const ROUTER_STATUSES = [
  'ONLINE', 'DEGRADED', 'OFFLINE', 'AUTH_FAILED', 'UNREACHABLE', 'MAINTENANCE', 'UNKNOWN',
] as const;
export type RouterStatus = (typeof ROUTER_STATUSES)[number];

// ── Helpers ───────────────────────────────────────────────────────────────────
export function canTransition<T extends string>(
  map: Record<T, T[]>, from: T, to: T,
): boolean {
  return (map[from] ?? []).includes(to);
}

export class TransitionError extends Error {
  constructor(
    public readonly entity: string,
    public readonly from: string,
    public readonly to: string,
  ) {
    super(`Invalid ${entity} transition: ${from} → ${to}`);
    this.name = 'TransitionError';
  }
}

export function assertTransition<T extends string>(
  map: Record<T, T[]>, entity: string, from: T, to: T,
): void {
  if (from === to) return;
  if (!canTransition(map, from, to)) throw new TransitionError(entity, from, to);
}
