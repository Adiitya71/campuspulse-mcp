import 'dotenv/config';
import * as z from 'zod/v4';

/**
 * The ONE place that decides the host's addresses. Everything else (CSP, origin checks,
 * the sandbox proxy's allow-list, the URLs printed at startup, the browser's sandbox URL)
 * derives from here.
 *
 * Local default is http://127.0.0.1, not http://localhost: browsers never apply HSTS or
 * automatic https upgrades to IP addresses, while an HSTS entry for "localhost" left by any
 * other dev server (all ports, includeSubDomains) makes Safari fetch http://localhost assets
 * over https, where nothing listens. https is used only when PUBLIC_URL/SANDBOX_URL say so
 * (production behind a TLS proxy).
 */
const Env = z.object({
  HOST_BIND: z.string().default('127.0.0.1'),
  HOST_PORT: z.coerce.number().int().min(1).max(65535).default(5173),
  SANDBOX_PORT: z.coerce.number().int().min(1).max(65535).default(5174),
  /** Public URL of the host app (default http://127.0.0.1:HOST_PORT). */
  PUBLIC_URL: z.url().optional(),
  /** Public URL of the sandbox proxy; must be a DIFFERENT origin (default http://127.0.0.1:SANDBOX_PORT). */
  SANDBOX_URL: z.url().optional(),
  MCP_TRANSPORT: z.enum(['stdio', 'http']).default('stdio'),
  MCP_URL: z.url().default('http://127.0.0.1:3001/mcp'),
  LLM_PROVIDER: z.enum(['gemini', 'mock']).default('mock'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  CAMPUS_TIMEZONE: z.string().default('Asia/Kolkata'),
  /** Seeded demo keys (written by `npm run seed`). */
  CAMPUSPULSE_KEYS_FILE: z.string().default('.keys.local.json'),
  /** How long the host waits for an MCP connection before reporting an error to the UI. */
  MCP_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15000),
});

export type HostConfig = z.infer<typeof Env>;
export const loadHostConfig = (env: NodeJS.ProcessEnv = process.env): HostConfig => Env.parse(env);

export interface HostOrigins {
  /** Canonical URL to open in the browser. */
  publicUrl: string;
  /** Canonical sandbox proxy origin given to the browser. */
  sandboxOrigin: string;
  /** Origins the host page may be served from (canonical + the localhost/127.0.0.1 alias for local use). */
  hostOrigins: string[];
  /** Origins the sandbox proxy may be served from (same aliasing). */
  sandboxOrigins: string[];
}

const LOCAL = new Set(['127.0.0.1', 'localhost']);
/** The origin plus its local alias (localhost <-> 127.0.0.1), same scheme and port. */
function withLocalAlias(origin: string): string[] {
  const u = new URL(origin);
  if (!LOCAL.has(u.hostname)) return [u.origin];
  const alt = new URL(u.origin);
  alt.hostname = u.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  return [u.origin, alt.origin];
}

export function hostOrigins(cfg: HostConfig): HostOrigins {
  const pub = new URL(cfg.PUBLIC_URL ?? `http://127.0.0.1:${cfg.HOST_PORT}`);
  const sbx = new URL(cfg.SANDBOX_URL ?? `${pub.protocol}//${pub.hostname}:${cfg.SANDBOX_PORT}`);
  if (pub.origin === sbx.origin) throw new Error('SANDBOX_URL must be a different origin than PUBLIC_URL');
  return {
    publicUrl: pub.origin,
    sandboxOrigin: sbx.origin,
    hostOrigins: withLocalAlias(pub.origin),
    sandboxOrigins: withLocalAlias(sbx.origin),
  };
}
