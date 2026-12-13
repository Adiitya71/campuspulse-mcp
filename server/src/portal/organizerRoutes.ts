import { Router } from 'express';
import * as z from 'zod/v4';
import type { AppDeps } from '../context.js';
import { CATEGORIES } from '../db/types.js';
import { ForbiddenError, NotFoundError } from '../lib/errors.js';
import { RULES } from '../rules.js';
import { findSlots } from '../tools/slots.js';
import { formatLocal } from '../lib/time.js';
import { cancelEventCore, createEventCore, updateEventCore } from './eventsService.js';
import { audit, callerOf, csv, idParam, parse, route, strict } from './http.js';
import { requireRole } from './guards.js';
import { eventCard } from './portalRoutes.js';
import { checkIn, checkedInCount } from '../services/tickets.js';

/**
 * Organizer and admin routes: create/edit/cancel events (shared logic in eventsService), best-slot
 * suggestions for the create form, the list of hosted events, per-event attendees with CSV export, and
 * analytics. Organizers only ever see their own events; admins see all. These checks run in the service
 * layer too, not only here.
 */
const EventBody = strict({
  title: z.string().trim().min(3).max(120),
  description: z.string().max(2000).default(''),
  category: z.enum(CATEGORIES),
  venue_id: z.int().positive(),
  starts_at: z.iso.datetime({ offset: true }),
  duration_minutes: z.int().min(RULES.minDurationMinutes).max(RULES.maxDurationMinutes),
  capacity: z.int().min(1).max(RULES.maxCapacity),
});

export function organizerRoutes(deps: AppDeps): Router {
  const r = Router();
  r.use(requireRole(deps, 'organizer', 'admin'));

  r.post(
    '/events',
    route(async (req, res) => {
      const c = callerOf(res);
      const ev = await createEventCore(deps, c.userId, parse(EventBody, req.body));
      audit(deps, res, 'api.create_event', { event_id: ev.id });
      res.status(201).json(await eventCard(deps, ev, new Set(), false));
    }),
  );
  r.patch(
    '/events/:id',
    route(async (req, res) => {
      const c = callerOf(res);
      const patch = parse(EventBody.partial(), req.body);
      const ev = await updateEventCore(deps, { userId: c.userId, role: c.role }, idParam(req), patch);
      audit(deps, res, 'api.update_event', { event_id: ev.id, fields: Object.keys(patch) });
      res.json(await eventCard(deps, ev, new Set(), false));
    }),
  );
  r.post(
    '/events/:id/cancel',
    route(async (req, res) => {
      const c = callerOf(res);
      const { reason } = parse(strict({ reason: z.string().trim().max(300).default('') }), req.body);
      const id = idParam(req);
      const notified = await cancelEventCore(deps, { userId: c.userId, role: c.role }, id, reason);
      audit(deps, res, 'api.cancel_event', { event_id: id, notified });
      res.json({ ok: true, notified });
    }),
  );

  r.post(
    '/suggest-slots',
    route(async (req, res) => {
      const b = parse(
        strict({
          venue_id: z.int().positive(),
          duration_minutes: z.int().min(RULES.minDurationMinutes).max(RULES.maxDurationMinutes),
          date_from: z.iso.date(),
          date_to: z.iso.date(),
        }),
        req.body,
      );
      const venue = deps.repos.getVenue(b.venue_id);
      if (!venue) throw new NotFoundError('No such venue.');
      const tz = deps.config.campus.timezone;
      const out = await findSlots(deps, {
        venue,
        dateFrom: b.date_from,
        dateTo: b.date_to,
        durationMinutes: b.duration_minutes,
        limit: 5,
      });
      res.json({
        slots: out.slots.map((s) => ({ ...s, local_time: formatLocal(s.starts_at, tz) })),
        weather_available: out.weather_available,
        weather_note: out.weather_note ?? null,
        outdoor: venue.indoor === 0,
      });
    }),
  );

  r.get(
    '/organizer/events',
    route(async (_req, res) => {
      const c = callerOf(res);
      const { rows } = deps.repos.searchEvents({
        organizerId: c.role === 'admin' ? undefined : c.userId,
        includeCancelled: true,
        limit: 200,
        offset: 0,
      });
      res.json({ events: await Promise.all(rows.map((e) => eventCard(deps, e, new Set(), false))) });
    }),
  );

  const attendeesOf = (id: number, c: { userId: number; role: string }) => {
    const ev = deps.repos.getEvent(id);
    if (!ev) throw new NotFoundError(`Event #${id} does not exist.`);
    if (c.role !== 'admin' && ev.organizer_id !== c.userId)
      throw new ForbiddenError('You can only see attendees of your own events.');
    const rows = deps.repos.db
      .prepare(
        `SELECT u.id, u.name, u.email, r.created_at FROM registrations r JOIN users u ON u.id = r.user_id WHERE r.event_id = ? ORDER BY r.created_at, r.id`,
      )
      .all(id) as Array<{ id: number; name: string; email: string; created_at: string }>;
    return { ev, rows };
  };
  // ---- check-in (scan the ticket QR, or enter the attendee by hand) ----
  r.post(
    '/events/:id/check-in',
    route((req, res) => {
      const c = callerOf(res);
      const body = parse(
        strict({ token: z.string().max(300).optional(), user_id: z.int().positive().optional() }),
        req.body,
      );
      const out = checkIn(deps, c, {
        ...(body.token ? { token: body.token } : { user_id: body.user_id }),
        event_id: idParam(req),
      });
      audit(deps, res, 'api.check_in', { event_id: out.event_id, user_id: out.user_id });
      res.json(out);
    }),
  );
  r.get(
    '/events/:id/check-in',
    route((req, res) => {
      const { ev, rows } = attendeesOf(idParam(req), callerOf(res));
      const done = new Set(
        (
          deps.repos.db.prepare('SELECT user_id FROM checkins WHERE event_id = ?').all(ev.id) as Array<{
            user_id: number;
          }>
        ).map((x) => x.user_id),
      );
      res.json({
        event: { id: ev.id, title: ev.title, starts_at: ev.starts_at, ends_at: ev.ends_at },
        checked_in: checkedInCount(deps, ev.id),
        attendees: rows.map((a) => ({ id: a.id, name: a.name, checked_in: done.has(a.id) })),
      });
    }),
  );

  r.get(
    '/events/:id/attendees',
    route((req, res) => {
      const { ev, rows } = attendeesOf(idParam(req), callerOf(res));
      res.json({ event: { id: ev.id, title: ev.title, capacity: ev.capacity }, attendees: rows });
    }),
  );
  r.get(
    '/events/:id/attendees.csv',
    route((req, res) => {
      const { ev, rows } = attendeesOf(idParam(req), callerOf(res));
      audit(deps, res, 'api.export_attendees', { event_id: ev.id, rows: rows.length });
      res
        .type('text/csv; charset=utf-8')
        .set('Content-Disposition', `attachment; filename="attendees-event-${ev.id}.csv"`)
        .send(
          csv(
            ['name', 'email', 'registered_at'],
            rows.map((a) => [a.name, a.email, a.created_at]),
          ),
        );
    }),
  );

  r.get(
    '/organizer/analytics',
    route((_req, res) => {
      const c = callerOf(res);
      const events = deps.repos.analytics({ organizerId: c.role === 'admin' ? undefined : c.userId });
      const upcoming = events.filter((e) => e.ends_at >= deps.now().toISOString());
      const seats = events.reduce((n, e) => n + e.capacity, 0);
      const regs = events.reduce((n, e) => n + e.registered, 0);
      res.json({
        events: events.length,
        upcoming: upcoming.length,
        registrations: regs,
        fill_rate: seats ? Math.round((regs / seats) * 100) : 0,
        per_event: events
          .map((e) => ({
            id: e.id,
            title: e.title,
            registered: e.registered,
            capacity: e.capacity,
            starts_at: e.starts_at,
          }))
          .sort((a, b) => b.registered - a.registered)
          .slice(0, 10),
      });
    }),
  );
  return r;
}
