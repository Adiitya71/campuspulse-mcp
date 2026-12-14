import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import cors from 'cors';
import express, { type ErrorRequestHandler, type Express } from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import helmet from 'helmet';
import { hostHeaderValidation, originValidation } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createAuthRouter } from '../accounts/routes.js';
import { createApiRouter } from '../portal/router.js';
import { requestId } from '../portal/http.js';
import { apiKeyAuth } from '../auth/httpAuth.js';
import { principalFromAuthInfo } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { createServer, SERVER_INFO } from '../createServer.js';
import { AuthError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { metrics } from '../lib/metrics.js';
import { buildIcs, myCalendarEvents, userForFeedToken } from '../services/calendar.js';

export const BODY_LIMIT = '64kb';

/**
 * Builds the Express app for the Streamable HTTP transport. Middleware order:
 *   helmet → /healthz (public, any Host) → Host header check → Origin check → CORS → JSON body (64 KB)
 *   → rate limit (per API key, else per IP) → API-key auth → /mcp
 * The MCP endpoint is stateless: createMcpHandler builds a fresh server per request
 * from the factory, using the authenticated principal (so tools/list is role-specific).
 */
export function createHttpApp(deps: AppDeps): Express {
  const { http } = deps.config;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: null },
      },
      // HSTS only when served over TLS behind a proxy (TRUST_PROXY=1, as in DEPLOY.md). On plain-http
      // local development it is meaningless and must not encourage browsers to pin localhost to https.
      strictTransportSecurity: process.env.TRUST_PROXY === '1',
    }),
  );
  // Liveness probe for Docker/Render/Fly. Placed before the Host check on purpose: platform probes and the
  // image HEALTHCHECK call it via 127.0.0.1 or an internal hostname, and it returns no data worth rebinding for.
  app.get(['/healthz', '/health'], (_req, res) => {
    try {
      deps.repos.db.prepare('SELECT 1').get();
      res.json({ status: 'ok', server: SERVER_INFO });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.use(requestId);
  metrics.gauge(
    'campuspulse_outbox_pending',
    'Email/SMS waiting in the outbox',
    () => deps.notifier.outbox.stats().pending,
  );
  metrics.gauge(
    'campuspulse_outbox_dead',
    'Email/SMS the outbox gave up on',
    () => deps.notifier.outbox.stats().dead,
  );
  metrics.gauge('campuspulse_live_connections', 'Open live-update (SSE) connections', () => deps.bus.size);
  metrics.gauge('campuspulse_process_uptime_seconds', 'Process uptime', () => Math.round(process.uptime()));
  // Request log + metrics for every request: route PATTERN (never the raw path, which can hold a secret
  // calendar token), status, duration and the request id. No bodies, no headers, no personal data.
  app.use((req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => {
      const secs = Number(process.hrtime.bigint() - t0) / 1e9;
      const route = req.route?.path ? `${req.baseUrl}${String(req.route.path)}` : 'unmatched';
      metrics.inc('http_requests_total', 'HTTP requests', {
        method: req.method,
        route,
        status: String(res.statusCode),
      });
      metrics.observe('http_request_duration_seconds', 'HTTP request latency', secs, { route });
      if (!/^\/(healthz|health|readyz|metrics)/.test(req.path))
        logger.info('http', {
          requestId: res.locals.requestId,
          method: req.method,
          route,
          status: res.statusCode,
          ms: Math.round(secs * 1000),
        });
    });
    next();
  });
  // Readiness: the database answers AND the outbox is not dead-ended. (Liveness is /healthz.)
  app.get('/readyz', (_req, res) => {
    try {
      deps.repos.db.prepare('SELECT 1').get();
      const o = deps.notifier.outbox.stats();
      res.status(o.dead > 100 ? 503 : 200).json({ status: o.dead > 100 ? 'degraded' : 'ready', outbox: o });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  // Prometheus scrape endpoint. With METRICS_TOKEN set it needs `Authorization: Bearer <token>`; without it,
  // only the machine itself (loopback) may read it. Metrics hold counts and route names, nothing personal.
  app.get('/metrics', (req, res) => {
    const want = http.metricsToken;
    const got = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');
    const ok = want
      ? got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want))
      : loopback;
    if (!ok) return void res.status(401).type('text/plain').send('unauthorized\n');
    res.type('text/plain; version=0.0.4').send(metrics.render());
  });
  app.use(hostHeaderValidation(http.allowedHosts)); // DNS-rebinding protection (SDK helper)
  const originHosts = http.corsOrigins.map((o) => new URL(o).hostname);
  app.use(originValidation(originHosts)); // SDK helper; requests without Origin (non-browser) pass
  app.use(
    cors({
      origin: http.corsOrigins,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      credentials: true, // the refresh cookie travels on /auth/refresh (same site, different port)
      allowedHeaders: [
        'X-CSRF-Token',
        'Authorization',
        'Content-Type',
        'Accept',
        'Mcp-Session-Id',
        'Mcp-Protocol-Version',
        'Last-Event-ID',
      ],
      exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate', 'X-Request-Id', 'Content-Disposition'],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: BODY_LIMIT }));
  // Calendar feed: no login (calendar apps cannot sign in); the secret token in the URL is the credential.
  app.get(
    '/calendar/:token.ics',
    rateLimit({
      windowMs: 60_000,
      limit: 30,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? '0.0.0.0'),
    }),
    (req, res) => {
      const userId = userForFeedToken(deps, String(req.params.token));
      if (!userId) return void res.status(404).type('text/plain').send('not found\n');
      res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'private, max-age=300' });
      res.send(buildIcs(deps, myCalendarEvents(deps, userId), 'My CampusPulse events'));
    },
  );
  app.use('/auth', createAuthRouter(deps));
  app.use('/api', createApiRouter(deps));

  app.use(
    '/mcp',
    rateLimit({
      windowMs: 60_000,
      limit: http.rateLimitPerMinute,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      // Per API key (hashed, never stored in clear); unauthenticated callers are limited per IP.
      keyGenerator: (req) => {
        const auth = req.headers.authorization;
        return auth
          ? 'k:' + createHash('sha256').update(auth).digest('hex').slice(0, 32)
          : 'ip:' + ipKeyGenerator(req.ip ?? '0.0.0.0');
      },
      handler: (_req, res) => {
        res.status(429).json({
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Too many requests. Slow down.' },
          id: null,
        });
      },
    }),
  );

  const handler = createMcpHandler((ctx) => {
    const principal = principalFromAuthInfo(ctx.authInfo);
    if (!principal) throw new AuthError(); // unreachable: auth middleware runs first
    return createServer(deps, principal);
  });
  const node = toNodeHandler(handler);
  app.all('/mcp', apiKeyAuth(deps.repos, deps.accounts), (req, res) => {
    void node(req, res, req.body);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  const onError: ErrorRequestHandler = (err: { type?: string; status?: number }, _req, res, _next) => {
    const requestId = (res.locals.requestId as string | undefined) ?? randomUUID();
    if (err.type === 'entity.too.large') {
      res.status(413).json({
        jsonrpc: '2.0',
        error: { code: -32600, message: `Request body exceeds ${BODY_LIMIT}.` },
        id: null,
      });
      return;
    }
    if (err.type === 'entity.parse.failed') {
      res
        .status(400)
        .json({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error: invalid JSON.' }, id: null });
      return;
    }
    logger.error('http error', { requestId, error: String(err) });
    res.status(500).json({
      jsonrpc: '2.0',
      error: { code: -32603, message: `Internal error (request id ${requestId}).` },
      id: null,
    });
  };
  app.use(onError);
  return app;
}
