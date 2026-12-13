import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import * as z from 'zod/v4';
import { AuthFailure, type Caller } from '../accounts/service.js';
import type { AppDeps } from '../context.js';
import { AppError } from '../lib/errors.js';
import { writeAudit } from '../lib/audit.js';
import { logger } from '../lib/logger.js';

/**
 * Small helpers shared by the /api routes: a request id on every request (also sent back as the
 * X-Request-Id header and shown on error pages), one error mapper (zod → 400, AppError → its status, anything
 * else → a generic 500 that never leaks internals), pagination parsing, audit writing and CSV output with
 * spreadsheet-formula protection.
 */
const STATUS: Record<string, number> = {
  VALIDATION: 400,
  AUTH: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UPSTREAM: 502,
  INTERNAL: 500,
};

/** Assigns `res.locals.requestId` (client-supplied ids are ignored: they could forge log lines). */
export const requestId: RequestHandler = (_req, res, next) => {
  const id = randomUUID();
  res.locals.requestId = id;
  res.set('X-Request-Id', id);
  next();
};

export const rid = (res: Response): string => (res.locals.requestId as string | undefined) ?? randomUUID();
export const callerOf = (res: Response): Caller => res.locals.caller as Caller;

export function sendError(res: Response, status: number, error: string, message: string, extra: object = {}) {
  res.status(status).json({ error, message, request_id: rid(res), ...extra });
}

/** Wraps an async route handler so every failure ends in a JSON error. */
export const route =
  (fn: (req: Request, res: Response) => Promise<void> | void): RequestHandler =>
  (req: Request, res: Response, _next: NextFunction) => {
    Promise.resolve()
      .then(() => fn(req, res))
      .catch((err: unknown) => {
        if (err instanceof AuthFailure) return sendError(res, err.status, err.code, err.message);
        if (err instanceof z.ZodError)
          return sendError(
            res,
            400,
            'invalid_input',
            err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '),
          );
        if (err instanceof AppError)
          return sendError(res, STATUS[err.code] ?? 500, err.code.toLowerCase(), err.message, {
            ...(err.details ? { details: err.details } : {}),
          });
        logger.error('api error', { requestId: rid(res), path: req.path, error: String(err) });
        sendError(res, 500, 'internal', 'Something went wrong on the server.');
      });
  };

/** Strict body/query parsing: unknown fields are rejected. */
export const parse = <T extends z.ZodType>(schema: T, data: unknown): z.infer<T> => schema.parse(data ?? {});
export const strict = <T extends z.core.$ZodShape>(shape: T) => z.object(shape).strict();
export const idParam = (req: Request, name = 'id'): number =>
  z.coerce.number().int().positive().parse(req.params[name]);

/** page / page_size / sort / dir from the query string, with safe bounds. */
export function pageQuery(req: Request, sorts: readonly string[], defaultSort: string) {
  const q = z
    .object({
      page: z.coerce.number().int().min(1).max(10_000).default(1),
      page_size: z.coerce.number().int().min(1).max(100).default(20),
      sort: z.string().default(defaultSort),
      dir: z.enum(['asc', 'desc']).default('desc'),
    })
    .parse(req.query);
  const sort = sorts.includes(q.sort) ? q.sort : defaultSort;
  return { page: q.page, pageSize: q.page_size, offset: (q.page - 1) * q.page_size, sort, dir: q.dir };
}

export const pageBody = <T>(rows: T[], total: number, page: number, pageSize: number) => ({
  rows,
  total,
  page,
  page_size: pageSize,
  pages: Math.max(1, Math.ceil(total / pageSize)),
});

/** Writes an audit row for an API action (tool column = action name, e.g. "admin.user.suspend"). */
export function audit(deps: AppDeps, res: Response, action: string, args: unknown, outcome = 'ok'): void {
  const c = res.locals.caller as Caller | undefined;
  writeAudit(deps.repos, {
    userId: c?.userId ?? null,
    tool: action,
    args,
    outcome,
    requestId: rid(res),
    ts: deps.now(),
  });
}

/** One CSV cell: quoted, and neutralised if a spreadsheet would read it as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}
export const csv = (header: string[], rows: unknown[][]): string =>
  [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

export const maskEmail = (e: string): string => e.replace(/^(.{2})[^@]*(@.*)$/, '$1***$2');
export const maskPhone = (p: string): string => p.replace(/(\+?\d{2})\d{6}(\d{4})/, '$1******$2');
/** Masks emails and phone numbers inside free text (audit args). */
export const maskPii = (s: string): string =>
  s
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => maskEmail(m))
    .replace(/\+91\d{10}/g, (m) => maskPhone(m));
