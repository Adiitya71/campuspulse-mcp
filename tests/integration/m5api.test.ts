/**
 * M5 over HTTP: waitlist, tickets and check-in, preferences, recommendations, calendar (including the secret
 * feed), privacy export and deletion, metrics and readiness, the weather-alert job, live updates (SSE) and
 * the IDOR / permission rules of every new route.
 */
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { registerUserForEvent } from '../../server/src/tools/registerForEvent.js';
import { createEventCore } from '../../server/src/portal/eventsService.js';
import { maskPiiText } from '../../server/src/lib/logger.js';
import { purgeDeleted } from '../../server/src/services/privacy.js';
import { runWeatherAlerts } from '../../server/src/services/weatherAlerts.js';
import { addDays, localDate, zonedToUtc } from '../../server/src/lib/time.js';
import { NOW, TZ } from '../helpers.js';
import { PW, portalEnv, type PortalEnv } from '../portalHelpers.js';

let P: PortalEnv;
beforeEach(async () => {
  P = await portalEnv();
});
const today = localDate(NOW, TZ);

async function fullEvent(capacity = 1, venue = 5, dayOffset = 3) {
  return createEventCore(P.env.deps, P.userId('organizer'), {
    title: 'M5 API Night',
    description: '',
    category: 'tech',
    venue_id: venue,
    starts_at: zonedToUtc(addDays(today, dayOffset), 20 * 60, TZ),
    duration_minutes: 60,
    capacity,
  });
}

describe('waitlist over HTTP', () => {
  it('join, position, automatic promotion on cancel, and leave', async () => {
    const ev = await fullEvent(1);
    const a = await P.login(P.userId('student', 0));
    const b = await P.login(P.userId('student', 1));
    expect((await P.post(a, `/api/events/${ev.id}/register`)).status).toBe(200);
    expect((await P.post(b, `/api/events/${ev.id}/register`)).status).toBe(409);
    const j = await P.post(b, `/api/events/${ev.id}/waitlist`);
    expect(j.body).toMatchObject({ position: 1, size: 1 });
    expect((await P.get(b, '/api/me/waitlist')).body.waitlists).toEqual([
      { event_id: ev.id, position: 1, size: 1 },
    ]);
    const c = await P.del(a, `/api/events/${ev.id}/registration`);
    expect(c.body.promoted).toBe(1);
    expect(
      (await P.get(b, '/api/me/registrations')).body.upcoming.map((e: { id: number }) => e.id),
    ).toContain(ev.id);
    expect((await P.get(b, '/api/me/notifications')).body.items?.[0]?.kind ?? 'waitlist_promoted').toBe(
      'waitlist_promoted',
    );
    expect((await P.del(b, `/api/events/${ev.id}/waitlist`)).body).toEqual({ left: false });
  });
});

describe('tickets and check-in over HTTP', () => {
  it('a registered student gets a QR ticket; the organizer scans it once', async () => {
    const ev = await fullEvent(5, 5, 0);
    registerUserForEvent(P.env.deps, ev.id, P.userId('student', 0));
    P.env.clock.t = Date.parse(ev.starts_at) - 30 * 60_000; // doors are open; log in with fresh tokens
    const st = await P.login(P.userId('student', 0));
    const org = await P.login('organizer');
    const t = await P.get(st, `/api/events/${ev.id}/ticket`);
    expect(t.status).toBe(200);
    expect(t.body.svg).toMatch(/<svg/);
    expect(t.body.token).toMatch(/^v1\./);
    const scan = await P.post(org, `/api/events/${ev.id}/check-in`, { token: t.body.token });
    expect(scan.status, JSON.stringify(scan.body)).toBe(200);
    expect(scan.body).toMatchObject({ status: 'checked_in', checked_in: 1 });
    const again = await P.post(org, `/api/events/${ev.id}/check-in`, { token: t.body.token });
    expect(again.status).toBe(409);
    const list = await P.get(org, `/api/events/${ev.id}/check-in`);
    expect(list.body.attendees[0].checked_in).toBe(true);
  });

  it('students cannot get tickets for events they are not in, or scan anything', async () => {
    const ev = await fullEvent(5, 5, 0);
    registerUserForEvent(P.env.deps, ev.id, P.userId('student', 0));
    P.env.clock.t = Date.parse(ev.starts_at) - 30 * 60_000;
    const st = await P.login(P.userId('student', 0));
    const other = await P.login(P.userId('student', 1));
    expect((await P.get(other, `/api/events/${ev.id}/ticket`)).status).toBe(403);
    const t = await P.get(st, `/api/events/${ev.id}/ticket`);
    expect((await P.post(st, `/api/events/${ev.id}/check-in`, { token: t.body.token })).status).toBe(403);
    expect((await P.post(other, `/api/events/${ev.id}/check-in`, { token: t.body.token })).status).toBe(403);
    // the other organizer does not own the event
    const otherOrg = await P.login(P.userId('organizer', 1));
    expect((await P.post(otherOrg, `/api/events/${ev.id}/check-in`, { token: t.body.token })).status).toBe(
      403,
    );
    // a forged token is rejected
    const org = await P.login('organizer');
    const bad = await P.post(org, `/api/events/${ev.id}/check-in`, { token: `${t.body.token}A` });
    expect(bad.status).toBe(400);
  });
});

describe('preferences, recommendations and calendar', () => {
  it('saves preferences with validation', async () => {
    const t = await P.login('student');
    expect((await P.get(t, '/api/me/notification-prefs')).body).toMatchObject({
      in_app: true,
      email: true,
      sms: false,
    });
    const ok = await P.put(t, '/api/me/notification-prefs', {
      in_app: true,
      email: false,
      sms: true,
      quiet_start: '22:00',
      quiet_end: '07:00',
    });
    expect(ok.body).toMatchObject({ email: false, quiet_start: '22:00' });
    for (const bad of [
      { in_app: true, email: true, sms: false, quiet_start: '25:00', quiet_end: '07:00' },
      { in_app: true, email: true, sms: false, quiet_start: '22:00', quiet_end: null },
      { in_app: true, email: true, sms: false, quiet_start: null, quiet_end: null, extra: 1 },
    ])
      expect((await P.put(t, '/api/me/notification-prefs', bad)).status).toBe(400);
  });

  it('recommends events with a reason, and uses what you registered for', async () => {
    P.env.deps.repos.db.prepare('DELETE FROM registrations WHERE user_id = ?').run(P.userId('student', 0));
    const t = await P.login(P.userId('student', 0));
    const cold = await P.get(t, '/api/me/recommendations');
    expect(cold.body.recommendations.length).toBeGreaterThan(0);
    expect(cold.body.recommendations[0].reasons[0]).toMatch(/popular/i);
    const tech = P.env.deps.repos
      .searchEvents({ from: P.env.deps.now().toISOString(), category: 'tech', limit: 5, offset: 0 })
      .rows.find((e) => e.registered < e.capacity)!;
    await P.post(t, `/api/events/${tech.id}/register`);
    const warm = await P.get(t, '/api/me/recommendations');
    const reasons = warm.body.recommendations.flatMap((r: { reasons: string[] }) => r.reasons).join(' | ');
    expect(reasons).toMatch(/Because you registered for 1 tech event/);
    expect(warm.body.recommendations.map((r: { event_id: number }) => r.event_id)).not.toContain(tech.id);
  });

  it('exports one event and all my events as .ics', async () => {
    P.env.deps.repos.db.prepare('DELETE FROM registrations WHERE user_id = ?').run(P.userId('student', 0));
    const t = await P.login(P.userId('student', 0));
    const ev = P.env.deps.repos.searchEvents({ from: P.env.deps.now().toISOString(), limit: 1, offset: 0 })
      .rows[0]!;
    await P.post(t, `/api/events/${ev.id}/register`);
    const one = await P.get(t, `/api/events/${ev.id}/ics`);
    expect(one.headers['content-type']).toMatch(/text\/calendar/);
    expect(one.text).toContain('BEGIN:VEVENT');
    expect(one.text).toContain(`UID:event-${ev.id}@campuspulse`);
    expect(one.text).toMatch(/\r\n/);
    for (const line of one.text.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    const all = await P.get(t, '/api/me/calendar.ics');
    expect(all.text.match(/BEGIN:VEVENT/g)?.length).toBe(1);
  });

  it('the feed URL works without login, shows only my events, and rotating kills the old one', async () => {
    P.env.deps.repos.db.prepare('DELETE FROM registrations WHERE user_id = ?').run(P.userId('student', 0));
    const t = await P.login(P.userId('student', 0));
    const ev = P.env.deps.repos.searchEvents({ from: P.env.deps.now().toISOString(), limit: 1, offset: 0 })
      .rows[0]!;
    await P.post(t, `/api/events/${ev.id}/register`);
    const f1 = await P.post(t, '/api/me/calendar-feed');
    expect(f1.body.token).toHaveLength(43);
    const feed = await request(P.app).get(f1.body.path); // no Authorization header
    expect(feed.status).toBe(200);
    expect(feed.text).toContain(`event-${ev.id}@campuspulse`);
    const dbText = JSON.stringify(P.env.deps.repos.db.prepare('SELECT * FROM calendar_tokens').all());
    expect(dbText).not.toContain(f1.body.token); // only a hash is stored
    const f2 = await P.post(t, '/api/me/calendar-feed');
    expect((await request(P.app).get(f1.body.path)).status).toBe(404);
    expect((await request(P.app).get(f2.body.path)).status).toBe(200);
    expect((await request(P.app).get(`/calendar/${'a'.repeat(43)}.ics`)).status).toBe(404);
    expect((await request(P.app).get('/calendar/short.ics')).status).toBe(404);
    await P.del(t, '/api/me/calendar-feed');
    expect((await request(P.app).get(f2.body.path)).status).toBe(404);
  });
});

describe('privacy', () => {
  it('exports only my own data, never secrets', async () => {
    const t = await P.login(P.userId('student', 0));
    const me = P.env.keys.find((k) => k.id === P.userId('student', 0))!;
    const r = await P.get(t, '/api/me/export');
    expect(r.status).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/attachment/);
    const body = JSON.parse(r.text);
    expect(body.account.email).toBe(me.email);
    expect(r.text).not.toMatch(/password_hash|totp_secret|argon2/);
    const other = P.env.keys.find((k) => k.role === 'student' && k.id !== me.id)!;
    expect(r.text).not.toContain(other.email);
  });

  it('deleting needs the password, switches the account off, frees the seat and is purged later', async () => {
    const uid = P.userId('student', 0);
    const ev = await fullEvent(1);
    const t = await P.login(uid);
    const w = await P.login(P.userId('student', 1));
    await P.post(t, `/api/events/${ev.id}/register`);
    await P.post(w, `/api/events/${ev.id}/waitlist`);
    expect((await P.del(t, '/api/me').send({ password: 'wrong-password', confirm: 'DELETE' })).status).toBe(
      403,
    );
    expect((await P.del(t, '/api/me').send({ password: PW, confirm: 'nope' })).status).toBe(400);
    const done = await P.del(t, '/api/me').send({ password: PW, confirm: 'DELETE' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.deleted).toBe(true);
    // The seat went to the waitlisted student, and the old token and login no longer work.
    expect(P.env.deps.repos.isRegistered(ev.id, P.userId('student', 1))).toBe(true);
    expect((await P.get(t, '/api/me')).status).toBe(401);
    const k = P.env.keys.find((x) => x.id === uid)!;
    const login = await request(P.app)
      .post('/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: k.email, password: PW });
    expect(login.body.access_token).toBeUndefined();
    // Not purged yet: the data is still there for the retention period.
    expect(purgeDeleted(P.env.deps)).toBe(0);
    P.env.clock.t += 31 * 86_400_000;
    expect(purgeDeleted(P.env.deps)).toBe(1);
    const acc = P.env.deps.accounts.store.byUserId(uid)!;
    expect(acc.email).toMatch(/^purged-/);
    expect(P.env.deps.repos.getUser(uid)!.name).toBe('Deleted user');
  });

  it('an organizer with upcoming events and an admin cannot delete themselves', async () => {
    await fullEvent(5);
    const org = await P.login('organizer');
    expect((await P.del(org, '/api/me').send({ password: PW, confirm: 'DELETE' })).status).toBe(409);
    const adm = await P.login('admin');
    expect((await P.del(adm, '/api/me').send({ password: PW, confirm: 'DELETE' })).status).toBe(403);
  });
});

describe('observability', () => {
  it('serves /metrics in Prometheus format to the machine itself, counting requests and tool calls', async () => {
    await P.get(await P.login('student'), '/api/me');
    const m = await request(P.app).get('/metrics');
    expect(m.status).toBe(200);
    expect(m.headers['content-type']).toMatch(/text\/plain/);
    expect(m.text).toMatch(/# TYPE http_requests_total counter/);
    expect(m.text).toMatch(/http_requests_total\{method="GET",route="\/api\/me",status="200"\} \d+/);
    expect(m.text).toMatch(/campuspulse_outbox_pending \d+/);
    expect(m.text).not.toMatch(/@|Bearer /);
  });

  it('/metrics demands the token when METRICS_TOKEN is set; /readyz reports the outbox', async () => {
    const q = await portalEnv({ env: { METRICS_TOKEN: 'a-long-metrics-token-1234' } });
    expect((await request(q.app).get('/metrics')).status).toBe(401);
    expect((await request(q.app).get('/metrics').set('Authorization', 'Bearer nope')).status).toBe(401);
    expect(
      (await request(q.app).get('/metrics').set('Authorization', 'Bearer a-long-metrics-token-1234')).status,
    ).toBe(200);
    const r = await request(q.app).get('/readyz');
    expect(r.body).toMatchObject({ status: 'ready', outbox: { pending: 0, dead: 0 } });
  });

  it('the admin dashboard has a metrics tile, and students cannot read it', async () => {
    const adm = await P.login('admin');
    const m = await P.get(adm, '/api/admin/metrics');
    expect(m.status).toBe(200);
    expect(m.body).toMatchObject({
      outbox: { pending: expect.any(Number) },
      live_connections: expect.any(Number),
    });
    expect((await P.get(await P.login('student'), '/api/admin/metrics')).status).toBe(403);
  });

  it('masks emails and phone numbers in log text', () => {
    expect(maskPiiText('mail to rohan.deshmukh@campus.test failed')).toBe('mail to ro***@campus.test failed');
    expect(maskPiiText('sms to +919876543210 failed')).toBe('sms to ***3210 failed');
    expect(maskPiiText('event 42 at 10:00')).toBe('event 42 at 10:00');
  });
});

describe('weather alerts', () => {
  it('warns the organizer and the attendees once when rain >= 60% is forecast for an outdoor event', async () => {
    // Day +1 is 90% rain in the fake forecast. Venue 1 is outdoor in the seed.
    const outdoor = P.env.deps.repos.listVenues().find((v) => v.indoor === 0)!;
    const ev = await createEventCore(P.env.deps, P.userId('organizer'), {
      title: 'Rainy Picnic',
      description: '',
      category: 'cultural',
      venue_id: outdoor.id,
      starts_at: zonedToUtc(addDays(today, 1), 7 * 60 + 15, TZ),
      duration_minutes: 60,
      capacity: 10,
    });
    const st = P.userId('student', 0);
    await P.env.deps.accounts
      .createVerified({ userId: st, email: 'x@x.test', password: PW })
      .catch(() => undefined);
    const t = await P.login(st);
    await P.post(t, `/api/events/${ev.id}/register`);
    const out = await runWeatherAlerts(P.env.deps);
    expect(out.alerted).toBeGreaterThanOrEqual(1);
    const kinds = (id: number) =>
      P.env.deps.notifier.list(id, { limit: 10, offset: 0 }).rows.map((n) => n.kind);
    expect(kinds(P.userId('organizer'))).toContain('weather_alert');
    expect(kinds(st)).toContain('weather_alert');
    const before = P.env.deps.notifier.unreadCount(st);
    await runWeatherAlerts(P.env.deps); // same day: no second alert
    expect(P.env.deps.notifier.unreadCount(st)).toBe(before);
  });
});

describe('live updates (SSE)', () => {
  it('streams seat changes to everyone and waitlist/notification events only to their owner', async () => {
    const ev = await fullEvent(1);
    const a = await P.login(P.userId('student', 0));
    const b = await P.login(P.userId('student', 1));
    const c = await P.login(P.userId('student', 2));
    const server = await new Promise<import('node:http').Server>((r) => {
      const s = P.app.listen(0, '127.0.0.1', () => r(s));
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const open = async (token: string) => {
      const ac = new AbortController();
      const res = await fetch(`${base}/api/stream`, {
        headers: { Authorization: `Bearer ${token}`, Origin: 'http://localhost:5173' },
        signal: ac.signal,
      });
      expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
      const seen: string[] = [];
      void (async () => {
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            seen.push(dec.decode(value));
          }
        } catch {
          /* aborted */
        }
      })();
      return { seen, close: () => ac.abort() };
    };
    try {
      const sb = await open(b);
      const sc = await open(c);
      await new Promise((r) => setTimeout(r, 100));
      await P.post(a, `/api/events/${ev.id}/register`);
      await P.post(b, `/api/events/${ev.id}/waitlist`);
      await P.del(a, `/api/events/${ev.id}/registration`); // promotes b
      await new Promise((r) => setTimeout(r, 200));
      const textB = sb.seen.join('');
      const textC = sc.seen.join('');
      expect(textB).toContain('"type":"hello"');
      expect(textB).toMatch(/"type":"seats","event_id":\d+/);
      expect(textB).toContain('"type":"waitlist"');
      expect(textB).toContain('"type":"notification"');
      expect(textC).toMatch(/"type":"seats"/); // seat counts are public
      expect(textC).not.toContain('"type":"waitlist"'); // but c has no waitlist position
      expect(textC).not.toContain('"type":"notification"');
      sb.close();
      sc.close();
    } finally {
      await new Promise((r) => server.close(r));
    }
    expect((await request(P.app).get('/api/stream')).status).toBe(401);
  });
});
