import QRCode from 'qrcode';
import { type NextFunction, type Request, type RequestHandler, type Response, Router } from 'express';
import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import * as z from 'zod/v4';
import type { AppDeps } from '../context.js';
import { logger } from '../lib/logger.js';
import { MAX_PASSWORD_LENGTH } from './passwords.js';
import {
  AuthFailure,
  type AccountService,
  type Caller,
  type ClientCtx,
  type SessionResult,
} from './service.js';
import type { JwtClaims } from './jwt.js';

/**
 * HTTP API for accounts, mounted at /auth. Rules for every route: the body is parsed with zod (unknown
 * fields rejected), errors are small JSON objects with a machine code, nothing is cached, and public
 * endpoints answer the same way for known and unknown emails. Two kinds of authentication:
 *   - bearer access token (15 min) for everything that changes data: immune to CSRF by construction;
 *   - the httpOnly refresh cookie, used ONLY by /refresh and /logout, which additionally require the
 *     X-CSRF-Token header and an Origin from the allow-list (see cookieGuard).
 */
const COOKIE = 'cp_refresh';
const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(1).max(MAX_PASSWORD_LENGTH);
const code6 = z.string().trim().min(6).max(12);
const strict = <T extends z.core.$ZodShape>(shape: T) => z.object(shape).strict();

const Schemas = {
  signup: strict({
    name: z.string().trim().min(2).max(80),
    email,
    phone: z.string().trim().min(10).max(20),
    password,
    role_request: z.enum(['student', 'organizer']).default('student'),
  }),
  emailOnly: strict({ email }),
  verifyEmail: strict({ email, code: code6 }),
  login: strict({ email, password }),
  mfa: strict({ mfa_token: z.string().max(2048), code: code6 }),
  reset: strict({ email, code: code6, new_password: password }),
  profile: strict({
    name: z.string().trim().min(2).max(80).optional(),
    phone: z.string().trim().min(10).max(20).optional(),
  }),
  changePassword: strict({ current_password: password, new_password: password }),
  code: strict({ code: code6 }),
  disable2fa: strict({ password, code: code6 }),
};

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function createAuthRouter(deps: AppDeps): Router {
  const svc: AccountService = deps.accounts;
  const cfg = deps.config.auth;
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const byIp = (req: Request) => ipKeyGenerator(req.ip ?? '0.0.0.0');
  const limited = (limit: number, message: string) =>
    rateLimit({
      windowMs: 60_000,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: byIp,
      handler: (_req, res) => void res.status(429).json({ error: 'rate_limited', message }),
    });
  router.use(limited(cfg.rateLimitPerMinute, 'Too many requests. Slow down.'));
  const otpLimit = limited(Math.ceil(cfg.rateLimitPerMinute / 3), 'Too many code requests. Wait a minute.');
  const loginLimit = limited(
    Math.ceil(cfg.rateLimitPerMinute / 3),
    'Too many login attempts. Wait a minute.',
  );

  const ctxOf = (req: Request): ClientCtx => ({
    ip: req.ip ?? '0.0.0.0',
    userAgent: String(req.headers['user-agent'] ?? ''),
  });
  const secureFlag = cfg.cookieSecure ? '; Secure' : '';
  const setRefresh = (res: Response, token: string) =>
    res.append(
      'Set-Cookie',
      `${COOKIE}=${encodeURIComponent(token)}; Path=/auth; HttpOnly; SameSite=Strict; Max-Age=${cfg.refreshTtlDays * 86400}${secureFlag}`,
    );
  const clearRefresh = (res: Response) =>
    res.append('Set-Cookie', `${COOKIE}=; Path=/auth; HttpOnly; SameSite=Strict; Max-Age=0${secureFlag}`);
  const sessionBody = (res: Response, s: SessionResult) => {
    setRefresh(res, s.refreshToken);
    return {
      access_token: s.accessToken,
      token_type: 'Bearer',
      expires_in: s.expiresIn,
      csrf: s.csrf,
      user: s.user,
    };
  };

  /** Wraps a handler: parses nothing itself, maps AuthFailure/zod errors to JSON, hides everything else. */
  const h =
    (fn: (req: Request, res: Response) => Promise<void> | void): RequestHandler =>
    (req, res, next: NextFunction) => {
      Promise.resolve()
        .then(() => fn(req, res))
        .catch((err: unknown) => {
          if (err instanceof AuthFailure) {
            if (err.retryAfterSeconds) res.set('Retry-After', String(err.retryAfterSeconds));
            return void res.status(err.status).json({
              error: err.code,
              message: err.message,
              ...(err.retryAfterSeconds ? { retry_after: err.retryAfterSeconds } : {}),
            });
          }
          if (err instanceof z.ZodError)
            return void res.status(400).json({
              error: 'invalid_input',
              message: err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
            });
          logger.error('auth route error', { path: req.path, error: String(err) });
          next(err);
        });
    };
  const body = <T extends z.ZodType>(schema: T, req: Request): z.infer<T> => schema.parse(req.body ?? {});

  /** Requires `Authorization: Bearer <jwt>` of one of the given kinds. */
  const bearer =
    (types: Array<JwtClaims['typ']> = ['access']): RequestHandler =>
    (req, res, next) => {
      const m = /^Bearer ([A-Za-z0-9._-]{20,2048})$/.exec(req.headers.authorization ?? '');
      const caller = m ? svc.authenticate(m[1]!, types) : undefined;
      if (!caller) {
        res
          .status(401)
          .set('WWW-Authenticate', 'Bearer realm="campuspulse", error="invalid_token"')
          .json({ error: 'unauthorized', message: 'Please log in again.' });
        return;
      }
      res.locals.caller = caller;
      next();
    };
  const callerOf = (res: Response) => res.locals.caller as Caller;

  /** Cookie flows (/refresh, /logout): allowed Origin + CSRF token bound to the session. */
  const cookieGuard: RequestHandler = (req, res, next) => {
    const origin = req.headers.origin;
    const token = parseCookies(req.headers.cookie)[COOKIE];
    const family = token ? svc.familyOf(token) : undefined;
    const csrf = String(req.headers['x-csrf-token'] ?? '');
    if (
      !origin ||
      !deps.config.http.corsOrigins.includes(origin) ||
      !token ||
      !family ||
      csrf !== svc.csrfFor(family)
    ) {
      if (token) clearRefresh(res);
      res.status(403).json({ error: 'csrf', message: 'Request blocked. Reload the page and log in again.' });
      return;
    }
    res.locals.refreshToken = token;
    next();
  };

  // ---- public ----
  router.get('/config', (_req, res) => {
    const st = deps.settings.get();
    res.json({
      demo_mode: cfg.demoMode,
      password_min_length: 10,
      email_domains: cfg.emailDomains,
      registration_open: st.registration_open,
      maintenance_banner: st.maintenance_banner,
    });
  });

  router.post(
    '/signup',
    otpLimit,
    h(async (req, res) => {
      const b = body(Schemas.signup, req);
      if (!deps.settings.get().registration_open)
        throw new AuthFailure(403, 'signups_closed', 'New sign-ups are closed right now.');
      await svc.signup({
        name: b.name,
        email: b.email,
        phone: b.phone,
        password: b.password,
        requestedRole: b.role_request,
      });
      res
        .status(202)
        .json({ ok: true, message: 'If the details are valid, a 6-digit code was sent to your email.' });
    }),
  );
  router.post(
    '/verify-email',
    otpLimit,
    h((req, res) => {
      const b = body(Schemas.verifyEmail, req);
      svc.verifyEmail(b.email, b.code);
      res.json({ ok: true });
    }),
  );
  router.post(
    '/verify-email/resend',
    otpLimit,
    h(async (req, res) => {
      await svc.resendEmailCode(body(Schemas.emailOnly, req).email);
      res.status(202).json({ ok: true, message: 'If the account needs verification, a new code was sent.' });
    }),
  );

  router.post(
    '/login',
    loginLimit,
    h(async (req, res) => {
      const b = body(Schemas.login, req);
      const r = await svc.login(b.email, b.password, ctxOf(req));
      if (r.kind === 'session') return void res.json(sessionBody(res, r.session));
      if (r.kind === 'mfa_required') return void res.json({ mfa_required: true, mfa_token: r.mfaToken });
      res.json({ mfa_setup_required: true, setup_token: r.setupToken });
    }),
  );
  router.post(
    '/login/2fa',
    loginLimit,
    h(async (req, res) => {
      const b = body(Schemas.mfa, req);
      res.json(sessionBody(res, await svc.completeMfa(b.mfa_token, b.code, ctxOf(req))));
    }),
  );

  router.get(
    '/csrf',
    h((req, res) => {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      const family = token ? svc.familyOf(token) : undefined;
      if (!family) return void res.json({ csrf: null }); // 200, not 401: "not logged in" is a normal answer, keep consoles quiet
      res.json({ csrf: svc.csrfFor(family) });
    }),
  );
  router.post(
    '/refresh',
    cookieGuard,
    h((_req, res) => {
      try {
        res.json(sessionBody(res, svc.refresh(res.locals.refreshToken as string)));
      } catch (e) {
        clearRefresh(res);
        throw e;
      }
    }),
  );
  router.post(
    '/logout',
    cookieGuard,
    h((_req, res) => {
      svc.logout(res.locals.refreshToken as string);
      clearRefresh(res);
      res.json({ ok: true });
    }),
  );

  router.post(
    '/forgot',
    otpLimit,
    h(async (req, res) => {
      await svc.forgotPassword(body(Schemas.emailOnly, req).email);
      res.status(202).json({ ok: true, message: 'If that email has an account, a reset code was sent.' });
    }),
  );
  router.post(
    '/reset',
    otpLimit,
    h(async (req, res) => {
      const b = body(Schemas.reset, req);
      await svc.resetPassword(b.email, b.code, b.new_password);
      res.json({ ok: true });
    }),
  );

  // ---- logged in ----
  router.get(
    '/me',
    bearer(),
    h((_req, res) => void res.json({ user: svc.me(callerOf(res)) })),
  );
  router.patch(
    '/me',
    bearer(),
    h((req, res) => {
      res.json({ user: svc.updateProfile(callerOf(res), body(Schemas.profile, req)) });
    }),
  );
  router.post(
    '/password',
    bearer(),
    h(async (req, res) => {
      const b = body(Schemas.changePassword, req);
      await svc.changePassword(callerOf(res), b.current_password, b.new_password);
      res.json({ ok: true });
    }),
  );
  router.post(
    '/verify-phone/send',
    bearer(),
    otpLimit,
    h(async (_req, res) => {
      await svc.sendPhoneCode(callerOf(res));
      res.status(202).json({ ok: true });
    }),
  );
  router.post(
    '/verify-phone/confirm',
    bearer(),
    otpLimit,
    h((req, res) => {
      svc.verifyPhone(callerOf(res), body(Schemas.code, req).code);
      res.json({ ok: true });
    }),
  );
  router.get(
    '/sessions',
    bearer(),
    h((_req, res) => void res.json({ sessions: svc.devices(callerOf(res)) })),
  );
  router.delete(
    '/sessions/:id',
    bearer(),
    h((req, res) => {
      svc.revokeDevice(callerOf(res), z.coerce.number().int().positive().parse(req.params.id));
      res.json({ ok: true });
    }),
  );

  // ---- two-factor (also reachable with the short "setup" token an admin gets on first login) ----
  const setupAuth = bearer(['access', 'mfa_setup']);
  router.post(
    '/2fa/setup',
    setupAuth,
    h(async (_req, res) => {
      const s = await svc.totpSetup(callerOf(res));
      const svg = await QRCode.toString(s.otpauth, { type: 'svg', margin: 1, width: 192 });
      res.json({
        secret: s.secret,
        otpauth: s.otpauth,
        qr: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'),
      });
    }),
  );
  router.post(
    '/2fa/enable',
    setupAuth,
    otpLimit,
    h(async (req, res) => {
      const r = await svc.totpEnable(callerOf(res), body(Schemas.code, req).code, ctxOf(req));
      res.json({ backup_codes: r.backupCodes, ...(r.session ? sessionBody(res, r.session) : {}) });
    }),
  );
  router.post(
    '/2fa/disable',
    bearer(),
    otpLimit,
    h(async (req, res) => {
      const b = body(Schemas.disable2fa, req);
      await svc.totpDisable(callerOf(res), b.password, b.code);
      res.json({ ok: true });
    }),
  );

  router.use((_req, res) => void res.status(404).json({ error: 'not_found' }));
  return router;
}
