import { beforeEach, describe, expect, it } from 'vitest';
import { portalEnv, type PortalEnv } from '../portalHelpers.js';

/** M3: route guards, organizer approval flow, user administration rules, notifications, event management. */
let P: PortalEnv;
beforeEach(async () => {
  P = await portalEnv();
});

const auditActions = (P: PortalEnv) =>
  P.env.deps.repos.db.prepare('SELECT tool, outcome FROM audit_log').all() as Array<{
    tool: string;
    outcome: string;
  }>;

describe('guards', () => {
  it('rejects requests without a valid bearer token', async () => {
    const r = await P.get('not-a-token-not-a-token-1', '/api/me');
    expect(r.status).toBe(401);
    expect(r.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('blocks students and organizers from every /api/admin route and audits the attempt', async () => {
    for (const who of ['student', 'organizer'] as const) {
      const token = await P.login(who);
      for (const path of [
        '/api/admin/ping',
        '/api/admin/users',
        '/api/admin/dashboard',
        '/api/admin/audit',
        '/api/admin/settings',
      ]) {
        const r = await P.get(token, path);
        expect(r.status, `${who} ${path}`).toBe(403);
        expect(r.body.request_id).toBeTruthy();
      }
      expect((await P.put(token, '/api/admin/settings', { registration_open: false })).status).toBe(403);
    }
    expect(auditActions(P).filter((a) => a.tool === 'admin_access_denied').length).toBeGreaterThanOrEqual(12);
    expect(P.env.deps.settings.get().registration_open).toBe(true);
  });

  it('lets an admin who completed two-factor in', async () => {
    const token = await P.login('admin');
    expect((await P.get(token, '/api/admin/ping')).status).toBe(200);
    expect((await P.get(token, '/api/admin/dashboard')).body.kpis.users).toBeGreaterThan(3);
  });

  it('blocks students from organizer routes, but not organizers', async () => {
    const body = {
      title: 'Hack night',
      category: 'tech',
      venue_id: 1,
      starts_at: '2026-12-20T16:00:00+05:30',
      duration_minutes: 60,
      capacity: 10,
    };
    expect((await P.post(await P.login('student'), '/api/events', body)).status).toBe(403);
    expect((await P.post(await P.login('organizer'), '/api/events', body)).status).toBe(201);
  });
});

describe('organizer approval flow', () => {
  it('approves a request: role changes, in-app notification and email are sent, decision is audited', async () => {
    const student = await P.login('student');
    const sid = P.userId('student');
    const created = await P.post(student, '/api/me/role-request', { reason: 'I run the robotics club.' });
    expect(created.status).toBe(201);
    expect((await P.post(student, '/api/me/role-request', { reason: 'Second request please' })).status).toBe(
      409,
    ); // one pending

    const admin = await P.login('admin');
    const queue = await P.get(admin, '/api/admin/role-requests?status=pending');
    expect(queue.body.total).toBe(1);
    expect((await P.get(admin, '/api/admin/dashboard')).body.kpis.pending_requests).toBe(1);
    const sent = P.env.outbox.sent.length;
    const d = await P.post(admin, `/api/admin/role-requests/${created.body.request.id}/decision`, {
      decision: 'approve',
      note: 'Welcome aboard',
    });
    expect(d.status).toBe(200);
    expect(P.env.deps.repos.getUser(sid)!.role).toBe('organizer');
    expect(P.env.outbox.sent.length).toBe(sent + 1);

    const notes = await P.get(student, '/api/me/notifications');
    expect(notes.body.rows[0].kind).toBe('role_approved');
    expect(notes.body.unread).toBe(1);
    expect(auditActions(P).some((a) => a.tool === 'admin.role_request.approve')).toBe(true);
    // deciding twice is refused
    expect(
      (
        await P.post(admin, `/api/admin/role-requests/${created.body.request.id}/decision`, {
          decision: 'reject',
        })
      ).status,
    ).toBe(409);
  });

  it('rejects a request with a note and lets the student ask again later', async () => {
    const student = await P.login('student');
    const c = await P.post(student, '/api/me/role-request', { reason: 'I would like to host events.' });
    const admin = await P.login('admin');
    await P.post(admin, `/api/admin/role-requests/${c.body.request.id}/decision`, {
      decision: 'reject',
      note: 'Not yet',
    });
    expect(P.env.deps.repos.getUser(P.userId('student'))!.role).toBe('student');
    const me = await P.get(student, '/api/me/role-request');
    expect(me.body.request.status).toBe('rejected');
    expect(me.body.request.note).toBe('Not yet');
    expect(
      (await P.post(student, '/api/me/role-request', { reason: 'Trying again, with more detail.' })).status,
    ).toBe(201);
  });

  it('refuses organizers and bad reasons', async () => {
    expect(
      (await P.post(await P.login('organizer'), '/api/me/role-request', { reason: 'I am already one.' }))
        .status,
    ).toBe(400);
    expect((await P.post(await P.login('student'), '/api/me/role-request', { reason: 'short' })).status).toBe(
      400,
    );
    expect(
      (
        await P.post(await P.login('student'), '/api/me/role-request', {
          reason: 'long enough reason',
          role: 'admin',
        })
      ).status,
    ).toBe(400);
  });
});

describe('user administration', () => {
  it('suspends a user: cannot log in or refresh, sessions end, unsuspend restores', async () => {
    const admin = await P.login('admin');
    const sid = P.userId('student');
    const studentToken = await P.login('student');
    expect((await P.get(studentToken, '/api/me')).status).toBe(200);
    expect((await P.post(admin, `/api/admin/users/${sid}/suspend`)).status).toBe(200);
    expect((await P.get(studentToken, '/api/me')).status).toBe(401); // live token stops working at once
    const k = P.env.keys.find((x) => x.id === sid)!;
    const l = await (
      await import('supertest')
    )
      .default(P.app)
      .post('/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email: k.email, password: 'Blue-Mango-Train-42' });
    expect(l.status).toBe(403);
    expect(l.body.error).toBe('account_suspended');
    expect((await P.post(admin, `/api/admin/users/${sid}/unsuspend`)).status).toBe(200);
    expect(await P.login('student')).toBeTruthy();
    expect(auditActions(P).filter((a) => a.tool.startsWith('admin.user.')).length).toBe(2);
  });

  it('protects the last admin and the acting admin', async () => {
    const admin = await P.login('admin');
    const me = P.userId('admin');
    expect((await P.post(admin, `/api/admin/users/${me}/suspend`)).status).toBe(403);
    expect((await P.post(admin, `/api/admin/users/${me}/role`, { role: 'student' })).status).toBe(403);
    // A second admin exists: the first may demote them, but then the remaining one is the last admin.
    const other = P.userId('organizer');
    expect((await P.post(admin, `/api/admin/users/${other}/role`, { role: 'admin' })).status).toBe(200);
    const second = await P.login(other);
    expect((await P.post(second, `/api/admin/users/${me}/role`, { role: 'student' })).status).toBe(200); // not the last admin any more
    expect((await P.post(second, `/api/admin/users/${other}/suspend`)).status).toBe(403); // self
    expect(P.env.deps.repos.getUser(me)!.role).toBe('student');
  });

  it('cannot demote the only remaining admin (another admin tries)', async () => {
    const admin = await P.login('admin');
    const db = P.env.deps.repos.db;
    expect(db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin'").get()).toEqual({ n: 1 });
    // Make a second admin, suspend nobody: a suspended admin does not count as active.
    const other = P.userId('organizer');
    await P.post(admin, `/api/admin/users/${other}/role`, { role: 'admin' });
    await P.post(admin, `/api/admin/users/${other}/suspend`);
    const r = await P.post(admin, `/api/admin/users/${other}/role`, { role: 'student' });
    expect(r.status).toBe(200); // suspended admin may be demoted; the active admin remains
    expect(
      (await P.post(admin, `/api/admin/users/${P.userId('admin')}/role`, { role: 'student' })).status,
    ).toBe(403);
  });

  it('force-logout revokes sessions; lists are paginated, filtered and sorted on the server', async () => {
    const admin = await P.login('admin');
    const st = await P.login('student');
    await P.post(admin, `/api/admin/users/${P.userId('student')}/force-logout`);
    expect((await P.get(st, '/api/me')).status).toBe(401);
    const page = await P.get(admin, '/api/admin/users?page_size=3&sort=name&dir=asc');
    expect(page.body.rows).toHaveLength(3);
    expect(page.body.pages).toBeGreaterThan(1);
    const names = page.body.rows.map((r: { name: string }) => r.name);
    expect(names).toEqual([...names].sort((a: string, b: string) => a.localeCompare(b)));
    const f = await P.get(admin, '/api/admin/users?role=admin');
    expect(f.body.rows.every((r: { role: string }) => r.role === 'admin')).toBe(true);
    expect((await P.get(admin, '/api/admin/users?page_size=1000')).status).toBe(400);
  });
});

describe('notifications', () => {
  it('are created for cancelled events, read/unread works and only the owner can mark them', async () => {
    const org = await P.login('organizer');
    const stud = await P.login('student');
    const ev = await P.post(org, '/api/events', {
      title: 'Zebra quartet recital',
      category: 'cultural',
      venue_id: 2,
      starts_at: '2026-12-22T17:00:00+05:30',
      duration_minutes: 90,
      capacity: 5,
    });
    expect(ev.status).toBe(201);
    expect((await P.post(stud, `/api/events/${ev.body.id}/register`)).status).toBe(200);
    const sent = P.env.outbox.sent.length;
    const c = await P.post(org, `/api/events/${ev.body.id}/cancel`, { reason: 'Rain' });
    expect(c.body.notified).toBe(1);
    expect(P.env.outbox.sent.length).toBe(sent + 1);
    const list = await P.get(stud, '/api/me/notifications');
    expect(list.body.rows[0]).toMatchObject({ kind: 'event_cancelled', read_at: null });
    const id = list.body.rows[0].id;
    expect((await P.post(org, `/api/me/notifications/${id}/read`)).status).toBe(404); // someone else's
    expect((await P.post(stud, `/api/me/notifications/${id}/read`)).status).toBe(200);
    expect((await P.get(stud, '/api/me/notifications?unread=1')).body.total).toBe(0);
    // cancelled events cannot be registered for and disappear from search
    expect((await P.post(stud, `/api/events/${ev.body.id}/register`)).status).toBe(400);
    expect((await P.get(stud, '/api/events?q=Zebra%20quartet')).body.total).toBe(0);
  });
});

describe('events: edit, clash and ownership', () => {
  it('reports a venue clash with alternatives, edits own events, and refuses edits to others', async () => {
    const org = await P.login('organizer');
    const body = {
      title: 'Robotics demo',
      category: 'tech',
      venue_id: 1,
      starts_at: '2026-12-23T11:00:00+05:30',
      duration_minutes: 60,
      capacity: 20,
    };
    const a = await P.post(org, '/api/events', body);
    expect(a.status).toBe(201);
    const clash = await P.post(org, '/api/events', { ...body, title: 'Second one' });
    expect(clash.status).toBe(409);
    expect(clash.body.details.alternative_slots.length).toBeGreaterThan(0);
    const edit = await P.patch(org, `/api/events/${a.body.id}`, { capacity: 30 });
    expect(edit.body.capacity).toBe(30);
    const other = await P.login(P.userId('organizer', 1));
    expect((await P.patch(other, `/api/events/${a.body.id}`, { capacity: 5 })).status).toBe(403);
    expect((await P.post(other, `/api/events/${a.body.id}/cancel`, {})).status).toBe(403);
    expect((await P.get(other, `/api/events/${a.body.id}/attendees`)).status).toBe(403);
    const admin = await P.login('admin');
    expect((await P.patch(admin, `/api/events/${a.body.id}`, { capacity: 25 })).status).toBe(200);
  });

  it('exports attendees as CSV with formula injection neutralised', async () => {
    const org = await P.login('organizer');
    const ev = await P.post(org, '/api/events', {
      title: 'Quiz',
      category: 'tech',
      venue_id: 3,
      starts_at: '2026-12-24T14:00:00+05:30',
      duration_minutes: 60,
      capacity: 5,
    });
    P.env.deps.repos.db
      .prepare('UPDATE users SET name = \'=HYPERLINK("x")\' WHERE id = ?')
      .run(P.userId('student'));
    await P.post(await P.login('student'), `/api/events/${ev.body.id}/register`);
    const r = await P.get(org, `/api/events/${ev.body.id}/attendees.csv`);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.text).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

describe('admin data views', () => {
  it('lists events (sorted, filtered, paged), registrations and venues for the console tables', async () => {
    const admin = await P.login('admin');
    for (const url of [
      '/api/admin/events?status=all&sort=starts_at&dir=asc&page=1&page_size=15',
      '/api/admin/events?status=upcoming&sort=registered&dir=desc',
      '/api/admin/events?status=cancelled',
      '/api/admin/events?q=tech&sort=title&dir=asc',
      '/api/admin/registrations?sort=id&dir=desc&page=1&page_size=15',
      '/api/admin/venues',
      '/api/admin/role-requests?status=pending',
    ]) {
      const r = await P.get(admin, url);
      expect(r.status, url + ' ' + JSON.stringify(r.body)).toBe(200);
    }
    const asc = (await P.get(admin, '/api/admin/events?sort=starts_at&dir=asc&page_size=50')).body.rows.map(
      (e: { starts_at: string }) => e.starts_at,
    );
    expect(asc).toEqual([...asc].sort());
  });

  it('serves audit logs with filters and masks emails and phone numbers', async () => {
    const admin = await P.login('admin');
    P.env.deps.repos.insertAudit({
      ts: P.env.deps.now().toISOString(),
      userId: null,
      tool: 'x.test',
      argsJson: '{"to":"riya@campus.example.edu","p":"+919876543210"}',
      outcome: 'ok',
      requestId: 'r',
    });
    const r = await P.get(admin, '/api/admin/audit?action=x.test');
    expect(r.body.total).toBe(1);
    expect(r.body.rows[0].details).toContain('ri***@campus.example.edu');
    expect(r.body.rows[0].details).toContain('+91******3210');
    expect(r.body.rows[0].details).not.toContain('9876543210');
    const csvRes = await P.get(admin, '/api/admin/audit.csv?outcome=ok');
    expect(csvRes.headers['content-type']).toMatch(/csv/);
    expect((await P.get(admin, '/api/admin/audit?from=nope')).status).toBe(400);
  });

  it('manages venues and settings, and reports system health', async () => {
    const admin = await P.login('admin');
    const v = await P.post(admin, '/api/admin/venues', {
      name: 'Library Lawn',
      capacity: 80,
      indoor: false,
      lat: 19.03,
      lon: 73.03,
    });
    expect(v.status).toBe(201);
    expect(
      (
        await P.post(admin, '/api/admin/venues', {
          name: 'Library Lawn',
          capacity: 80,
          indoor: false,
          lat: 19.03,
          lon: 73.03,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await P.put(admin, `/api/admin/venues/${v.body.id}`, {
          name: 'Library Lawn',
          capacity: 90,
          indoor: false,
          lat: 19.03,
          lon: 73.03,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await P.put(admin, '/api/admin/venues/9999', {
          name: 'x y',
          capacity: 9,
          indoor: true,
          lat: 0,
          lon: 0,
        })
      ).status,
    ).toBe(404);
    const s = await P.put(admin, '/api/admin/settings', {
      registration_open: false,
      maintenance_banner: 'Back at 6pm',
    });
    expect(s.body.registration_open).toBe(false);
    expect((await P.get(await P.login('student'), '/api/me')).body.settings.maintenance_banner).toBe(
      'Back at 6pm',
    );
    const signup = await (
      await import('supertest')
    )
      .default(P.app)
      .post('/auth/signup')
      .set('Origin', 'http://localhost:5173')
      .send({
        name: 'New Person',
        email: 'n@campus.example.edu',
        phone: '9876543210',
        password: 'Blue-Mango-Train-42',
      });
    expect(signup.status).toBe(403);
    const h = await P.get(admin, '/api/admin/health');
    expect(h.body.checks.map((c: { name: string }) => c.name)).toEqual([
      'MCP server',
      'Database',
      'Email provider',
      'Weather API',
    ]);
    expect(h.body.version).toBeTruthy();
  });

  it('removes a registration and notifies the user', async () => {
    const admin = await P.login('admin');
    const stud = await P.login('student');
    const ev = P.env.deps.repos.searchEvents({ from: P.env.deps.now().toISOString(), limit: 1, offset: 0 })
      .rows[0]!;
    await P.post(stud, `/api/events/${ev.id}/register`);
    const regs = await P.get(admin, `/api/admin/registrations?event_id=${ev.id}`);
    expect(regs.body.total).toBeGreaterThan(0);
    const mine = regs.body.rows.find((r: { user_id: number }) => r.user_id === P.userId('student'));
    expect((await P.del(admin, `/api/admin/registrations/${mine.id}`)).status).toBe(200);
    expect(P.env.deps.repos.isRegistered(ev.id, P.userId('student'))).toBe(false);
    expect((await P.get(stud, '/api/me/notifications')).body.rows[0].kind).toBe('registration_removed');
  });
});
