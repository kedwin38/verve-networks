import { z } from 'zod';
import { handler, ok, parseBody } from '@/infrastructure/http';
import { account } from '@/modules/aaa/service';

const schema = z.object({
  sessionId: z.string().uuid().optional(),
  subscriptionId: z.string().uuid().optional(),
  downloadBytes: z.string(),
  uploadBytes: z.string(),
  source: z.string().optional(),
});

export const POST = handler('aaa.account', async (req) => {
  const body = await parseBody(req, schema);
  return ok(await account({
    sessionId: body.sessionId,
    subscriptionId: body.subscriptionId,
    downloadBytes: BigInt(body.downloadBytes),
    uploadBytes: BigInt(body.uploadBytes),
    source: body.source,
  }));
});
