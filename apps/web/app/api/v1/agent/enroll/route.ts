/**
 * Agent enrollment (spec §39 credential isolation).
 * One-time: agent presents ENROLL_SECRET + its generated ed25519 public key;
 * we record an AgentIdentity and return a signed agent JWT for polling.
 */
import { z } from 'zod';
import { handler, ok, parseBody, clientIp } from '@/infrastructure/http';
import { env } from '@/infrastructure/config';
import { AuthError } from '@isp-os/contracts';
import { prisma } from '@/infrastructure/db';
import { signJwt } from '@isp-os/crypto';
import type { AgentJwt } from '@isp-os/crypto';
import { recordAudit } from '@/modules/audit/service';
import { safeEqual } from '@isp-os/crypto';

const schema = z.object({
  enrollSecret: z.string().min(10),
  name: z.string().min(2).max(60).regex(/^[a-zA-Z0-9._-]+$/),
  siteId: z.string().uuid().nullable().optional(),
  publicKey: z.string().min(32),
});

export const POST = handler('agent.enroll', async (req) => {
  const body = await parseBody(req, schema);
  if (!env.AGENT_ENROLL_SECRET || !safeEqual(body.enrollSecret, env.AGENT_ENROLL_SECRET)) {
    throw new AuthError('Invalid enrollment secret');
  }
  const revoked = await prisma.agentIdentity.findUnique({ where: { name: body.name } });
  if (revoked?.revokedAt) throw new AuthError('Agent identity revoked');
  const agent = await prisma.agentIdentity.upsert({
    where: { name: body.name },
    update: { publicKey: body.publicKey, siteId: body.siteId ?? null, revokedAt: null },
    create: { name: body.name, siteId: body.siteId ?? null, publicKey: body.publicKey },
  });
  const payload: AgentJwt = {
    kind: 'agent', sub: agent.id, name: agent.name, siteId: agent.siteId,
    ver: agent.tokenVersion,
    iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 365 * 86_400,
  };
  await recordAudit({
    actorType: 'AGENT', actorId: agent.id, action: 'agent.enroll',
    resourceType: 'AgentIdentity', resourceId: agent.id, sourceIp: clientIp(req),
  });
  return ok({ agentId: agent.id, token: signJwt(payload, env.AUTH_SECRET) });
});
