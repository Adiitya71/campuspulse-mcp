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
import { authOrigin, demoModeOn, hostOrigins, loadHostConfig, type HostConfig } from './config.js';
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
 * Reads an HTML page once: stamps asset URLs with a build id (so a cached page can never be paired
 * with new assets) and hashes the inline boot-check <script>/<style> for the CSP.
 */
function loadPage(
  file: string,
  assetNames: string[],
): { html: string; scriptHashes: string[]; styleHashes: string[]; build: string } {
  const raw = fs.readFileSync(path.join(PUBLIC, file), 'utf8');
  const stamps = assetNames.map((f) =>
    fs.existsSync(path.join(PUBLIC, f)) ? fs.statSync(path.join(PUBLIC, f)).mtimeMs : 0,
  );
  const build = createHash('sha1')
    .update(raw + stamps.join())
    .digest('hex')
    .slice(0, 10);
  const names = assetNames.map((n) => n.replace('.', '\\.')).join('|');
  const html = raw.replace(new RegExp(`(href|src)="/(${names})"`, 'g'), `$1="/$2?v=${build}"`);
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
  const demo = demoModeOn(cfg);
  // On loopback the page may be opened as localhost or 127.0.0.1; the account API must be reachable by the same name.
  const authConnect = (() => {
    const b = authOrigin(cfg);
    if (!b) return [];
    const u = new URL(b);
    if (!['127.0.0.1', 'localhost'].includes(u.hostname)) return [b];
    return ['127.0.0.1', 'localhost'].map((h) => `${u.protocol}//${h}:${u.port}`);
  })();
  const authBase = authOrigin(cfg);
  // Seeded demo users (and their API keys) are only loaded in demo mode: a production host has none.
  const users = demo ? loadSeededUsers(path.resolve(cfg.CAMPUSPULSE_KEYS_FILE)) : [];
  const conns = new McpConnections(cfg, users);
  const llm = createProvider(cfg);
  type HostSession = Session & { userId: number; authed?: { name: string; role: Session['role'] } };
  const sessions = new Map<string, HostSession>();
  const o = hostOrigins(cfg);
  const index = loadPage('index.html', ['styles.css', 'app.js']);
  const authPage = loadPage('auth.html', ['styles.css', 'auth.js']);
  const landing = loadPage('landing.html', ['styles.css', 'landing.js']);
  const portal = loadPage('portal.html', ['styles.css', 'portal.js']);
  const adminPage = loadPage('admin.html', ['styles.css', 'admin.js']);
  const styleguide = loadPage('styleguide.html', ['styles.css', 'styleguide.js']);
  const pages = [index, authPage, landing, portal, adminPage, styleguide];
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
          scriptSrc: ["'self'", ...pages.flatMap((p) => p.scriptHashes)],
          styleSrc: ["'self'", ...pages.flatMap((p) => p.styleHashes)],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", ...authConnect],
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
  const send = (page: { html: string }) => (_req: Request, res: Response) => {
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).send(page.html);
  };
  // Route map. "/" is the public landing page; the original chat UI now lives at /app/chat; the portal
  // (/app/*) and the admin console (/admin/*) are single-page apps that check the session in the browser
  // and again on the server for every API call (an admin page for a non-admin ends in a 403 screen).
  app.get('/', send(landing));
  app.get(['/app/chat', '/index.html'], (_req, res) => {
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Vary: 'Accept-Encoding',
    });
    if (acceptsGzip(_req)) res.set('Content-Encoding', 'gzip').end((indexGz ??= gzipSync(index.html)));
    else res.send(index.html);
  });
  let indexGz: Buffer | undefined;
  app.get(['/app', '/app/*splat'], send(portal));
  app.get(['/admin', '/admin/*splat'], send(adminPage));
  // Development aid: every design-system component in both themes (static, no data).
  app.get('/dev/styleguide', send(styleguide));
  // Account pages: one small page, routed in the browser (sign up, log in, verify, reset, profile).
  app.get(
    ['/login', '/signup', '/verify-email', '/verify-phone', '/forgot', '/reset', '/profile'],
    (_req, res) => {
      res
        .set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .send(authPage.html);
    },
  );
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
      demoMode: demo,
      demoDefault: demo && cfg.DEMO_DEFAULT === '1',
      authUrl: authBase,
      users: users.map((u) => ({ id: u.id, name: u.name, role: u.role })),
      llm: llm.name,
      transport: cfg.MCP_TRANSPORT,
      mcpTarget,
      sandboxOrigin: o.sandboxOrigin,
      build: index.build,
    });
  });

  // The MCP connection for a session: a logged-in account uses its current bearer token (sent by the
  // browser with every call, silently refreshed every ~12 minutes); a demo session uses its seeded API key.
  const connFor = (s: HostSession, req: Request) => {
    if (!s.authed) return conns.get(s.userId);
    const token = /^Bearer ([A-Za-z0-9._-]{20,2048})$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw new Error('Your login expired. Reload the page.');
    return conns.getAuthed({ id: s.userId, name: s.authed.name, role: s.authed.role }, token);
  };

  /** Asks the account API who a bearer token belongs to (the host never verifies tokens itself). */
  async function whoAmI(
    token: string,
  ): Promise<{ id: number; name: string; role: Session['role'] } | undefined> {
    if (!authBase) return undefined;
    try {
      const r = await fetch(`${authBase}/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
      if (!r.ok) return undefined;
      const { user } = (await r.json()) as { user: { id: number; name: string; role: Session['role'] } };
      return { id: user.id, name: user.name, role: user.role };
    } catch {
      return undefined;
    }
  }

  // Starts a conversation. With `Authorization: Bearer <access token>` it is the logged-in account;
  // otherwise it is a seeded demo user ({userId} or {role}), which only works while demo mode is on.
  // The MCP connection is made before answering, so problems are reported instead of "Connecting…".
  app.post('/api/session', async (req, res) => {
    const bearer = /^Bearer ([A-Za-z0-9._-]{20,2048})$/.exec(req.headers.authorization ?? '')?.[1];
    let user: { id: number; name: string; role: Session['role'] } | undefined;
    if (bearer) {
      user = await whoAmI(bearer);
      if (!user) return void res.status(401).json({ error: 'Your login expired. Please log in again.' });
    } else {
      if (!demo) return void res.status(401).json({ error: 'Please log in.' });
      const body = z
        .union([z.object({ userId: z.int().positive() }), z.object({ role: z.enum(ROLES) })])
        .safeParse(req.body);
      if (!body.success) return void res.status(400).json({ error: 'invalid user or role' });
      user =
        'userId' in body.data
          ? users.find((u) => u.id === (body.data as { userId: number }).userId)
          : users.find((u) => u.role === (body.data as { role: string }).role);
      if (!user) return void res.status(404).json({ error: 'unknown user' });
    }
    try {
      const timeout = cfg.MCP_CONNECT_TIMEOUT_MS;
      const conn = await withTimeout(
        bearer ? conns.getAuthed(user, bearer) : conns.get(user.id),
        timeout,
        'Connecting to the MCP server',
      );
      const tools = await withTimeout(conn.tools(), timeout, 'Listing tools');
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
      const s: HostSession = {
        id: randomUUID(),
        role: user.role,
        userId: user.id,
        history: [],
        ...(bearer ? { authed: { name: user.name, role: user.role } } : {}),
      };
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
      const conn = await connFor(s, req);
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
      res.json(await (await connFor(s, req)).readUi(uri.data));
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
      res.json(await (await connFor(s, req)).callTool(body.data.name, body.data.arguments));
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
