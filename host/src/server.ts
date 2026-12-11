/**
 * CampusPulse host: chat UI + LLM loop + MCP client + protocol inspector.
 *   PUBLIC_URL   (default http://127.0.0.1:HOST_PORT)     the app (index.html, app.js, /api/*)
 *   SANDBOX_URL  (default http://127.0.0.1:SANDBOX_PORT)  sandbox proxy (separate origin) for ui:// views
 * All origins come from hostOrigins() in config.ts. API keys stay on this backend; the browser only
 * knows a session id and the user's name and role.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import helmet from 'helmet';
import * as z from 'zod/v4';
import { runTurn, type Session } from './agent.js';
import { acceptsGzip, gzipStatic } from './compress.js';
import { hostOrigins, loadHostConfig, type HostConfig } from './config.js';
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

const sha256 = (s: string) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;

/**
 * Reads index.html once: stamps asset URLs with a build id (so a cached page can never be paired
 * with new assets) and hashes the inline boot-check <script>/<style> for the CSP.
 */
function loadIndex(): { html: string; scriptHashes: string[]; styleHashes: string[]; build: string } {
  const raw = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const assets = ['styles.css', 'app.js'].map((f) =>
    fs.existsSync(path.join(PUBLIC, f)) ? fs.statSync(path.join(PUBLIC, f)).mtimeMs : 0,
  );
  const build = createHash('sha1')
    .update(raw + assets.join())
    .digest('hex')
    .slice(0, 10);
  const html = raw.replace(/(href|src)="\/(styles\.css|app\.js)"/g, `$1="/$2?v=${build}"`);
  const inline = (tag: 'script' | 'style') =>
    [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => sha256(m[1]!));
  return { html, scriptHashes: inline('script'), styleHashes: inline('style'), build };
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
  const o = hostOrigins(cfg);
  const index = loadIndex();
  const mcpTarget = cfg.MCP_TRANSPORT === 'http' ? cfg.MCP_URL : 'a local stdio server process';

  // ---------------- main app ----------------
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", ...index.scriptHashes],
          styleSrc: ["'self'", ...index.styleHashes],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          frameSrc: o.sandboxOrigins,
          frameAncestors: ["'none'"],
          formAction: ["'none'"],
          // Never ask the browser to upgrade: locally this is plain http, and helmet's default
          // `upgrade-insecure-requests` made Safari fetch assets from https://localhost (nothing there).
          upgradeInsecureRequests: null,
        },
      },
      // HSTS only makes sense on a real https origin; on http it can only cause harm.
      strictTransportSecurity: new URL(o.publicUrl).protocol === 'https:',
    }),
  );
  app.use(express.json({ limit: '64kb' }));
  // Same-origin only for the API (blocks cross-site POSTs to the local host app).
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !o.hostOrigins.includes(origin)) {
      res.status(403).json({ error: `forbidden origin ${origin}` });
      return;
    }
    res.set('Cache-Control', 'no-store');
    next();
  });
  let indexGz: Buffer | undefined;
  // The page is never cached; versioned assets can be.
  app.get(['/', '/index.html'], (_req, res) => {
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Vary: 'Accept-Encoding',
    });
    if (acceptsGzip(_req)) res.set('Content-Encoding', 'gzip').end((indexGz ??= gzipSync(index.html)));
    else res.send(index.html);
  });
  app.use(gzipStatic(PUBLIC));
  app.use(
    express.static(PUBLIC, {
      index: false,
      maxAge: 0,
      setHeaders: (res, file) => {
        if (file.endsWith('.woff2')) res.set('Cache-Control', 'public, max-age=604800');
      },
    }),
  );

  const session = (req: Request, res: Response): HostSession | undefined => {
    const id = String((req.body as { sessionId?: unknown })?.sessionId ?? '');
    const s = sessions.get(id);
    if (!s) res.status(404).json({ error: 'Your session expired. Reload the page.' });
    return s;
  };
  const fail = (res: Response, err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[host]', message);
    res.status(502).json({ error: message.slice(0, 300) });
  };
  const withTimeout = <T>(p: Promise<T>, ms: number, what: string) =>
    Promise.race([
      p,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000}s`)), ms),
      ),
    ]);

  app.get('/api/config', (_req, res) => {
    res.json({
      users: users.map((u) => ({ id: u.id, name: u.name, role: u.role })),
      llm: llm.name,
      transport: cfg.MCP_TRANSPORT,
      mcpTarget,
      sandboxOrigin: o.sandboxOrigin,
      build: index.build,
    });
  });

  // Starts a conversation as one seeded user ({userId}, or {role} = first user of that role) and
  // connects to the MCP server with THAT user's API key before answering, so connection problems
  // are reported to the UI instead of leaving it on "Connecting…".
  app.post('/api/session', async (req, res) => {
    const body = z
      .union([z.object({ userId: z.int().positive() }), z.object({ role: z.enum(ROLES) })])
      .safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: 'invalid user or role' });
    const user =
      'userId' in body.data
        ? users.find((u) => u.id === (body.data as { userId: number }).userId)
        : users.find((u) => u.role === (body.data as { role: string }).role);
    if (!user) return void res.status(404).json({ error: 'unknown user' });
    try {
      const conn = await withTimeout(
        conns.get(user.id),
        cfg.MCP_CONNECT_TIMEOUT_MS,
        'Connecting to the MCP server',
      );
      const tools = await withTimeout(conn.tools(), cfg.MCP_CONNECT_TIMEOUT_MS, 'Listing tools');
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
      const s: HostSession = { id: randomUUID(), role: user.role, userId: user.id, history: [] };
      sessions.set(s.id, s);
      res.json({
        sessionId: s.id,
        role: s.role,
        user: { name: user.name, id: user.id },
        tools: tools.length,
        toolList: tools.map((t) => ({ name: t.name, title: t.title, description: t.description })),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[host] MCP connection for user #${user.id} failed:`, message);
      res
        .status(502)
        .json({ error: `Could not connect to the MCP server (${mcpTarget}): ${message}`.slice(0, 400) });
    }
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
  // They use the same session user and API key, so server-side RBAC applies identically.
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
    // No replay of older traffic: a page shows what happens after it opened (its own session).
    inspector.on('entry', send);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(ping);
      inspector.off('entry', send);
    });
  });

  // ---------------- sandbox proxy (different origin) ----------------
  // The proxy's host allow-list is injected from config (no hardcoded origins in the HTML).
  const sandboxSrc = fs.readFileSync(path.join(PUBLIC, 'sandbox.html'), 'utf8');
  const PLACEHOLDER = /(["'])__ALLOWED_HOST_ORIGINS__\1/; // quote style may change (formatter)
  if (!PLACEHOLDER.test(sandboxSrc))
    throw new Error('sandbox.html is missing the __ALLOWED_HOST_ORIGINS__ placeholder');
  const sandboxHtml = sandboxSrc.replace(PLACEHOLDER, () => JSON.stringify(JSON.stringify(o.hostOrigins)));
  const sandbox = express();
  sandbox.disable('x-powered-by');
  sandbox.get(['/', '/sandbox.html'], (_req, res) => {
    // Baseline CSP for the proxy and the inner srcdoc view (inline bundle needs 'unsafe-inline').
    // The proxy also injects the resource's own, stricter CSP as a <meta> tag into the view.
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-ancestors ${o.hostOrigins.join(' ')}`,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      // Embedding is controlled by frame-ancestors above, so never send X-Frame-Options
      // (it would override nothing useful and older engines treat it as "deny").
      // CORP cross-origin: the host page on another origin must be allowed to load this document.
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    res.send(sandboxHtml);
  });

  const listen = (a: express.Express, port: number, what: string) =>
    new Promise<Server>((resolve, reject) => {
      const srv = a.listen(port, cfg.HOST_BIND, () => resolve(srv));
      srv.on('error', (e: NodeJS.ErrnoException) =>
        reject(
          e.code === 'EADDRINUSE'
            ? new Error(
                `Port ${port} (${what}) is already in use, probably by an older host still running. Stop it, or set ${what === 'host' ? 'HOST_PORT' : 'SANDBOX_PORT'}.`,
              )
            : e,
        ),
      );
    });
  const [s1, s2] = await Promise.all([
    listen(app, cfg.HOST_PORT, 'host'),
    listen(sandbox, cfg.SANDBOX_PORT, 'sandbox'),
  ]);
  if (!opts.quiet) {
    console.log(`[host] CampusPulse host:  ${o.publicUrl}   ← open this`);
    console.log(`[host] sandbox proxy:     ${o.sandboxOrigin}`);
    console.log(`[host] LLM: ${llm.name} · MCP: ${cfg.MCP_TRANSPORT} (${mcpTarget}) · build ${index.build}`);
  }
  return {
    hostUrl: o.publicUrl,
    sandboxUrl: o.sandboxOrigin,
    llm,
    async close() {
      await conns.closeAll();
      await Promise.all([s1, s2].map((s) => new Promise((r) => s.close(r))));
    },
  };
}

// Run directly: `npm run start:host`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const h = await startHost();
    const stop = () => void h.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } catch (err) {
    console.error(`[host] failed to start: ${(err as Error).message}`);
    process.exit(1);
  }
}
