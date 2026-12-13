import type { Express } from 'express';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { AddressInfo } from 'node:net';
import { createHttpApp } from '../../server/src/http/app.js';
import { totpAt } from '../../server/src/accounts/totp.js';
import { LOCK_MINUTES } from '../../server/src/accounts/service.js';
import { makeEnv, type TestEnv } from '../helpers.js';

const ORIGIN = 'http://localhost:5173';
const PW = 'Blue-Mango-Train-42';
let env: TestEnv;
let app: Express;

beforeEach(() => {
  env = makeEnv();
  app = createHttpApp(env.deps);
});

const post = (path: string, body: unknown, extra: Record<string, string> = {}) =>
  request(app)
    .post(path)
    .set('Origin', ORIGIN)
    .set(extra)
    .send(body as object);

const refreshCookie = (res: request.Response): string | undefined =>
  (res.headers['set-cookie'] as unknown as string[] | undefined)?.find((c) => c.startsWith('cp_refresh='));
const cookieValue = (c: string) => c.split(';')[0]!;

async function signup(email = 'riya@campus.example.edu', over: Record<string, unknown> = {}) {
  return post('/auth/signup', { name: 'Riya Kulkarni', email, phone: '9876543210', password: PW, ...over });
}
async function verified(email = 'riya@campus.example.edu') {
  await signup(email);
  const r = await post('/auth/verify-email', { email, code: env.outbox.codeFor(email) });
  expect(r.status).toBe(200);
}
async function login(email = 'riya@campus.example.edu', password = PW) {
  return post('/auth/login', { email, password });
}

describe('sign up and email verification', () => {
  it('creates an unverified account, mails a code, and refuses login until verified', async () => {
    const r = await signup();
    expect(r.status).toBe(202);
    expect(env.outbox.sent.at(-1)!.to).toBe('riya@campus.example.edu');
    const l = await login();
    expect(l.status).toBe(403);
    expect(l.body.error).toBe('email_not_verified');
    await post('/auth/verify-email', {
      email: 'riya@campus.example.edu',
      code: env.outbox.codeFor('riya@campus.example.edu'),
    });
    expect((await login()).status).toBe(200);
  });

  it('stores an argon2id hash and never the password, the code or the refresh token', async () => {
    await verified();
    const l = await login();
    const db = env.deps.repos.db;
    const acc = db.prepare('SELECT * FROM accounts').get() as { password_hash: string };
    expect(acc.password_hash.startsWith('$argon2id$')).toBe(true);
    const dump = JSON.stringify([
      db.prepare('SELECT * FROM accounts').all(),
      db.prepare('SELECT * FROM otp_codes').all(),
      db.prepare('SELECT * FROM refresh_tokens').all(),
      db.prepare('SELECT * FROM audit_log').all(),
    ]);
    expect(dump).not.toContain(PW);
    expect(dump).not.toContain(env.outbox.codeFor('riya@campus.example.edu'));
    expect(dump).not.toContain(cookieValue(refreshCookie(l)!).slice('cp_refresh='.length));
  });

  it('answers the same for a new and an already registered email (no account enumeration)', async () => {
    const a = await signup('new@campus.example.edu');
    const b = await signup('new@campus.example.edu');
    expect(b.status).toBe(a.status);
    expect(b.body).toEqual(a.body);
    expect(env.outbox.sent.at(-1)!.text).toMatch(/already have/); // the owner is told instead
  });

  it('rejects weak passwords, bad phones, unknown fields and a role escalation attempt', async () => {
    expect((await signup('a@campus.example.edu', { password: 'short' })).body.error).toBe('weak_password');
    expect((await signup('b@campus.example.edu', { password: 'password123' })).body.error).toBe(
      'weak_password',
    );
    expect((await signup('c@campus.example.edu', { phone: '12345' })).status).toBe(400);
    expect((await signup('d@campus.example.edu', { role: 'admin' })).status).toBe(400); // strict schema
    expect((await signup('e@campus.example.edu', { role_request: 'admin' })).status).toBe(400);
    await signup('f@campus.example.edu', { role_request: 'organizer' });
    const u = env.deps.repos.db
      .prepare("SELECT role FROM users WHERE email = 'f@campus.example.edu'")
      .get() as { role: string };
    expect(u.role).toBe('student'); // a request, not a grant
  });

  it('kills a code after 5 wrong tries, and enforces the resend cooldown', async () => {
    await signup();
    const email = 'riya@campus.example.edu';
    const good = env.outbox.codeFor(email);
    const wrong = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++)
      expect((await post('/auth/verify-email', { email, code: wrong })).status).toBe(400);
    expect((await post('/auth/verify-email', { email, code: good })).status).toBe(400); // dead
    const before = env.outbox.sent.length;
    await post('/auth/verify-email/resend', { email });
    expect(env.outbox.sent.length).toBe(before); // cooldown: silently ignored
    env.clock.t += 61_000;
    await post('/auth/verify-email/resend', { email });
    expect(env.outbox.sent.length).toBe(before + 1);
    expect((await post('/auth/verify-email', { email, code: env.outbox.codeFor(email) })).status).toBe(200);
  });
});

describe('login', () => {
  it('gives the same answer for an unknown email and a wrong password', async () => {
    await verified();
    const a = await login('nobody@campus.example.edu', PW);
    const b = await login('riya@campus.example.edu', 'Wrong-Password-1');
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body).toEqual(b.body);
  });

  it('locks the account for 15 minutes after 5 wrong passwords, even for the right one', async () => {
    await verified();
    for (let i = 0; i < 5; i++) await login('riya@campus.example.edu', 'Wrong-Password-1');
    const locked = await login();
    expect(locked.status).toBe(401);
    expect(locked.body.error).toBe('invalid_credentials'); // looks like any failure
    env.clock.t += LOCK_MINUTES * 60_000 + 1000;
    expect((await login()).status).toBe(200);
  });

  it('sets the refresh token as an httpOnly SameSite=Strict cookie, scoped to /auth, and never in the body', async () => {
    await verified();
    const l = await login();
    const cookie = refreshCookie(l)!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/auth/);
    expect(JSON.stringify(l.body)).not.toContain('cpr_');
    expect(l.body.expires_in).toBe(900);
    expect(l.headers['cache-control']).toBe('no-store');
  });

  it('rate limits by IP', async () => {
    env = makeEnv({ env: { AUTH_RATE_LIMIT_PER_MINUTE: '30' } });
    app = createHttpApp(env.deps);
    const codes: number[] = [];
    for (let i = 0; i < 14; i++) codes.push((await login('x@campus.example.edu', 'Wrong-Password-1')).status);
    expect(codes).toContain(429);
  });
});

describe('sessions: access token, refresh rotation, reuse detection, CSRF', () => {
  async function session() {
    await verified();
    const l = await login();
    return {
      access: l.body.access_token as string,
      csrf: l.body.csrf as string,
      cookie: cookieValue(refreshCookie(l)!),
    };
  }
  const refresh = (cookie: string, csrf: string, origin = ORIGIN) =>
    request(app).post('/auth/refresh').set('Origin', origin).set('Cookie', cookie).set('X-CSRF-Token', csrf);

  it('uses the access token for /auth/me and rejects garbage, expired and forged tokens', async () => {
    const s = await session();
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${s.access}`)).body.user.email,
    ).toBe('riya@campus.example.edu');
    expect((await request(app).get('/auth/me')).status).toBe(401);
    expect(
      (await request(app).get('/auth/me').set('Authorization', 'Bearer abc.def.ghi-aaaaaaaaaaaaaaaaaaaa'))
        .status,
    ).toBe(401);
    env.clock.t += 16 * 60_000; // access tokens live 15 minutes
    expect((await request(app).get('/auth/me').set('Authorization', `Bearer ${s.access}`)).status).toBe(401);
  });

  it('rotates the refresh token on every use', async () => {
    const s = await session();
    const r1 = await refresh(s.cookie, s.csrf);
    expect(r1.status).toBe(200);
    const next = cookieValue(refreshCookie(r1)!);
    expect(next).not.toBe(s.cookie);
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${r1.body.access_token}`)).status,
    ).toBe(200);
    expect((await refresh(next, r1.body.csrf)).status).toBe(200);
  });

  it('revokes the whole token family when an old refresh token is replayed', async () => {
    const s = await session();
    const r1 = await refresh(s.cookie, s.csrf);
    const newest = cookieValue(refreshCookie(r1)!);
    const replay = await refresh(s.cookie, s.csrf); // the stolen, already used token
    expect(replay.status).toBe(401);
    expect((await refresh(newest, s.csrf)).status).toBe(401); // the legitimate holder is cut off too
    // and the access token issued from that family stops working immediately
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${r1.body.access_token}`)).status,
    ).toBe(401);
    const audit = env.deps.repos.db
      .prepare("SELECT outcome FROM audit_log WHERE tool = 'auth.refresh'")
      .all() as { outcome: string }[];
    expect(audit.map((a) => a.outcome)).toContain('reuse_detected');
  });

  it('blocks cookie flows without the CSRF token or from a foreign origin', async () => {
    const s = await session();
    expect(
      (await request(app).post('/auth/refresh').set('Origin', ORIGIN).set('Cookie', s.cookie)).status,
    ).toBe(403);
    expect((await refresh(s.cookie, 'wrong')).status).toBe(403);
    expect((await refresh(s.cookie, s.csrf, 'https://evil.example')).status).toBe(403);
    expect(
      (await request(app).post('/auth/refresh').set('Cookie', s.cookie).set('X-CSRF-Token', s.csrf)).status,
    ).toBe(403); // no Origin
    expect((await refresh(s.cookie, s.csrf)).status).toBe(200); // the real thing still works
  });

  it('serves a fresh CSRF token only to the holder of the cookie', async () => {
    const s = await session();
    expect((await request(app).get('/auth/csrf')).body.csrf).toBeNull();
    expect((await request(app).get('/auth/csrf').set('Cookie', s.cookie)).body.csrf).toBe(s.csrf);
  });

  it('logout revokes the session, so access and refresh both stop working', async () => {
    const s = await session();
    const out = await request(app)
      .post('/auth/logout')
      .set('Origin', ORIGIN)
      .set('Cookie', s.cookie)
      .set('X-CSRF-Token', s.csrf);
    expect(out.status).toBe(200);
    expect(refreshCookie(out)).toMatch(/Max-Age=0/);
    expect((await request(app).get('/auth/me').set('Authorization', `Bearer ${s.access}`)).status).toBe(401);
    expect((await refresh(s.cookie, s.csrf)).status).toBe(401);
  });

  it('lets a user list and revoke only their own sessions (IDOR)', async () => {
    const s = await session();
    await verified('other@campus.example.edu');
    const o = await login('other@campus.example.edu');
    const mine = await request(app).get('/auth/sessions').set('Authorization', `Bearer ${s.access}`);
    expect(mine.body.sessions).toHaveLength(1);
    expect(mine.body.sessions[0].current).toBe(true);
    const theirs = await request(app)
      .get('/auth/sessions')
      .set('Authorization', `Bearer ${o.body.access_token}`);
    const del = await request(app)
      .delete(`/auth/sessions/${theirs.body.sessions[0].id}`)
      .set('Authorization', `Bearer ${s.access}`);
    expect(del.status).toBe(404);
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${o.body.access_token}`)).status,
    ).toBe(200);
  });
});

describe('password reset and change', () => {
  it('resets with a code, signs every device out, and invalidates the old password', async () => {
    await verified();
    const l = await login();
    await post('/auth/forgot', { email: 'riya@campus.example.edu' });
    const code = env.outbox.codeFor('riya@campus.example.edu');
    const r = await post('/auth/reset', {
      email: 'riya@campus.example.edu',
      code,
      new_password: 'Green-Papaya-Lamp-77',
    });
    expect(r.status).toBe(200);
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${l.body.access_token}`)).status,
    ).toBe(401);
    expect((await login()).status).toBe(401);
    expect((await login('riya@campus.example.edu', 'Green-Papaya-Lamp-77')).status).toBe(200);
  });
  it('does not reveal whether the email exists', async () => {
    const a = await post('/auth/forgot', { email: 'ghost@campus.example.edu' });
    await verified();
    const b = await post('/auth/forgot', { email: 'riya@campus.example.edu' });
    expect(a.status).toBe(b.status);
    expect(a.body).toEqual(b.body);
    expect(env.outbox.sent.some((m) => m.to === 'ghost@campus.example.edu')).toBe(false);
  });
  it('rejects a wrong reset code and a weak new password', async () => {
    await verified();
    await post('/auth/forgot', { email: 'riya@campus.example.edu' });
    const code = env.outbox.codeFor('riya@campus.example.edu');
    const bad = code === '000000' ? '111111' : '000000';
    expect(
      (
        await post('/auth/reset', {
          email: 'riya@campus.example.edu',
          code: bad,
          new_password: 'Green-Papaya-Lamp-77',
        })
      ).status,
    ).toBe(400);
    expect(
      (await post('/auth/reset', { email: 'riya@campus.example.edu', code, new_password: 'weak' })).body
        .error,
    ).toBe('weak_password');
  });
  it('changes the password for a logged-in user and keeps only the current device', async () => {
    await verified();
    const a = await login();
    const b = await login();
    const r = await request(app)
      .post('/auth/password')
      .set('Authorization', `Bearer ${a.body.access_token}`)
      .send({ current_password: PW, new_password: 'Green-Papaya-Lamp-77' });
    expect(r.status).toBe(200);
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${a.body.access_token}`)).status,
    ).toBe(200);
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${b.body.access_token}`)).status,
    ).toBe(401);
    expect(
      (
        await request(app)
          .post('/auth/password')
          .set('Authorization', `Bearer ${a.body.access_token}`)
          .send({ current_password: PW, new_password: 'Another-Long-Pass-9' })
      ).status,
    ).toBe(403);
  });
});

describe('phone verification and profile', () => {
  it('verifies the phone with an SMS code and resets verification when the number changes', async () => {
    await verified();
    const l = await login();
    const auth = { Authorization: `Bearer ${l.body.access_token}` };
    expect((await request(app).post('/auth/verify-phone/send').set(auth)).status).toBe(202);
    const code = env.outbox.codeFor('+919876543210');
    expect((await request(app).post('/auth/verify-phone/confirm').set(auth).send({ code })).status).toBe(200);
    expect((await request(app).get('/auth/me').set(auth)).body.user.phone_verified).toBe(true);
    const p = await request(app).patch('/auth/me').set(auth).send({ phone: '9123456780', name: 'Riya K' });
    expect(p.body.user.phone).toBe('+919123456780');
    expect(p.body.user.phone_verified).toBe(false);
    expect(p.body.user.name).toBe('Riya K');
  });
  it('refuses to let a profile update change the role or email', async () => {
    await verified();
    const l = await login();
    const r = await request(app)
      .patch('/auth/me')
      .set('Authorization', `Bearer ${l.body.access_token}`)
      .send({ role: 'admin' });
    expect(r.status).toBe(400);
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${l.body.access_token}`)).body.user
        .role,
    ).toBe('student');
  });
});

describe('two-factor authentication', () => {
  async function enable2fa(access: string) {
    const auth = { Authorization: `Bearer ${access}` };
    const setup = await request(app).post('/auth/2fa/setup').set(auth);
    expect(setup.body.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    const code = totpAt(setup.body.secret, Math.floor(env.clock.t / 1000));
    const en = await request(app).post('/auth/2fa/enable').set(auth).send({ code });
    expect(en.status).toBe(200);
    return { secret: setup.body.secret as string, backup: en.body.backup_codes as string[] };
  }

  it('is optional for students: once on, login needs the second step', async () => {
    await verified();
    const l = await login();
    const { secret, backup } = await enable2fa(l.body.access_token);
    expect(backup).toHaveLength(8);
    const step1 = await login();
    expect(step1.body.mfa_required).toBe(true);
    expect(step1.body.access_token).toBeUndefined();
    const bad = await post('/auth/login/2fa', { mfa_token: step1.body.mfa_token, code: '000000' });
    expect(bad.status).toBe(401);
    const ok = await post('/auth/login/2fa', {
      mfa_token: step1.body.mfa_token,
      code: totpAt(secret, Math.floor(env.clock.t / 1000)),
    });
    expect(ok.status).toBe(200);
    expect(ok.body.access_token).toBeTruthy();
    // the short mfa token is not an access token
    expect(
      (await request(app).get('/auth/me').set('Authorization', `Bearer ${step1.body.mfa_token}`)).status,
    ).toBe(401);
  });

  it('accepts each backup code exactly once', async () => {
    await verified();
    const { backup } = await enable2fa((await login()).body.access_token);
    const t1 = (await login()).body.mfa_token;
    expect((await post('/auth/login/2fa', { mfa_token: t1, code: backup[0] })).status).toBe(200);
    const t2 = (await login()).body.mfa_token;
    expect((await post('/auth/login/2fa', { mfa_token: t2, code: backup[0] })).status).toBe(401);
    expect((await post('/auth/login/2fa', { mfa_token: t2, code: backup[1] })).status).toBe(200);
  });

  it('counts wrong second factors toward the lockout', async () => {
    await verified();
    await enable2fa((await login()).body.access_token);
    const t = (await login()).body.mfa_token;
    for (let i = 0; i < 5; i++) await post('/auth/login/2fa', { mfa_token: t, code: '000000' });
    expect((await post('/auth/login/2fa', { mfa_token: t, code: '000000' })).status).toBe(401);
    expect((await login()).status).toBe(401); // locked
  });

  it('forces admins to set it up before they get a session', async () => {
    const admin = env.keys.find((k) => k.role === 'admin')!;
    await env.deps.accounts.createVerified({ userId: admin.id, email: admin.email, password: PW });
    const l = await login(admin.email);
    expect(l.body.mfa_setup_required).toBe(true);
    expect(l.body.access_token).toBeUndefined();
    const setupToken = l.body.setup_token as string;
    // the setup token is good for 2FA setup only
    expect((await request(app).get('/auth/me').set('Authorization', `Bearer ${setupToken}`)).status).toBe(
      401,
    );
    const setup = await request(app).post('/auth/2fa/setup').set('Authorization', `Bearer ${setupToken}`);
    const en = await request(app)
      .post('/auth/2fa/enable')
      .set('Authorization', `Bearer ${setupToken}`)
      .send({ code: totpAt(setup.body.secret, Math.floor(env.clock.t / 1000)) });
    expect(en.status).toBe(200);
    expect(en.body.access_token).toBeTruthy(); // login completed
    const dis = await request(app)
      .post('/auth/2fa/disable')
      .set('Authorization', `Bearer ${en.body.access_token}`)
      .send({ password: PW, code: totpAt(setup.body.secret, Math.floor(env.clock.t / 1000)) });
    expect(dis.status).toBe(403); // mandatory for admins
  });

  it('lets a non-admin turn it off with password and code', async () => {
    await verified();
    const l = await login();
    const { secret } = await enable2fa(l.body.access_token);
    const r = await request(app)
      .post('/auth/2fa/disable')
      .set('Authorization', `Bearer ${l.body.access_token}`)
      .send({ password: PW, code: totpAt(secret, Math.floor(env.clock.t / 1000)) });
    expect(r.status).toBe(200);
    expect((await login()).body.access_token).toBeTruthy();
  });
});

describe('MCP endpoint accepts account access tokens', () => {
  async function client(base: string, token: string) {
    const c = new Client({ name: 'auth-test', version: '1' });
    await c.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    return c;
  }
  it('gives a signed-up student the 7 student tools; forged and revoked tokens get 401', async () => {
    await verified();
    const l = await login();
    const server = await new Promise<import('node:http').Server>((r) => {
      const s = app.listen(0, '127.0.0.1', () => r(s));
    });
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const c = await client(base, l.body.access_token);
      expect((await c.listTools()).tools.map((t) => t.name).sort()).toEqual([
        'cancel_registration',
        'get_event_details',
        'join_waitlist',
        'leave_waitlist',
        'my_registrations',
        'register_for_event',
        'search_events',
      ]);
      await c.close();
      const init = {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
      };
      const hdr = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
      const forged = l.body.access_token.slice(0, -3) + 'abc';
      expect(
        (await request(base).post('/mcp').set(hdr).set('Authorization', `Bearer ${forged}`).send(init))
          .status,
      ).toBe(401);
      // logout kills the access token at once
      await request(app)
        .post('/auth/logout')
        .set('Origin', ORIGIN)
        .set('Cookie', cookieValue(refreshCookie(l)!))
        .set('X-CSRF-Token', l.body.csrf);
      expect(
        (
          await request(base)
            .post('/mcp')
            .set(hdr)
            .set('Authorization', `Bearer ${l.body.access_token}`)
            .send(init)
        ).status,
      ).toBe(401);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
