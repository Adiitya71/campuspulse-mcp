import { Router } from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import type { AppDeps } from '../context.js';
import { adminRoutes } from './adminRoutes.js';
import { bearer } from './guards.js';
import { sendError } from './http.js';
import { liveRoutes } from './liveRoutes.js';
import { organizerRoutes } from './organizerRoutes.js';
import { portalRoutes } from './portalRoutes.js';

/**
 * The /api router (portal + admin). Order matters: no-store caching, a rate limit per signed-in token
 * (or per IP), bearer authentication for everything, then the admin routes (own guard), the routes any
 * user may call, and last the organizer routes (their guard sits on the whole sub-router).
 */
export function createApiRouter(deps: AppDeps): Router {
  const r = Router();
  r.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  r.use(
    rateLimit({
      windowMs: 60_000,
      limit: Math.max(60, deps.config.auth.rateLimitPerMinute * 4),
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (req) => ipKeyGenerator(req.ip ?? '0.0.0.0'),
      handler: (_req, res) => sendError(res, 429, 'rate_limited', 'Too many requests. Slow down.'),
    }),
  );
  r.use(bearer(deps));
  r.use('/admin', adminRoutes(deps));
  r.use(portalRoutes(deps));
  r.use(liveRoutes(deps));
  r.use(organizerRoutes(deps));
  r.use((_req, res) => sendError(res, 404, 'not_found', 'No such API route.'));
  return r;
}
