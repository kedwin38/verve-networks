/** Agent claims due NetworkCommands (with resolved adapter configs). */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requireAgent } from '@/infrastructure/guards';
import { claimCommands } from '@/modules/network/service';

const schema = z.object({
  routerKeys: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(10).optional(),
});

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export const POST = handler('agent.claim', async (req) => {
  const agent = requireAgent(req);
  const body = await parseBody(req, schema).catch(() => ({}) as z.infer<typeof schema>);
  const commands = await claimCommands(agent.name, body.routerKeys ?? [], body.limit ?? 5);
  return ok({ commands, pollAfterMs: commands.length === 0 ? 5000 : 0 });
});
