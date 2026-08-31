/**
 * Realtime NOC feed via Server-Sent Events (spec §53).
 * SSE works on every platform (no WebSocket beta dependency); the dashboard
 * EventSource reconnects automatically. Upgrade path: Vercel WebSockets beta.
 */
import { requirePermissionOrThrow } from '@/infrastructure/guards';
import { prisma } from '@/infrastructure/db';
import { env } from '@/infrastructure/config';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(req: Request) {
  try {
    await requirePermissionOrThrow('monitoring.read');
  } catch {
    return new Response('Unauthorized', { status: 401 });
  }
  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      send('hello', { ok: true, ts: Date.now() });
      let cursor = new Date();
      const interval = setInterval(async () => {
        try {
          const events = await prisma.eventLog.findMany({
            where: { processedAt: { gt: cursor } },
            orderBy: { processedAt: 'asc' }, take: 50,
          });
          const alerts = await prisma.alert.findMany({
            where: { openedAt: { gt: cursor }, status: 'OPEN' }, take: 10,
          });
          if (events.length > 0) {
            cursor = events[events.length - 1].processedAt;
            send('events', events.map((e) => ({
              eventType: e.eventType, consumerGroup: e.consumerGroup,
              error: e.error, processedAt: e.processedAt,
            })));
          }
          for (const a of alerts) {
            send('alert', { id: a.id, ruleKey: a.ruleKey, severity: a.severity, message: a.message });
          }
          send('heartbeat', { ts: Date.now() });
        } catch { /* keep the stream alive on transient DB errors */ }
      }, 3000);
      req.signal.addEventListener('abort', () => {
        closed = true;
        clearInterval(interval);
        try { controller.close(); } catch { /* */ }
      });
      // Hard stop before maxDuration; client EventSource auto-reconnects
      setTimeout(() => {
        closed = true; clearInterval(interval);
        try { controller.close(); } catch { /* */ }
      }, (env.isProd ? 240 : 30) * 1000);
    },
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
