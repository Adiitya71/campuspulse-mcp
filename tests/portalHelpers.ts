import type { Express } from 'express';
import request from 'supertest';
import { totpAt } from '../server/src/accounts/totp.js';
import { createHttpApp } from '../server/src/http/app.js';
import { makeEnv, type TestEnv } from './helpers.js';

/**
 * Test harness for the portal/admin API: a seeded environment where every seeded user also has a verified
 * login account, plus `login()` that returns a real access token (admins enrol two-factor on first login,
 * exactly like the browser flow). Requests go through the real Express app, so guards, CSRF checks and
 * rate limits are the ones that run in production.
 */
export const PW = 'Blue-Mango-Train-42';
export const ORIGIN = 'http://localhost:5173';

export interface PortalEnv {
  env: TestEnv;
  app: Express;
  /** Access token for a seeded user (by role: the first of that role; or by id). */
  login(who: 'student' | 'organizer' | 'admin' | number): Promise<string>;
  /** Plain authenticated request builders. */
  get(token: string, path: string): request.Test;
  post(token: string, path: string, body?: object): request.Test;
  put(token: string, path: string, body?: object): request.Test;
  del(token: string, path: string): request.Test;
  patch(token: string, path: string, body?: object): request.Test;
  userId(role: 'student' | 'organizer' | 'admin', nth?: number): number;
}

export async function portalEnv(opts: Parameters<typeof makeEnv>[0] = {}): Promise<PortalEnv> {
  const env = makeEnv(opts);
  for (const k of env.keys)
    await env.deps.accounts.createVerified({ userId: k.id, email: k.email, password: PW });
  const app = createHttpApp(env.deps);
  const secrets = new Map<number, string>();
  const idOf = (who: 'student' | 'organizer' | 'admin' | number, nth = 0) =>
    typeof who === 'number' ? who : env.keys.filter((k) => k.role === who)[nth]!.id;
  const t = () => Math.floor(env.clock.t / 1000);

  const login: PortalEnv['login'] = async (who) => {
    const id = idOf(who);
    const k = env.keys.find((x) => x.id === id)!;
    const post = (p: string, b: object, h: Record<string, string> = {}) =>
      request(app).post(p).set('Origin', ORIGIN).set(h).send(b);
    const l = await post('/auth/login', { email: k.email, password: PW });
    if (l.body.access_token) return l.body.access_token as string;
    if (l.body.mfa_setup_required) {
      const h = { Authorization: `Bearer ${l.body.setup_token}` };
      const s = await post('/auth/2fa/setup', {}, h);
      secrets.set(id, s.body.secret);
      const en = await post('/auth/2fa/enable', { code: totpAt(s.body.secret, t()) }, h);
      return en.body.access_token as string;
    }
    const m = await post('/auth/login/2fa', {
      mfa_token: l.body.mfa_token,
      code: totpAt(secrets.get(id)!, t()),
    });
    return m.body.access_token as string;
  };
  const withAuth = (rt: request.Test, token: string) =>
    rt.set('Authorization', `Bearer ${token}`).set('Origin', ORIGIN);
  return {
    env,
    app,
    login,
    get: (tok, p) => withAuth(request(app).get(p), tok),
    post: (tok, p, b = {}) => withAuth(request(app).post(p), tok).send(b),
    put: (tok, p, b = {}) => withAuth(request(app).put(p), tok).send(b),
    patch: (tok, p, b = {}) => withAuth(request(app).patch(p), tok).send(b),
    del: (tok, p) => withAuth(request(app).delete(p), tok),
    userId: (role, nth = 0) => idOf(role, nth),
  };
}
