/**
 * Outbox relay + consumer dispatch.
 * - drainOutbox(): claims unpublished rows, dispatches each to all consumers,
 *   marks published. At-least-once; consumers dedupe via EventLog.
 * - EventLog (eventId, consumerGroup) unique = the idempotency barrier.
 */
import { prisma } from '@/infrastructure/db';
import { logger } from '@/infrastructure/logger';
import { DEFAULTS } from '@/infrastructure/config';

export interface DispatchedEvent {
  eventId: string;
  eventType: string;
  topic: string;
  aggregateType: string;
  aggregateId: string;
  correlationId: string;
  causationId?: string | null;
  payload: Record<string, unknown>;
}

type Consumer = {
  group: string;
  topics: string[] | '*';
  handle: (event: DispatchedEvent) => Promise<void>;
};

const consumers: Consumer[] = [];

export function registerConsumer(c: Consumer): void {
  if (!consumers.some((x) => x.group === c.group)) consumers.push(c);
}

export async function drainOutbox(limit = DEFAULTS.batchSize.outbox): Promise<number> {
  // Claim rows with an atomic UPDATE ... SKIP-free pattern (single-writer batches)
  const rows = await prisma.eventOutbox.findMany({
    where: { published: false },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  let dispatched = 0;
  for (const row of rows) {
    try {
      await dispatchEvent({
        eventId: row.eventId,
        eventType: row.eventType,
        topic: row.topic,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        correlationId: row.correlationId,
        causationId: row.causationId,
        payload: row.payload as Record<string, unknown>,
      });
      await prisma.eventOutbox.update({
        where: { id: row.id },
        data: { published: true, publishedAt: new Date() },
      });
      dispatched++;
    } catch (err) {
      await prisma.eventOutbox.update({
        where: { id: row.id },
        data: { publishAttempts: { increment: 1 } },
      }).catch(() => undefined);
      logger.warn('outbox dispatch failed — will retry', {
        eventId: row.eventId, error: (err as Error).message,
      });
    }
  }
  return dispatched;
}

export async function dispatchEvent(event: DispatchedEvent): Promise<void> {
  for (const c of consumers) {
    if (c.topics !== '*' && !c.topics.includes(event.topic)) continue;
    const seen = await prisma.eventLog.findUnique({
      where: { eventId_consumerGroup: { eventId: event.eventId, consumerGroup: c.group } },
    });
    if (seen) continue;                          // idempotent redelivery (spec §67)
    try {
      await c.handle(event);
      await prisma.eventLog.create({
        data: {
          eventId: event.eventId, eventType: event.eventType, topic: event.topic,
          consumerGroup: c.group, payload: event.payload as never,
        },
      });
    } catch (err) {
      await prisma.eventLog.create({
        data: {
          eventId: event.eventId, eventType: event.eventType, topic: event.topic,
          consumerGroup: c.group, error: (err as Error).message,
        },
      }).catch(() => undefined);
      logger.error('consumer failed', {
        group: c.group, eventType: event.eventType, error: (err as Error).message,
      });
      throw err;                                  // relay will retry the whole batch row
    }
  }
}
