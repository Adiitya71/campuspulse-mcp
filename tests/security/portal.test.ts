import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { portalEnv, ORIGIN, type PortalEnv } from '../portalHelpers.js';

/** M3 security: IDOR (one user reading another's data), CSRF on admin POSTs, and input hardening. */
let P: PortalEnv;
beforeEach(async () => {
  P = await portalEnv();
});

describe('IDOR', () => {
  it("user A cannot read or change user B's registrations or notifications", async () => {
    const a = await P.login('student');
    const b = await P.login(P.userId('student', 1));
    const ev = (
      await P.post(await P.login('organizer'), '/api/events', {
        title: 'Private circle',
        category: 'tech',
        venue_id: 3,
        starts_at: '2026-12-21T10:00:00+05:30',
        duration_minutes: 60,
        capacity: 10,
      })
    ).body;
    await P.post(b, `/api/events/${ev.id}/register`);
    await P.env.deps.notifier.notify(P.userId('student', 1), { kind: 't', title: 'private for B' });

    const ids = (r: { body: { upcoming: Array<{ id: number }> } }) => r.body.upcoming.map((e) => e.id);
    expect(ids(await P.get(b, '/api/me/registrations'))).toContain(ev.id);
    expect(ids(await P.get(a, '/api/me/registrations'))).not.toContain(ev.id);
    expect(JSON.stringify((await P.get(a, '/api/me/notifications')).body)).not.toContain('private for B');
    // Ids supplied by the client are never trusted: no route takes a user id, and notification ids are owner-scoped.
    const nid = (
      P.env.deps.repos.db.prepare('SELECT id FROM notifications WHERE title = ?').get('private for B') as {
        id: number;
      }
    ).id;
    expect((await P.post(a, `/api/me/notifications/${nid}/read`)).status).toBe(404);
    expect(ids(await P.get(a, `/api/me/registrations?user_id=${P.userId('student', 1)}`))).not.toContain(
      ev.id,
    );
    // Cancelling "for" someone else only ever touches the caller's own registration.
    expect((await P.del(a, `/api/events/${ev.id}/registration`)).body.status).toBe('not_registered');
    expect(P.env.deps.repos.isRegistered(ev.id, P.userId('student', 1))).toBe(true);
    // Attendee lists (with emails) belong to the event's organizer and admins only.
    expect((await P.get(a, `/api/events/${ev.id}/attendees`)).status).toBe(403);
  });

  it("an organizer cannot see another organizer's attendees or analytics", async () => {
    const o2 = await P.login(P.userId('organizer', 1));
    const own = P.env.deps.repos.searchEvents({
      organizerId: P.userId('organizer', 0),
      from: P.env.deps.now().toISOString(),
      limit: 1,
      offset: 0,
    }).rows[0]!;
    expect((await P.get(o2, `/api/events/${own.id}/attendees.csv`)).status).toBe(403);
    const mine = await P.get(o2, '/api/organizer/events');
    expect(
      mine.body.events.every(
        (e: { organizer: { id: number } }) => e.organizer.id === P.userId('organizer', 1),
      ),
    ).toBe(true);
  });
});

describe('CSRF on admin POSTs', () => {
  it('ignores cookies: without the bearer header an admin action is refused', async () => {
    const admin = await P.login('admin');
    // A cross-site form post would carry the refresh cookie but can never add the Authorization header.
    const r = await request(P.app)
      .post(`/api/admin/users/${P.userId('student')}/suspend`)
      .set('Origin', 'http://evil.example')
      .set('Cookie', 'cp_refresh=whatever');
    expect([401, 403]).toContain(r.status);
    expect(P.env.deps.accounts.store.byUserId(P.userId('student'))!.status).toBe('active');
    // And a forged Origin is refused even with a valid token (browser-borne attack path).
    const forged = await request(P.app)
      .post(`/api/admin/users/${P.userId('student')}/suspend`)
      .set('Origin', 'http://evil.example')
      .set('Authorization', `Bearer ${admin}`);
    expect(forged.status).toBe(403);
    expect(P.env.deps.accounts.store.byUserId(P.userId('student'))!.status).toBe('active');
    const ok = await request(P.app)
      .post(`/api/admin/users/${P.userId('student')}/suspend`)
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${admin}`);
    expect(ok.status).toBe(200);
  });

  it('refuses a mfa or setup token on /api (only a full access token works)', async () => {
    const k = P.env.keys.find((x) => x.role === 'admin')!;
    const l = await request(P.app)
      .post('/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: k.email, password: 'Blue-Mango-Train-42' });
    expect(l.body.setup_token).toBeTruthy();
    expect((await P.get(l.body.setup_token, '/api/admin/ping')).status).toBe(401);
  });
});

describe('input hardening', () => {
  it('rejects unknown fields, oversized pages and bad ids with JSON errors that carry a request id', async () => {
    const admin = await P.login('admin');
    const r1 = await P.post(admin, `/api/admin/users/${P.userId('student')}/role`, {
      role: 'admin',
      extra: 1,
    });
    expect(r1.status).toBe(400);
    expect(r1.body.request_id).toBeTruthy();
    expect((await P.get(admin, '/api/admin/users/abc')).status).toBe(400);
    expect((await P.get(admin, '/api/admin/users/99999')).status).toBe(404);
    const sql = await P.get(admin, '/api/admin/users?q=%27%20OR%201%3D1%3B--&sort=name%3Bdrop');
    expect(sql.status).toBe(200);
    expect(sql.body.total).toBe(0);
  });
});
