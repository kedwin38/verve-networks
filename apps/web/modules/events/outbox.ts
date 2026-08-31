/**
 * Transactional outbox (spec §66): state changes and their events commit
 * atomically; a relay (post-request + cron) publishes to the in-process
 * dispatcher with idempotent, at-least-once consumer semantics (spec §67).
 * Swapping the dispatcher's transport for Vercel Queues later is a one-file change.
 */
import { randomUUID } from 'node:crypto';
import type { EventType } from '@isp-os/contracts';
import { getTopicForEvent } from '@isp-os/contracts';
import type { Prisma, PrismaClient } from '@prisma/client';
import { logger } from '@/infrastructure/logger';
import { drainOutbox, dispatchEvent } from './dispatcher';

type Tx = Prisma.TransactionClient | PrismaClient;

export interface EnqueueEventInput {
  eventType: EventType;
  aggregateType: string;
  aggregateId: string;
  correlationId: string;
  causationId?: string;
  payload: Record<string, unknown>;
  source?: string;
}

/** Call inside the same transaction as the state change. */
export function enqueueEvent(tx: Tx, input: EnqueueEventInput) {
  return tx.eventOutbox.create({
    data: {
      eventId: randomUUID(),
      eventType: input.eventType,
      topic: getTopicForEvent(input.eventType),
      aggregateType: input.aggregateType,
      aggregateId: input.aggregateId,
      correlationId: input.correlationId,
      causationId: input.causationId,
      payload: {
        ...(input.payload as Record<string, unknown>),
        __source: input.source ?? 'unknown',
        __aggregateType: input.aggregateType,
        __aggregateId: input.aggregateId,
        __correlationId: input.correlationId,
        __causationId: input.causationId,
        __timestamp: new Date().toISOString(),
      } as unknown as Prisma.InputJsonValue,
    },
  });
}

/**
 * Fire-and-forget drain after a mutation (best-effort latency optimization;
 * the cron relay guarantees delivery). Safe to call repeatedly.
 */
export function drainOutboxAsync(): void {
  void drainOutbox().catch((e) => logger.warn('post-request outbox drain failed (cron will retry)', { error: e.message }));
}

export { drainOutbox, dispatchEvent };
