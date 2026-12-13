import type { RequestHandler } from 'express';
import type { Caller } from '../accounts/service.js';
import type { AppDeps } from '../context.js';
import type { Role } from '../db/types.js';
import { audit, rid, sendError } from './http.js';

/**
 * Route guards for /api. `bearer` verifies the access token (signature, expiry, live session, account
 * active) and loads the caller; the role always comes from the database. `requireRole` protects organizer
 * features. `requireAdmin` needs role admin AND a session that completed two-factor; any other caller gets
 * 403 and the attempt is written to the audit log as "admin_access_denied". The host also redirects, but
 * these checks run on every call, so a hand-made request gets nowhere.
 */
export function bearer(deps: AppDeps): RequestHandler {
  return (req, res, next) => {
    const m = /^Bearer ([A-Za-z0-9._-]{20,2048})$/.exec(req.headers.authorization ?? '');
    const caller = m ? deps.accounts.authenticate(m[1]!, ['access']) : undefined;
    if (!caller) {
      res.set('WWW-Authenticate', 'Bearer realm="campuspulse", error="invalid_token"');
      return sendError(res, 401, 'unauthorized', 'Please log in again.');
    }
    res.locals.caller = caller;
    next();
  };
}

export function requireRole(deps: AppDeps, ...roles: Role[]): RequestHandler {
  return (_req, res, next) => {
    const c = res.locals.caller as Caller;
    if (!roles.includes(c.role)) {
      audit(deps, res, 'api.forbidden', { need: roles, role: c.role }, 'denied');
      return sendError(res, 403, 'forbidden', `This needs the ${roles.join(' or ')} role.`);
    }
    next();
  };
}

export function requireAdmin(deps: AppDeps): RequestHandler {
  return (req, res, next) => {
    const c = res.locals.caller as Caller;
    if (c.role !== 'admin' || !c.mfa) {
      audit(
        deps,
        res,
        'admin_access_denied',
        { path: req.originalUrl.split('?')[0], role: c.role, two_factor: c.mfa },
        'denied',
      );
      return sendError(
        res,
        403,
        'forbidden',
        c.role === 'admin'
          ? 'Sign in with two-factor to use the admin console.'
          : 'The admin console is for administrators.',
        { request_id: rid(res) },
      );
    }
    next();
  };
}
