import { fileURLToPath } from 'node:url';
/**
 * CampusPulse host: chat UI + LLM loop + MCP client + protocol inspector.
 *   http://localhost:HOST_PORT     the app (index.html, app.js)
 *   http://localhost:SANDBOX_PORT  sandbox proxy (separate origin) for ui:// views
 * API keys stay on this backend; the browser only knows a session id and a role name.
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Server } from 'node:http';
import express, { type Request, type Response } from 'express';
import helmet from 'helmet';
import * as z from 'zod/v4';
import { runTurn, type Session } from './agent.js';
import { loadHostConfig, type HostConfig } from './config.js';
import { inspector } from './inspector.js';
import { createProvider } from './llm/index.js';
import type { LlmProvider } from './llm/types.js';
import { loadSeededUsers, McpConnections } from './mcpClient.js';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const ROLES = ['student', 'organizer', 'admin'] as const;
const MAX_SESSIONS = 200;

function today(tz: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export interface HostApp {
  close(): Promise<void>;
  hostUrl: string;
  sandboxUrl: string;
  llm: LlmProvider;
}

export async function startHost(
  cfg: HostConfig = loadHostConfig(),
  opts: { quiet?: boolean } = {},
): Promise<HostApp> {
  const users = loadSeededUsers(path.resolve(cfg.CAMPUSPULSE_KEYS_FILE));
  const conns = new McpConnections(cfg, users);
  const llm = createProvider(cfg);
  type HostSession = Session & { userId: number };
  const sessions = new Map<string, HostSession>();
  const hostOrigin = `http://localhost:${cfg.HOST_PORT}`;
  const sandboxOrigin = `http://localhost:${cfg.SANDBOX_PORT}`;

  // ---------------- main app ----------------
  const app = express();
  app.disable('x-powered-by');
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          frameSrc: [sandboxOrigin, `http://127.0.0.1:${cfg.SANDBOX_PORT}`],
          frameAncestors: ["'none'"],
          // This is a plain-HTTP localhost dev app. helmet's default `upgrade-insecure-requests`
          // makes Safari/WebKit rewrite /styles.css, /app.js and /api/* to https://localhost
          // (nothing listens there), which left the page unstyled with an empty role list.
          upgradeInsecureRequests: null,
        },
      },
      strictTransportSecurity: false, // HSTS on http://localhost would also pin every local port to https
    }),
  );
  app.use(express.json({ limit: '64kb' }));
  // Same-origin only for the API (blocks cross-site POSTs to the local host app).
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && origin !== hostOrigin && origin !== `http://127.0.0.1:${cfg.HOST_PORT}`) {
      res.status(403).json({ error: 'forbidden origin' });
      return;
    }
    next();
  });
  app.use(express.static(PUBLIC, { index: 'index.html' }));

  const session = (req: Request, res: Response): HostSession | undefined => {
    const id = String((req.body as { sessionId?: unknown })?.sessionId ?? '');
    const s = sessions.get(id);
    if (!s) res.status(404).json({ error: 'unknown session; reload the page' });
    return s;
  };
  const fail = (res: Response, err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[host]', message);
    res.status(502).json({ error: message.slice(0, 300) });
  };

  app.get('/api/config', (_req, res) => {
    res.json({
      users: users.map((u) => ({ id: u.id, name: u.name, role: u.role })),
      llm: llm.name,
      transport: cfg.MCP_TRANSPORT,
      sandboxOrigin,
    });
  });

  // Starts a conversation as one seeded user. Accepts {userId}, or {role} (first user of that role).
  app.post('/api/session', (req, res) => {
    const body = z
      .union([z.object({ userId: z.int().positive() }), z.object({ role: z.enum(ROLES) })])
      .safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: 'invalid user or role' });
    const user =
      'userId' in body.data
        ? users.find((u) => u.id === (body.data as { userId: number }).userId)
        : users.find((u) => u.role === (body.data as { role: string }).role);
    if (!user) return void res.status(404).json({ error: 'unknown user' });
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
    const s: HostSession = { id: randomUUID(), role: user.role, userId: user.id, history: [] };
    sessions.set(s.id, s);
    // Connect (initialize + tools/list) as this user right away, with their own API key, so the
    // inspector shows the new connection immediately and the first chat turn is fast.
    void conns
      .get(user.id)
      .then((c) => c.tools())
      .catch((err: unknown) => console.error('[host] connect failed:', (err as Error).message));
    res.json({ sessionId: s.id, role: s.role, user: { name: user.name, id: user.id } });
  });

  app.post('/api/chat', async (req, res) => {
    const s = session(req, res);
    if (!s) return;
    const msg = z
      .string()
      .trim()
      .min(1)
      .max(2000)
      .safeParse((req.body as { message?: unknown }).message);
    if (!msg.success) return void res.status(400).json({ error: 'message must be 1-2000 characters' });
    try {
      const conn = await conns.get(s.userId);
      const out = await runTurn(s, msg.data, conn, llm, {
        today: today(cfg.CAMPUS_TIMEZONE),
        tz: cfg.CAMPUS_TIMEZONE,
      });
      res.json(out);
    } catch (err) {
      s.history.pop(); // drop the failed user turn so the conversation stays consistent
      fail(res, err);
    }
  });

  app.post('/api/ui', async (req, res) => {
    const s = session(req, res);
    if (!s) return;
    const uri = z
      .string()
      .regex(/^ui:\/\/campuspulse\/[a-z]+\.html$/)
      .safeParse((req.body as { uri?: unknown }).uri);
    if (!uri.success) return void res.status(400).json({ error: 'invalid ui uri' });
    try {
      res.json(await (await conns.get(s.userId)).readUi(uri.data));
    } catch (err) {
      fail(res, err);
    }
  });

  // Tool calls made from inside an iframe (App.callServerTool -> AppBridge -> here -> MCP server).
  // They use the same session role and API key, so server-side RBAC applies identically.
  app.post('/api/tool-call', async (req, res) => {
    const s = session(req, res);
    if (!s) return;
    const body = z
      .object({
        sessionId: z.string(),
        name: z.string().max(64),
        arguments: z.record(z.string(), z.unknown()).default({}),
      })
      .safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: 'invalid tool call' });
    try {
      res.json(await (await conns.get(s.userId)).callTool(body.data.name, body.data.arguments));
    } catch (err) {
      fail(res, err);
    }
  });

  // Protocol inspector: server-sent events with every JSON-RPC message.
  app.get('/api/inspector', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    inspector.recent.slice(-100).forEach(send);
    inspector.on('entry', send);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(ping);
      inspector.off('entry', send);
    });
  });

  // ---------------- sandbox proxy (different origin) ----------------
  const sandbox = express();
  sandbox.disable('x-powered-by');
  sandbox.get(['/', '/sandbox.html'], (_req, res) => {
    // Baseline CSP for the proxy and the inner srcdoc view (inline bundle needs 'unsafe-inline').
    // The proxy also injects the resource's own, stricter CSP as a <meta> tag into the view.
    res.set({
      'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-ancestors ${hostOrigin} http://127.0.0.1:${cfg.HOST_PORT}`,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    res.sendFile(path.join(PUBLIC, 'sandbox.html'));
  });

  const listen = (a: express.Express, port: number) =>
    new Promise<Server>((resolve, reject) => {
      const srv = a.listen(port, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
  const [s1, s2] = await Promise.all([listen(app, cfg.HOST_PORT), listen(sandbox, cfg.SANDBOX_PORT)]);
  if (!opts.quiet) {
    console.log(
      `[host] CampusPulse host on ${hostOrigin}  (LLM: ${llm.name}, MCP transport: ${cfg.MCP_TRANSPORT})`,
    );
    console.log(`[host] sandbox proxy on ${sandboxOrigin}`);
  }
  return {
    hostUrl: hostOrigin,
    sandboxUrl: sandboxOrigin,
    llm,
    async close() {
      await conns.closeAll();
      await Promise.all([s1, s2].map((s) => new Promise((r) => s.close(r))));
    },
  };
}

// Run directly: `npm run start:host`
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve('host/src/server.ts')) {
  const h = await startHost();
  const stop = () => void h.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
