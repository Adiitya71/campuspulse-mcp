import { createHash, randomUUID } from 'node:crypto';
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
  app.get('/healthz', (_req, res) => {
    try {
      deps.repos.db.prepare('SELECT 1').get();
      res.json({ status: 'ok', server: SERVER_INFO });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.use(requestId);
  app.use(hostHeaderValidation(http.allowedHosts)); // DNS-rebinding protection (SDK helper)
  const originHosts = http.corsOrigins.map((o) => new URL(o).hostname);
  app.use(originValidation(originHosts)); // SDK helper; requests without Origin (non-browser) pass
  app.use(
    cors({
      origin: http.corsOrigins,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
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
