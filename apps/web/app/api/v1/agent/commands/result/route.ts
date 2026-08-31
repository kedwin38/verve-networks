/** Agent posts command results (VERIFYING evidence included). */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requireAgent } from '@/infrastructure/guards';
import { reportCommandResult } from '@/modules/network/service';

const resultSchema = z.object({
  commandId: z.string().uuid(),
  idempotencyKey: z.string(),
  status: z.enum(['SUCCESS', 'FAILED']),
  executedAt: z.string(),
  evidence: z.record(z.unknown()).optional(),
  error: z.string().max(1000).optional(),
  durationMs: z.number().int().optional(),
});

const schema = z.object({ results: z.array(resultSchema).min(1).max(20) });

export const maxDuration = 60;

export const POST = handler('agent.result', async (req) => {
  const agent = requireAgent(req);
  const body = await parseBody(req, schema);
  const out = [];
  for (const r of body.results) {
    out.push(await reportCommandResult(r, agent.name));
  }
  return ok({ processed: out.length });
});
