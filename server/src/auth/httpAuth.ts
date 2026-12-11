import type { RequestHandler } from 'express';
import type { Repos } from '../db/repos.js';
import { logger } from '../lib/logger.js';
import { resolveApiKey, toAuthInfo } from './principal.js';

/**
 * API-key authentication for the Streamable HTTP endpoint.
 * Expects `Authorization: Bearer <api key>`. Missing, malformed or unknown keys get a bare
 * 401 (no detail about which part failed). On success the principal is attached as
 * `req.auth`, which `toNodeHandler` forwards to the MCP server factory as `authInfo`.
 */
export function apiKeyAuth(repos: Repos): RequestHandler {
  return (req, res, next) => {
    const header = req.headers.authorization;
    const m = typeof header === 'string' ? /^Bearer ([A-Za-z0-9_-]{1,256})$/.exec(header) : null;
    const principal = m ? resolveApiKey(repos, m[1]) : undefined;
    if (!m || !principal) {
      logger.info('http auth rejected', { reason: header ? 'invalid' : 'missing', ip: req.ip });
      res.status(401).set('WWW-Authenticate', 'Bearer realm="campuspulse"').json({ error: 'unauthorized' });
      return;
    }
    req.auth = toAuthInfo(m[1]!, principal);
    next();
  };
}
