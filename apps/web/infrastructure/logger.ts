/** Structured logging with correlation IDs (spec §78, §80). Pino if available. */
import { env } from './config';

type Level = 'debug' | 'info' | 'warn' | 'error';
const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[(env.LOG_LEVEL as Level) in LEVELS ? (env.LOG_LEVEL as Level) : 'info'];

let pino: ((opts?: unknown) => any) | null | undefined;
async function getPino() {
  if (pino === undefined) {
    try { pino = (await import('pino')).default as any; }
    catch { pino = null; }
  }
  return pino;
}
const pinoInstance: Promise<any> = getPino().then((p) => (p ? p({ level: env.LOG_LEVEL, base: undefined }) : null));

function emit(level: Level, msg: string, meta?: Record<string, unknown>) {
  if (LEVELS[level] < threshold) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...meta });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
  void pinoInstance.then((p) => p?.[level](meta ?? {}, msg));
}

export const logger = {
  debug: (msg: string, meta?: Record<string, unknown>) => emit('debug', msg, meta),
  info: (msg: string, meta?: Record<string, unknown>) => emit('info', msg, meta),
  warn: (msg: string, meta?: Record<string, unknown>) => emit('warn', msg, meta),
  error: (msg: string, meta?: Record<string, unknown>) => emit('error', msg, meta),
  child(bindings: Record<string, unknown>) {
    return {
      debug: (msg: string, meta?: Record<string, unknown>) => emit('debug', msg, { ...bindings, ...meta }),
      info: (msg: string, meta?: Record<string, unknown>) => emit('info', msg, { ...bindings, ...meta }),
      warn: (msg: string, meta?: Record<string, unknown>) => emit('warn', msg, { ...bindings, ...meta }),
      error: (msg: string, meta?: Record<string, unknown>) => emit('error', msg, { ...bindings, ...meta }),
    };
  },
};
