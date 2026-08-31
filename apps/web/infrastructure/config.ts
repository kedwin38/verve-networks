/** Central env/config with safe defaults. Everything overridable via admin settings at runtime. */

export const env = {
  get NODE_ENV() { return process.env.NODE_ENV ?? 'development'; },
  get isProd() { return process.env.NODE_ENV === 'production'; },
  get AUTH_SECRET() { return process.env.AUTH_SECRET || 'dev-only-secret-change-me-aaaaaaaaaaaaaaaa'; },
  get MASTER_KEYS() { return process.env as unknown as Record<string, string | undefined>; },
  get CRON_SECRET() { return process.env.CRON_SECRET || ''; },
  get AGENT_ENROLL_SECRET() { return process.env.AGENT_ENROLL_SECRET || ''; },
  get BASE_URL() { return process.env.BASE_URL || 'http://localhost:3000'; },
  get LOG_LEVEL() { return process.env.LOG_LEVEL || 'info'; },
  get UPSTASH_URL() { return process.env.UPSTASH_REDIS_REST_URL || ''; },
  get UPSTASH_TOKEN() { return process.env.UPSTASH_REDIS_REST_TOKEN || ''; },
};

export const DEFAULTS = {
  batchSize: { outbox: 100, sweep: 200, commands: 50 },
  agentLeaseSec: 120,
};
