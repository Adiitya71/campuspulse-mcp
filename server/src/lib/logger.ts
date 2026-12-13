/**
 * Minimal structured logger. Always writes to stderr: for the stdio transport,
 * stdout is reserved for JSON-RPC protocol messages.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';

const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel: Level = (process.env.LOG_LEVEL as Level | undefined) ?? 'info';

/**
 * Personal data never goes to the log: emails become `ab***@host`, phone numbers keep only their last 4 digits.
 * Applied to every string field (and to the message), so a careless `logger.info('x', { email })` is safe.
 */
export function maskPiiText(s: string): string {
  return s
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) =>
      m.replace(/^(.{2})[^@]*(@.*)$/, '$1***$2'),
    )
    .replace(/\+?\d[\d\s-]{8,}\d/g, (m) => `***${m.replace(/\D/g, '').slice(-4)}`);
}
const maskFields = (f: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'string' ? maskPiiText(v) : v]));

function write(level: Level, msg: string, fields?: Record<string, unknown>): void {
  if (order[level] < order[minLevel] || process.env.LOG_SILENT === '1') return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg: maskPiiText(msg),
    ...(fields ? maskFields(fields) : {}),
  });
  process.stderr.write(line + '\n');
}

export const logger = {
  debug: (msg: string, f?: Record<string, unknown>) => write('debug', msg, f),
  info: (msg: string, f?: Record<string, unknown>) => write('info', msg, f),
  warn: (msg: string, f?: Record<string, unknown>) => write('warn', msg, f),
  error: (msg: string, f?: Record<string, unknown>) => write('error', msg, f),
};
export type Logger = typeof logger;
