/** HTTP helpers: uniform envelopes, error mapping, correlation IDs, request metrics. */
import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { AppError, ValidationError } from '@isp-os/contracts';
import { logger } from './logger';
import { prisma } from './db';
import { redact } from '@isp-os/crypto';

export function newCorrelationId(): string { return randomUUID(); }

export function ok<T>(data: T, init?: { correlationId?: string; status?: number }) {
  return NextResponse.json(
    { success: true, data, correlationId: init?.correlationId },
    { status: init?.status ?? 200 },
  );
}

export function fail(message: string, status = 400, code = 'ERROR', details?: unknown, correlationId?: string) {
  return NextResponse.json({ success: false, error: message, code, details, correlationId }, { status });
}

/** Wrap a route handler: error mapping + logging + metrics. */
export function handler<Args extends unknown[]>(
  name: string,
  fn: (req: Request, ...args: Args) => Promise<Response>,
) {
  return async (req: Request, ...args: Args): Promise<Response> => {
    const correlationId = req.headers.get('x-correlation-id') ?? newCorrelationId();
    const started = Date.now();
    try {
      const res = await fn(req, ...args);
      res.headers.set('x-correlation-id', correlationId);
      void recordMetric(req.method, new URL(req.url).pathname, res.status, Date.now() - started);
      return res;
    } catch (err) {
      const durationMs = Date.now() - started;
      if (err instanceof AppError) {
        void recordMetric(req.method, new URL(req.url).pathname, err.httpStatus, durationMs);
        if (err.httpStatus >= 500) logger.error(name, { error: err.message, correlationId, code: err.code });
        return fail(err.message, err.httpStatus, err.code, err.details, correlationId);
      }
      logger.error(`${name} unhandled`, {
        error: (err as Error).message,
        stack: (err as Error).stack,
        correlationId,
        body: redact(safeJson(await safeClone(req))),
      });
      void recordMetric(req.method, new URL(req.url).pathname, 500, durationMs);
      return fail('Internal server error', 500, 'INTERNAL', undefined, correlationId);
    }
  };
}

async function safeClone(req: Request): Promise<unknown> {
  try { return await req.clone().json(); } catch { return null; }
}
function safeJson(v: unknown): unknown { return v; }

async function recordMetric(method: string, route: string, status: number, durationMs: number) {
  try {
    await prisma.apiRouteMetric.create({ data: { route, method, status, durationMs } });
  } catch { /* metrics are best-effort */ }
}

/** Minimal structural type satisfied by Zod schemas (keeps http.ts dependency-free). */
export interface Parser<T> {
  safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } };
}

/** Parse+validate JSON body with a Zod-like schema. */
export async function parseBody<T>(req: Request, schema: Parser<T>): Promise<T> {
  let raw: unknown;
  try { raw = await req.json(); } catch {
    throw new ValidationError('Request body must be valid JSON');
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError('Validation failed', result.error.issues.map((i) => ({
      field: (i.path as (string | number)[]).join('.'), message: i.message,
    })));
  }
  return result.data;
}

export function parseQuery<T>(req: Request, schema: Parser<T>): T {
  const url = new URL(req.url);
  const obj: Record<string, string> = {};
  url.searchParams.forEach((v, k) => { obj[k] = v; });
  const result = schema.safeParse(obj);
  if (!result.success) {
    throw new ValidationError('Invalid query parameters', result.error.issues.map((i) => ({
      field: (i.path as (string | number)[]).join('.'), message: i.message,
    })));
  }
  return result.data;
}

export function clientIp(req: Request): string {
  const fwd = req.headers.get('x-forwarded-for');
  return (fwd ? fwd.split(',')[0].trim() : null)
    ?? req.headers.get('x-real-ip')
    ?? '127.0.0.1';
}
