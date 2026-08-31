/**
 * Next.js server-start hook: provisions the database on first boot
 * (schema push + idempotent seed) and logs clear guidance when env vars
 * are missing. Runs once per server process; never throws.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;   // skip edge workers
  const { bootstrapDatabase } = await import('./infrastructure/bootstrap');
  await bootstrapDatabase();
}
