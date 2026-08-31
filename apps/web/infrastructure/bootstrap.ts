/**
 * Boot-time database provisioning — makes deployment one-step:
 * set DATABASE_URL (+ secrets) → deploy → schema + seed happen automatically.
 *
 * Safe by construction:
 *  - runs once per process (global flag), never throws (app still boots),
 *  - skips instantly when DATABASE_URL is absent (logs exactly what's missing),
 *  - schema push only when tables are missing; seed is idempotent (upserts),
 *  - DATABASE_AUTO_PROVISION=false disables it entirely.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const g = globalThis as unknown as { __ispOsBootstrap?: Promise<void> };

export function bootstrapDatabase(): Promise<void> {
  g.__ispOsBootstrap ??= run().catch((err) => {
    // Never crash the server on bootstrap failure — routes surface real errors.
    console.error('[isp-os bootstrap] FAILED (app continues; DB calls will error):', (err as Error).message);
  });
  return g.__ispOsBootstrap;
}

async function run(): Promise<void> {
  const required = ['DATABASE_URL', 'AUTH_SECRET', 'MASTER_KEY'] as const;
  const missing = required.filter((k) => !process.env[k]);
  if (!process.env.DATABASE_URL) {
    console.error(
      `\n[isp-os bootstrap] ✖ Missing required environment variables: ${missing.join(', ')}\n` +
      `  Add them in Railway → Variables, then redeploy:\n` +
      `    DATABASE_URL   = ${'${Postgres.DATABASE_URL}'}  (reference to your Postgres service)\n` +
      `    AUTH_SECRET    = random 32+ chars\n` +
      `    MASTER_KEY     = base64 of 32 bytes: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"\n` +
      `  Optional: ADMIN_EMAIL, ADMIN_PASSWORD, AGENT_ENROLL_SECRET, MPESA_ENV=mock, CRON_SECRET\n`,
    );
    return;
  }
  if (missing.length > 0) {
    console.warn(`[isp-os bootstrap] ⚠ optional-but-recommended vars missing: ${missing.join(', ')}`);
  }
  if (process.env.DATABASE_AUTO_PROVISION === 'false') {
    console.log('[isp-os bootstrap] auto-provision disabled (DATABASE_AUTO_PROVISION=false)');
    return;
  }

  const { prisma } = await import('./db');

  // 1) Schema present? (cheap catalog probe)
  let tablesReady = false;
  try {
    const probe = await prisma.$queryRawUnsafe<Array<{ ok: boolean }>>(
      `SELECT to_regclass('public."SystemSetting"') IS NOT NULL AS ok`,
    );
    tablesReady = probe[0]?.ok === true;
  } catch (err) {
    console.error('[isp-os bootstrap] cannot reach database:', (err as Error).message);
    return;
  }

  // 2) Push schema when missing
  if (!tablesReady) {
    const schema = findSchema();
    if (!schema) {
      console.error('[isp-os bootstrap] schema.prisma not found in deployment — run `npx prisma db push` manually');
      return;
    }
    console.log('[isp-os bootstrap] no tables detected → applying schema (prisma db push)…');
    execFileSync('npx', ['--yes', 'prisma', 'db', 'push', '--schema', schema, '--skip-generate'], {
      stdio: 'inherit',
      timeout: 120_000,
      env: process.env,
    });
    console.log('[isp-os bootstrap] schema applied ✔');
  }

  // 3) Seed when empty (admin table empty = fresh install)
  const adminCount = await prisma.adminUser.count();
  if (adminCount === 0) {
    console.log('[isp-os bootstrap] empty database → seeding (RBAC, admin, packages, settings)…');
    const { seed } = await import('@isp-os/db/seed');
    await seed(prisma);
    console.log(
      `[isp-os bootstrap] seed complete ✔  admin login: ${process.env.ADMIN_EMAIL || 'admin@isp.local'} / ADMIN_PASSWORD env (default ChangeMe!2026)`,
    );
  } else {
    console.log(`[isp-os bootstrap] database ready ✔ (${adminCount} admin user(s), tables present)`);
  }
}

function findSchema(): string | null {
  const candidates = [
    join(process.cwd(), 'packages/db/prisma/schema.prisma'),   // Railway / monorepo root cwd
    join(process.cwd(), '../../packages/db/prisma/schema.prisma'), // apps/web cwd (dev)
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}
