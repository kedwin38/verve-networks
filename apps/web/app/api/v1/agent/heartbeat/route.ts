/** Agent heartbeat + short-lived token renewal. */
import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { requireAgent } from '@/infrastructure/guards';
import { env } from '@/infrastructure/config';
import { prisma } from '@/infrastructure/db';
import { signJwt } from '@isp-os/crypto';
import type { AgentJwt } from '@isp-os/crypto';

const schema = z.object({
  version: z.string().optional(),
  routersOnline: z.number().int().optional(),
  stats: z.record(z.unknown()).optional(),
});

export const POST = handler('agent.heartbeat', async (req) => {
  const agent = requireAgent(req);
  const body = await parseBody(req, schema).catch(() => ({}) as z.infer<typeof schema>);
  const row = await prisma.agentIdentity.update({
    where: { id: agent.sub },
    data: { lastSeenAt: new Date(), metadata: { ...(body as object) } as never },
  });
  const payload: AgentJwt = {
    kind: 'agent', sub: row.id, name: row.name, siteId: row.siteId, ver: row.tokenVersion,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 15 * 60,
  };
  return ok({ agentId: row.id, tokenExpiresIn: 900, token: signJwt(payload, env.AUTH_SECRET) });
});
