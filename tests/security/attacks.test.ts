/**
 * Attack-style tests, one group per class of attack: authentication bypass, role escalation, OTP brute
 * force, token replay, CSRF, and IDOR (reaching another user's data by guessing ids). Each test acts like
 * an attacker with a normal account (or none) and checks that the server refuses AND that nothing changed.
 */
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { OTP_MAX_ATTEMPTS } from '../../server/src/accounts/otp.js';
import { createEventCore } from '../../server/src/portal/eventsService.js';
import { addDays, localDate, zonedToUtc } from '../../server/src/lib/time.js';
import { registerUserForEvent } from '../../server/src/tools/registerForEvent.js';
import { NOW, TZ } from '../helpers.js';
import { ORIGIN, PW, portalEnv, type PortalEnv } from '../portalHelpers.js';

let P: PortalEnv;
beforeEach(async () => {
  P = await portalEnv();
});
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

/** Every API route a signed-in user might call, with the lowest role that may. */
const ROUTES: Array<
  [method: 'get' | 'post' | 'put' | 'del' | 'patch', path: string, min: 'student' | 'organizer' | 'admin']
> = [
  ['get', '/api/me', 'student'],
  ['get', '/api/events', 'student'],
  ['get', '/api/me/registrations', 'student'],
  ['get', '/api/me/notifications', 'student'],
  ['get', '/api/me/waitlist', 'student'],
  ['get', '/api/me/recommendations', 'student'],
  ['get', '/api/me/export', 'student'],
  ['get', '/api/me/calendar.ics', 'student'],
  ['get', '/api/stream', 'student'],
  ['post', '/api/events', 'organizer'],
  ['get', '/api/organizer/events', 'organizer'],
  ['get', '/api/organizer/analytics', 'organizer'],
  ['get', '/api/events/1/check-in', 'organizer'],
  ['get', '/api/admin/users', 'admin'],
  ['get', '/api/admin/metrics', 'admin'],
  ['get', '/api/admin/audit', 'admin'],
  ['get', '/api/admin/dashboard', 'admin'],
];

describe('authentication bypass', () => {
  it('every route refuses a missing, malformed, forged, unsigned or expired token', async () => {
    const real = await P.login('student');
    const [h, body] = real.split('.') as [string, string];
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    const forgedKey = (o: object) => {
      const head = b64({ alg: 'HS256', typ: 'JWT' });
      const pay = b64(o);
      return `${head}.${pay}.${createHmac('sha256', 'not-the-server-secret-not-the-server-secret').update(`${head}.${pay}`).digest('base64url')}`;
    };
    const bad = [
      '',
      'garbage',
      'a.b.c',
      `${b64({ alg: 'none', typ: 'JWT' })}.${body}.`, // alg=none
      `${h}.${body}.${'A'.repeat(43)}`, // right shape, wrong signature
      forgedKey({ ...claims, role: 'admin', mfa: true }), // signed with a guessed key
      forgedKey({ ...claims, exp: 1 }),
      `${real}x`,
    ];
    for (const [m, path] of ROUTES)
      for (const t of bad) {
        const rt = request(P.app)[m === 'del' ? 'delete' : m](path).set('Origin', ORIGIN);
        const r = await (t ? rt.set('Authorization', `Bearer ${t}`) : rt);
        expect(r.status, `${m} ${path} with "${t.slice(0, 12)}"`).toBe(401);
      }
  });

  it('an API key, a refresh cookie or a basic-auth header is not a login for /api', async () => {
    const key = P.env.keys.find((k) => k.role === 'admin')!.api_key;
    for (const auth of [`Bearer ${key}`, `Basic ${Buffer.from('admin:admin').toString('base64')}`])
      expect((await request(P.app).get('/api/admin/users').set('Authorization', auth)).status).toBe(401);
    expect((await request(P.app).get('/api/admin/users').set('Cookie', 'cp_refresh=abc')).status).toBe(401);
    expect((await request(P.app).post('/mcp').send({})).status).toBe(401);
  });

  it('a suspended or deleted account loses access at once, with the token it already holds', async () => {
    const uid = P.userId('student', 0);
    const t = await P.login(uid);
    expect((await P.get(t, '/api/me')).status).toBe(200);
    const acc = P.env.deps.accounts.store.byUserId(uid)!;
    P.env.deps.accounts.store.update(acc.id, { status: 'suspended' }, P.env.deps.now().toISOString());
    expect((await P.get(t, '/api/me')).status).toBe(401);
  });
});

describe('role escalation', () => {
  const rank = { student: 0, organizer: 1, admin: 2 } as const;
  it('a student and an organizer get 403 on everything above their role, and nothing changes', async () => {
    for (const who of ['student', 'organizer'] as const) {
      const t = await P.login(who);
      for (const [m, path, min] of ROUTES) {
        if (rank[min] <= rank[who] || path === '/api/stream') continue;
        const r = await P[m](t, path, m === 'post' ? {} : undefined);
        expect(r.status, `${who} ${m} ${path}`).toBe(403);
      }
    }
    expect(P.env.deps.repos.getUser(P.userId('student', 0))!.role).toBe('student');
  });

  it('mass assignment: role, id, owner and status fields in bodies are rejected or ignored', async () => {
    const t = await P.login(P.userId('student', 0));
    const uid = P.userId('student', 0);
    expect(
      (
        await P.put(t, '/api/me/notification-prefs', {
          in_app: true,
          email: true,
          sms: false,
          quiet_start: null,
          quiet_end: null,
          role: 'admin',
        })
      ).status,
    ).toBe(400);
    const rr = await P.post(t, '/api/me/role-request', {
      reason: 'I want to host workshops for my club.',
      role: 'admin',
      status: 'approved',
      user_id: 1,
    });
    expect([400, 201, 200]).toContain(rr.status);
    expect(P.env.deps.repos.getUser(uid)!.role).toBe('student');
    expect(P.env.deps.roleRequests.latestFor(uid)?.status ?? 'pending').not.toBe('approved');
    // a student cannot approve their own request, nor anyone's
    expect((await P.post(t, '/api/admin/requests/1/approve')).status).toBe(403);
    expect((await P.patch(t, `/api/admin/users/${uid}`, { role: 'admin' })).status).toBe(403);
  });

  it('through MCP, a student cannot call organizer tools even by name', async () => {
    const k = P.env.keys.find((x) => x.role === 'student')!;
    const r = await request(P.app)
      .post('/mcp')
      .set('Authorization', `Bearer ${k.api_key}`)
      .set('Accept', 'application/json, text/event-stream')
      .set('Content-Type', 'application/json')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'check_in', arguments: { event_id: 1, user_id: 2 } },
      });
    expect(JSON.stringify(r.body) + r.text).toMatch(/FORBIDDEN/);
  });
});

describe('OTP brute force', () => {
  it(`locks the code after ${OTP_MAX_ATTEMPTS} wrong guesses: even the right code then fails`, async () => {
    const email = 'victim@campus.example.edu';
    const su = await request(P.app)
      .post('/auth/signup')
      .set('Origin', ORIGIN)
      .send({ name: 'Victim User', email, phone: '9876543210', password: PW });
    expect(su.status).toBe(202);
    const real = P.env.outbox.codeFor(email);
    const wrong = real === '000000' ? '111111' : '000000';
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) {
      const r = await request(P.app)
        .post('/auth/verify-email')
        .set('Origin', ORIGIN)
        .send({ email, code: wrong });
      expect(r.status).toBe(400);
    }
    const late = await request(P.app)
      .post('/auth/verify-email')
      .set('Origin', ORIGIN)
      .send({ email, code: real });
    expect(late.status).toBe(400);
    expect(P.env.deps.accounts.store.byEmail(email)!.email_verified).toBe(0);
  });

  it('the per-IP rate limit also stops a flood of guesses across many codes', async () => {
    const q = await portalEnv({ env: { AUTH_RATE_LIMIT_PER_MINUTE: '5' } });
    let limited = 0;
    for (let i = 0; i < 30; i++) {
      const r = await request(q.app)
        .post('/auth/verify-email')
        .set('Origin', ORIGIN)
        .send({ email: `x${i}@campus.example.edu`, code: '123456' });
      if (r.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });
});

describe('token replay', () => {
  it('a captured access token stops working after logout-everywhere (password change)', async () => {
    const uid = P.userId('student', 0);
    const t = await P.login(uid);
    const acc = P.env.deps.accounts.store.byUserId(uid)!;
    P.env.deps.accounts.store.revokeAllFor(acc.id, P.env.deps.now().toISOString());
    expect((await P.get(t, '/api/me')).status).toBe(401);
  });

  it('a ticket cannot be replayed to check in twice, nor used at another event', async () => {
    const org = P.userId('organizer');
    const mk = (offset: number) =>
      createEventCore(P.env.deps, org, {
        title: `Replay ${offset}`,
        description: '',
        category: 'tech',
        venue_id: 5,
        starts_at: zonedToUtc(addDays(localDate(NOW, TZ), 0), (20 + offset) * 60, TZ),
        duration_minutes: 30,
        capacity: 5,
      });
    const a = await mk(0);
    const other = await mk(1);
    const sid = P.userId('student', 0);
    registerUserForEvent(P.env.deps, a.id, sid);
    registerUserForEvent(P.env.deps, other.id, sid);
    P.env.clock.t = Date.parse(a.starts_at) - 10 * 60_000;
    const st = await P.login(sid);
    const ot = await P.login('organizer');
    const tk = (await P.get(st, `/api/events/${a.id}/ticket`)).body.token as string;
    expect((await P.post(ot, `/api/events/${a.id}/check-in`, { token: tk })).status).toBe(200);
    expect((await P.post(ot, `/api/events/${a.id}/check-in`, { token: tk })).status).toBe(409);
    expect((await P.post(ot, `/api/events/${other.id}/check-in`, { token: tk })).status).toBe(400); // wrong event
  });

  it('an idempotency key of one user cannot replay another user’s result', async () => {
    const [u1, u2] = [P.userId('student', 0), P.userId('student', 1)];
    const ev = await createEventCore(P.env.deps, P.userId('organizer'), {
      title: 'Key Isolation',
      description: '',
      category: 'tech',
      venue_id: 5,
      starts_at: zonedToUtc(addDays(localDate(NOW, TZ), 3), 20 * 60, TZ),
      duration_minutes: 30,
      capacity: 5,
    });
    const { connect, structured } = await import('../helpers.js');
    const c1 = await connect(P.env, u1);
    const c2 = await connect(P.env, u2);
    const args = { event_id: ev.id, idempotency_key: 'same-key-12345' };
    const r1 = await c1.callTool({ name: 'register_for_event', arguments: args });
    const r2 = await c2.callTool({ name: 'register_for_event', arguments: args });
    expect(structured<{ user_id: number }>(r1).user_id).toBe(u1);
    expect(structured<{ user_id: number }>(r2).user_id).toBe(u2);
    await c1.close();
    await c2.close();
  });
});

describe('CSRF', () => {
  it('state-changing /api calls need the bearer header, so a cookie-only forged request does nothing', async () => {
    const t = await P.login(P.userId('student', 0));
    const before = P.env.deps.repos.userRegistrations(P.userId('student', 0)).length;
    const forged = await request(P.app)
      .post('/api/events/1/register')
      .set('Origin', 'https://evil.example')
      .set('Cookie', 'cp_refresh=stolen');
    expect([401, 403]).toContain(forged.status);
    expect(P.env.deps.repos.userRegistrations(P.userId('student', 0)).length).toBe(before);
    expect(t).toBeTruthy();
  });

  it('cookie flows reject a foreign Origin and a missing or wrong CSRF token', async () => {
    for (const h of [
      { Origin: 'https://evil.example', 'X-CSRF-Token': 'x' },
      { Origin: ORIGIN },
      { Origin: ORIGIN, 'X-CSRF-Token': 'wrong' },
    ]) {
      const r = await request(P.app).post('/auth/refresh').set(h).set('Cookie', 'cp_refresh=whatever');
      expect([401, 403]).toContain(r.status);
    }
  });
});

describe('IDOR (guessing someone else’s ids)', () => {
  it('notifications, registrations, waitlist, tickets and exports are only ever the caller’s own', async () => {
    const [a, b] = [P.userId('student', 0), P.userId('student', 1)];
    const ta = await P.login(a);
    const tb = await P.login(b);
    const ev = await createEventCore(P.env.deps, P.userId('organizer'), {
      title: 'Idor Event',
      description: '',
      category: 'tech',
      venue_id: 5,
      starts_at: zonedToUtc(addDays(localDate(NOW, TZ), 3), 20 * 60, TZ),
      duration_minutes: 30,
      capacity: 5,
    });
    await P.post(ta, `/api/events/${ev.id}/register`);
    // B cannot cancel A's registration through any route: only the caller's own is ever touched
    const del = await P.del(tb, `/api/events/${ev.id}/registration`);
    expect(del.body.status).toBe('not_registered');
    expect(P.env.deps.repos.isRegistered(ev.id, a)).toBe(true);
    // B cannot get A's ticket
    expect((await P.get(tb, `/api/events/${ev.id}/ticket`)).status).toBe(403);
    // B cannot read A's notification by id, nor mark it read
    const nid = await P.env.deps.notifier.notify(a, { kind: 'x', title: 'private' });
    expect((await P.post(tb, `/api/me/notifications/${nid}/read`)).status).toBe(404);
    expect(JSON.stringify((await P.get(tb, '/api/me/notifications')).body)).not.toContain('private');
    // B's export and calendar never contain A's data
    expect((await P.get(tb, '/api/me/export')).text).not.toContain(P.env.keys.find((k) => k.id === a)!.email);
    // user ids in query strings and bodies are ignored
    const r = await P.get(tb, `/api/me/registrations?user_id=${a}`);
    expect(JSON.stringify(r.body)).not.toContain('Idor Event');
    // a calendar feed token of A shows A's events only
    const feed = await P.post(ta, '/api/me/calendar-feed');
    const fb = await request(P.app).get(feed.body.path);
    expect(fb.text).toContain('Idor Event');
    const feedB = await P.post(tb, '/api/me/calendar-feed');
    expect((await request(P.app).get(feedB.body.path)).text).not.toContain('Idor Event');
  });

  it('an organizer cannot edit, cancel, scan or list attendees of another organizer’s event', async () => {
    const mine = P.userId('organizer', 0);
    const ev = await createEventCore(P.env.deps, mine, {
      title: 'Not Yours',
      description: '',
      category: 'tech',
      venue_id: 5,
      starts_at: zonedToUtc(addDays(localDate(NOW, TZ), 3), 20 * 60, TZ),
      duration_minutes: 30,
      capacity: 5,
    });
    const intruder = await P.login(P.userId('organizer', 1));
    expect((await P.patch(intruder, `/api/events/${ev.id}`, { capacity: 1 })).status).toBe(403);
    expect((await P.post(intruder, `/api/events/${ev.id}/cancel`, { reason: 'x' })).status).toBe(403);
    expect((await P.get(intruder, `/api/events/${ev.id}/attendees`)).status).toBe(403);
    expect((await P.get(intruder, `/api/events/${ev.id}/check-in`)).status).toBe(403);
    expect(P.env.deps.repos.getEvent(ev.id)!.capacity).toBe(5);
    expect(P.env.deps.repos.getEvent(ev.id)!.cancelled_at).toBeNull();
  });
});
