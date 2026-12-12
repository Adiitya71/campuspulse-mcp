import type { RequestHandler } from 'express';
import type { AccountService } from '../accounts/service.js';
import type { Repos } from '../db/repos.js';
import { logger } from '../lib/logger.js';
import { resolveApiKey, toAuthInfo } from './principal.js';

/**
 * Bearer authentication for /mcp. Two kinds of credential are accepted: a long-lived API key
 * (`cp_live_...`, for scripts and the stdio demo personas) or a short-lived signed access token issued by
 * the account system at login (M1; M2 replaces this with full OAuth 2.1). In both cases the role comes
 * from the database, never from the token body.
 *
 * Original description: API-key authentication for the Streamable HTTP endpoint.
 * Expects `Authorization: Bearer <api key>`. Missing, malformed or unknown keys get a bare
 * 401 (no detail about which part failed). On success the principal is attached as
 * `req.auth`, which `toNodeHandler` forwards to the MCP server factory as `authInfo`.
 */
export function apiKeyAuth(repos: Repos, accounts?: AccountService): RequestHandler {
  return (req, res, next) => {
    const header = req.headers.authorization;
    const m = typeof header === 'string' ? /^Bearer ([A-Za-z0-9._-]{1,2048})$/.exec(header) : null;
    let principal = m && m[1]!.length <= 256 ? resolveApiKey(repos, m[1]) : undefined;
    if (!principal && m && accounts) {
      const c = accounts.authenticate(m[1]!, ['access']);
      if (c) principal = { userId: c.userId, name: c.name, role: c.role };
    }
    if (!m || !principal) {
      logger.info('http auth rejected', { reason: header ? 'invalid' : 'missing', ip: req.ip });
      res.status(401).set('WWW-Authenticate', 'Bearer realm="campuspulse"').json({ error: 'unauthorized' });
      return;
    }
    req.auth = toAuthInfo(m[1]!, principal);
    next();
  };
}
