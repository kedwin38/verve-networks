/**
 * Deployment fingerprint — public, no auth.
 * GET /api/version → build identity + DB bootstrap status.
 * If this doesn't match the code you pushed, the deploy is stale.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { prisma } from '@/infrastructure/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  let deployId = 'unknown';
  for (const p of [join(process.cwd(), 'RAILWAY_DEPLOY_ID'), join(process.cwd(), '../../RAILWAY_DEPLOY_ID')]) {
    if (existsSync(p)) { deployId = readFileSync(p, 'utf8').trim(); break; }
  }
  let database: string;
  try {
    await prisma.$queryRawUnsafe('SELECT 1');
    const tables = await prisma.$queryRawUnsafe<Array<{ ok: boolean }>>(
      `SELECT to_regclass('public."SystemSetting"') IS NOT NULL AS ok`,
    );
    database = tables[0]?.ok ? 'ready' : 'connected-but-no-tables';
  } catch (err) {
    database = `unreachable: ${(err as Error).message.slice(0, 120)}`;
  }
  return NextResponse.json({
    version: '1.0.2',
    deployId,
    node: process.version,
    database,
    env: {
      DATABASE_URL: Boolean(process.env.DATABASE_URL),
      AUTH_SECRET: Boolean(process.env.AUTH_SECRET),
      MASTER_KEY: Boolean(process.env.MASTER_KEY),
      MPESA_ENV: process.env.MPESA_ENV ?? '(unset)',
    },
    checkedAt: new Date().toISOString(),
  });
}
