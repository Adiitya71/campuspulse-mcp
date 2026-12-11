import { ProtocolError, ProtocolErrorCode, type CallToolResult } from '@modelcontextprotocol/server';
import { logger } from './logger.js';

/** Machine-readable error codes surfaced to clients (never stack traces or SQL). */
export type ErrorCode =
  'VALIDATION' | 'AUTH' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'UPSTREAM' | 'INTERNAL';

/** Base class for every expected error. `message` is safe to show to users and LLMs. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    /** Optional structured, non-sensitive detail (e.g. suggested alternative slots). */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('VALIDATION', message, details);
  }
}
export class AuthError extends AppError {
  constructor(message = 'Authentication required.') {
    super('AUTH', message);
  }
}
export class ForbiddenError extends AppError {
  constructor(message = 'You are not allowed to perform this action.') {
    super('FORBIDDEN', message);
  }
}
export class NotFoundError extends AppError {
  constructor(message: string) {
    super('NOT_FOUND', message);
  }
}
export class ConflictError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super('CONFLICT', message, details);
  }
}
export class UpstreamError extends AppError {
  constructor(message: string) {
    super('UPSTREAM', message);
  }
}

/**
 * Converts any thrown value into a safe MCP tool error result (`isError: true`).
 * Unexpected errors are logged in full server-side (with the request id) and reported generically.
 */
export function toToolError(err: unknown, requestId: string): CallToolResult {
  const appErr =
    err instanceof AppError
      ? err
      : new AppError('INTERNAL', `Something went wrong on the server (request id ${requestId}).`);
  if (!(err instanceof AppError)) {
    logger.error('unexpected tool error', {
      requestId,
      error: err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : String(err),
    });
  }
  return {
    isError: true,
    content: [{ type: 'text', text: `${appErr.code}: ${appErr.message}` }],
    structuredContent: {
      error: { code: appErr.code, message: appErr.message, requestId, ...appErr.details },
    },
  };
}

/**
 * Maps an error to a JSON-RPC protocol error, for non-tool requests (resources/read, prompts/get).
 * Tools report errors in-band (`isError: true`) instead, so the LLM can read and react to them.
 */
export function toProtocolError(err: unknown, requestId: string): ProtocolError {
  if (err instanceof ProtocolError) return err;
  if (err instanceof AppError) {
    const code =
      err.code === 'NOT_FOUND'
        ? ProtocolErrorCode.ResourceNotFound
        : err.code === 'VALIDATION'
          ? ProtocolErrorCode.InvalidParams
          : err.code === 'INTERNAL' || err.code === 'UPSTREAM'
            ? ProtocolErrorCode.InternalError
            : ProtocolErrorCode.InvalidRequest;
    return new ProtocolError(code, `${err.code}: ${err.message}`, { code: err.code, requestId });
  }
  logger.error('unexpected protocol error', {
    requestId,
    error: err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : String(err),
  });
  return new ProtocolError(
    ProtocolErrorCode.InternalError,
    `Internal server error (request id ${requestId}).`,
    {
      code: 'INTERNAL',
      requestId,
    },
  );
}
