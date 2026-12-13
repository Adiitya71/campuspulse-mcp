import { Router } from 'express';
import * as z from 'zod/v4';
import type { AppDeps } from '../context.js';
import { CATEGORIES, ROLES } from '../db/types.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { sanitizeText } from '../lib/text.js';
import { cancelUserRegistration } from '../tools/cancelRegistration.js';
import { metrics } from '../lib/metrics.js';
import { auditPage, dashboard, health } from './adminData.js';
import {
  forceLogout,
  listUsers,
  resendVerification,
  setRole,
  setSuspended,
  USER_SORTS,
  userDetail,
} from './adminUsers.js';
import { requireAdmin } from './guards.js';
import { audit, callerOf, csv, idParam, pageBody, pageQuery, parse, route, strict } from './http.js';
import { eventCard } from './portalRoutes.js';

/**
 * The admin API, mounted at /api/admin. Every route sits behind requireAdmin (role admin AND a session
 * that completed two-factor), is validated with zod, and writes an audit row named admin.<thing>.<verb>.
 * Lists are paginated and sorted on the server. Bearer tokens (not cookies) authenticate these calls, so
 * a cross-site form post cannot act as the admin; the Origin allow-list in app.ts is a second layer.
 */
const VenueBody = strict({
  name: z.string().trim().min(2).max(80),
  capacity: z.int().min(1).max(10_000),
  indoor: z.boolean(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => '\\' + c)}%`;

export function adminRoutes(deps: AppDeps): Router {
  const r = Router();
  r.use(requireAdmin(deps));
  const A = (res: Parameters<typeof callerOf>[0]) => callerOf(res);

  r.get('/ping', (_req, res) => void res.json({ ok: true, user: { id: A(res).userId, name: A(res).name } }));
  r.get(
    '/dashboard',
    route((_req, res) => void res.json(dashboard(deps))),
  );
  r.get(
    '/metrics',
    route((_req, res) => {
      const m = metrics.snapshot();
      res.json({ ...m, outbox: deps.notifier.outbox.stats(), live_connections: deps.bus.size });
    }),
  );
  r.get(
    '/health',
    route(async (_req, res) => void res.json(await health(deps))),
  );

  // ---- users ----
  r.get(
    '/users',
    route((req, res) => {
      const q = parse(
        z.object({
          q: z.string().trim().max(100).optional(),
          role: z.enum(ROLES).optional(),
          status: z.enum(['active', 'suspended']).optional(),
        }),
        req.query,
      );
      const p = pageQuery(req, USER_SORTS, 'id');
      const { rows, total } = listUsers(deps, q, {
        sort: p.sort,
        dir: p.dir,
        limit: p.pageSize,
        offset: p.offset,
      });
      res.json(pageBody(rows, total, p.page, p.pageSize));
    }),
  );
  r.get(
    '/users/:id',
    route((req, res) => void res.json(userDetail(deps, idParam(req)))),
  );
  r.post(
    '/users/:id/suspend',
    route((req, res) => {
      const id = idParam(req);
      setSuspended(deps, A(res).userId, id, true);
      audit(deps, res, 'admin.user.suspend', { user_id: id });
      res.json({ ok: true });
    }),
  );
  r.post(
    '/users/:id/unsuspend',
    route((req, res) => {
      const id = idParam(req);
      setSuspended(deps, A(res).userId, id, false);
      audit(deps, res, 'admin.user.unsuspend', { user_id: id });
      res.json({ ok: true });
    }),
  );
  r.post(
    '/users/:id/role',
    route((req, res) => {
      const id = idParam(req);
      const { role } = parse(strict({ role: z.enum(ROLES) }), req.body);
      const from = setRole(deps, A(res).userId, id, role);
      audit(deps, res, 'admin.user.role', { user_id: id, from, to: role });
      res.json({ ok: true, role });
    }),
  );
  r.post(
    '/users/:id/force-logout',
    route((req, res) => {
      const id = idParam(req);
      forceLogout(deps, id);
      audit(deps, res, 'admin.user.force_logout', { user_id: id });
      res.json({ ok: true });
    }),
  );
  r.post(
    '/users/:id/resend-verification',
    route(async (req, res) => {
      const id = idParam(req);
      const sent = await resendVerification(deps, id);
      audit(deps, res, 'admin.user.resend_verification', { user_id: id, sent });
      res.json({ ok: true, sent });
    }),
  );

  // ---- organizer requests ----
  r.get(
    '/role-requests',
    route((req, res) => {
      const f = parse(
        z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() }),
        req.query,
      );
      const p = pageQuery(req, ['id'], 'id');
      const { rows, total } = deps.roleRequests.list({
        status: f.status,
        limit: p.pageSize,
        offset: p.offset,
      });
      res.json(pageBody(rows, total, p.page, p.pageSize));
    }),
  );
  r.post(
    '/role-requests/:id/decision',
    route(async (req, res) => {
      const id = idParam(req);
      const b = parse(
        strict({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(300).default('') }),
        req.body,
      );
      const row = await deps.roleRequests.decide(
        id,
        A(res).userId,
        b.decision === 'approve',
        sanitizeText(b.note),
      );
      audit(deps, res, `admin.role_request.${b.decision}`, { request_id: id, user_id: row.user_id });
      res.json({ request: row });
    }),
  );

  // ---- events and registrations ----
  r.get(
    '/events',
    route(async (req, res) => {
      const f = parse(
        z.object({
          q: z.string().trim().max(100).optional(),
          category: z.enum(CATEGORIES).optional(),
          status: z.enum(['upcoming', 'past', 'cancelled', 'all']).default('all'),
        }),
        req.query,
      );
      const p = pageQuery(req, ['starts_at', 'title', 'registered', 'capacity', 'category'], 'starts_at');
      const now = deps.now().toISOString();
      const { rows, total } = deps.repos.searchEvents({
        text: f.q,
        category: f.category,
        from: f.status === 'upcoming' ? now : undefined,
        to: f.status === 'past' ? now : undefined,
        includeCancelled: f.status === 'cancelled' || f.status === 'all',
        onlyCancelled: f.status === 'cancelled',
        order: { col: p.sort as 'starts_at', dir: req.query.dir === 'desc' ? 'desc' : 'asc' },
        limit: p.pageSize,
        offset: p.offset,
      });
      res.json(
        pageBody(
          await Promise.all(rows.map((e) => eventCard(deps, e, new Set(), false))),
          total,
          p.page,
          p.pageSize,
        ),
      );
    }),
  );

  r.get(
    '/registrations',
    route((req, res) => {
      const f = parse(
        z.object({
          q: z.string().trim().max(100).optional(),
          event_id: z.coerce.number().int().positive().optional(),
        }),
        req.query,
      );
      const p = pageQuery(req, ['id', 'created'], 'id');
      const where: string[] = [];
      const params: unknown[] = [];
      if (f.q) {
        where.push(`(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR e.title LIKE ? ESCAPE '\\')`);
        params.push(like(f.q), like(f.q), like(f.q));
      }
      if (f.event_id) {
        where.push('r.event_id = ?');
        params.push(f.event_id);
      }
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const from = 'FROM registrations r JOIN users u ON u.id = r.user_id JOIN events e ON e.id = r.event_id';
      const db = deps.repos.db;
      const total = (db.prepare(`SELECT COUNT(*) n ${from} ${w}`).get(...params) as { n: number }).n;
      const col = p.sort === 'created' ? 'r.created_at' : 'r.id';
      const rows = db
        .prepare(
          `SELECT r.id, r.event_id, e.title AS event_title, e.starts_at, e.cancelled_at, r.user_id, u.name AS user_name, u.email AS user_email, r.created_at
           ${from} ${w} ORDER BY ${col} ${p.dir === 'asc' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`,
        )
        .all(...params, p.pageSize, p.offset);
      res.json(pageBody(rows, total, p.page, p.pageSize));
    }),
  );
  r.delete(
    '/registrations/:id',
    route(async (req, res) => {
      const id = idParam(req);
      const row = deps.repos.db
        .prepare('SELECT event_id, user_id FROM registrations WHERE id = ?')
        .get(id) as { event_id: number; user_id: number } | undefined;
      if (!row) throw new NotFoundError('No such registration.');
      const out = cancelUserRegistration(deps, row.event_id, row.user_id);
      await deps.notifier.notify(row.user_id, {
        kind: 'registration_removed',
        title: `Your registration for “${out.event_title}” was removed`,
        body: 'An administrator removed your registration.',
        link: '/app/my-events',
        email: true,
      });
      audit(deps, res, 'admin.registration.remove', {
        registration_id: id,
        event_id: row.event_id,
        user_id: row.user_id,
      });
      res.json({ ok: true });
    }),
  );

  // ---- venues ----
  r.get(
    '/venues',
    route((_req, res) => {
      const rows = deps.repos.db
        .prepare(
          `SELECT v.id, v.name, v.capacity, v.indoor, v.lat, v.lon, (SELECT COUNT(*) FROM events e WHERE e.venue_id = v.id AND e.cancelled_at IS NULL) AS events
           FROM venues v ORDER BY v.name`,
        )
        .all() as Array<{ indoor: number }>;
      res.json({ venues: rows.map((v) => ({ ...v, indoor: v.indoor === 1 })) });
    }),
  );
  r.post(
    '/venues',
    route((req, res) => {
      const b = parse(VenueBody, req.body);
      try {
        const id = deps.repos.insertVenue({
          name: sanitizeText(b.name),
          capacity: b.capacity,
          indoor: b.indoor ? 1 : 0,
          lat: b.lat,
          lon: b.lon,
        });
        audit(deps, res, 'admin.venue.create', { venue_id: id });
        res.status(201).json({ id });
      } catch (e) {
        if (String(e).includes('UNIQUE')) throw new ConflictError('A venue with that name already exists.');
        throw e;
      }
    }),
  );
  r.put(
    '/venues/:id',
    route((req, res) => {
      const id = idParam(req);
      const b = parse(VenueBody, req.body);
      if (!deps.repos.getVenue(id)) throw new NotFoundError('No such venue.');
      const biggest = (
        deps.repos.db
          .prepare(
            'SELECT COALESCE(MAX(capacity),0) m FROM events WHERE venue_id = ? AND cancelled_at IS NULL AND ends_at >= ?',
          )
          .get(id, deps.now().toISOString()) as { m: number }
      ).m;
      if (b.capacity < biggest)
        throw new ValidationError(
          `An upcoming event here already has ${biggest} seats; capacity cannot go below that.`,
        );
      try {
        deps.repos.db
          .prepare('UPDATE venues SET name=?, capacity=?, indoor=?, lat=?, lon=? WHERE id=?')
          .run(sanitizeText(b.name), b.capacity, b.indoor ? 1 : 0, b.lat, b.lon, id);
      } catch (e) {
        if (String(e).includes('UNIQUE')) throw new ConflictError('A venue with that name already exists.');
        throw e;
      }
      audit(deps, res, 'admin.venue.update', { venue_id: id });
      res.json({ ok: true });
    }),
  );

  // ---- audit log ----
  const auditFilter = z.object({
    user: z.string().trim().max(100).optional(),
    action: z.string().trim().max(100).optional(),
    outcome: z.string().trim().max(60).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  });
  r.get(
    '/audit',
    route((req, res) => {
      const f = parse(auditFilter, req.query);
      const p = pageQuery(req, ['id'], 'id');
      const out = auditPage(deps, { ...f, sortDir: p.dir }, p.pageSize, p.offset);
      res.json(pageBody(out.rows, out.total, p.page, p.pageSize));
    }),
  );
  r.get(
    '/audit.csv',
    route((req, res) => {
      const f = parse(auditFilter, req.query);
      const out = auditPage(deps, f, 5000, 0);
      audit(deps, res, 'admin.audit.export', { ...f, rows: out.rows.length });
      res
        .type('text/csv; charset=utf-8')
        .set('Content-Disposition', 'attachment; filename="audit-log.csv"')
        .send(
          csv(
            ['id', 'time', 'user', 'action', 'outcome', 'details', 'request_id'],
            out.rows.map((x) => [
              x.id,
              x.ts,
              x.user_name ?? '',
              x.action,
              x.outcome,
              x.details,
              x.request_id,
            ]),
          ),
        );
    }),
  );

  // ---- settings ----
  r.get('/settings', (_req, res) => void res.json(deps.settings.get()));
  r.put(
    '/settings',
    route((req, res) => {
      const b = parse(
        strict({
          phone_verification: z.enum(['off', 'optional', 'required']).optional(),
          registration_open: z.boolean().optional(),
          maintenance_banner: z.string().trim().max(200).optional(),
        }),
        req.body,
      );
      const next = deps.settings.update({
        ...b,
        ...(b.maintenance_banner !== undefined
          ? { maintenance_banner: sanitizeText(b.maintenance_banner) }
          : {}),
      });
      audit(deps, res, 'admin.settings.update', b);
      res.json(next);
    }),
  );
  return r;
}
