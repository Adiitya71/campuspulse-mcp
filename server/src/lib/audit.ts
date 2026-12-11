import type { Repos } from '../db/repos.js';
import { logger } from './logger.js';

const SECRET_KEY = /key|token|secret|password|authorization/i;
const MAX_ARGS_JSON = 4000;

/** Deep-copies arguments, replacing any secret-looking field with "[REDACTED]". */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[DEPTH]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SECRET_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1),
      ]),
    );
  }
  return value;
}

/** Writes one audit row. Never throws: an audit failure must not break the tool call. */
export function writeAudit(
  repos: Repos,
  entry: { userId: number | null; tool: string; args: unknown; outcome: string; requestId: string; ts: Date },
): void {
  try {
    let argsJson = JSON.stringify(redact(entry.args ?? {}));
    if (argsJson.length > MAX_ARGS_JSON) argsJson = argsJson.slice(0, MAX_ARGS_JSON) + '…';
    repos.insertAudit({
      ts: entry.ts.toISOString(),
      userId: entry.userId,
      tool: entry.tool,
      argsJson,
      outcome: entry.outcome,
      requestId: entry.requestId,
    });
  } catch (err) {
    logger.error('audit write failed', { requestId: entry.requestId, error: String(err) });
  }
}
