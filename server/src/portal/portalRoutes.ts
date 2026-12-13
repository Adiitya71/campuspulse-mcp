import { Router } from 'express';
import * as z from 'zod/v4';
import type { AppDeps } from '../context.js';
import type { EventView } from '../db/types.js';
import { CATEGORIES } from '../db/types.js';
import { ValidationError } from '../lib/errors.js';
import { sanitizeText } from '../lib/text.js';
import { cancelUserRegistration } from '../tools/cancelRegistration.js';
import { registerUserForEvent } from '../tools/registerForEvent.js';
import { waitlistPosition, waitlistSize } from '../services/waitlist.js';
import { audit, callerOf, idParam, pageBody, parse, pageQuery, route, strict } from './http.js';

/**
 * Routes every signed-in user (student, organizer, admin) may call: browse and search events with a weather
 * badge, register and cancel, "my events", notifications, and the organizer-access request. Everything is
 * scoped to the caller's own id taken from the verified token; no route accepts a user id, so one user can
 * never read or change another user's registrations or notifications (IDOR is impossible by construction).
 */
const EventQuery = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.enum(CATEGORIES).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  upcoming: z.enum(['0', '1']).default('1'),
});

/** The JSON shape the portal uses for one event (a superset of the tool output). */
export async function eventCard(
  deps: AppDeps,
  e: EventView,
  mine: Set<number>,
  withWeather: boolean,
  userId?: number,
) {
  const weather =
    withWeather && e.outdoor === 1
      ? await deps.weather.forEvent(e.venue_lat, e.venue_lon, e.starts_at)
      : undefined;
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    category: e.category,
    venue: { id: e.venue_id, name: e.venue_name },
    starts_at: e.starts_at,
    ends_at: e.ends_at,
    capacity: e.capacity,
    registered: e.registered,
    seats_left: Math.max(0, e.capacity - e.registered),
    outdoor: e.outdoor === 1,
    organizer: { id: e.organizer_id, name: e.organizer_name },
    cancelled: !!e.cancelled_at,
    registered_by_me: mine.has(e.id),
    version: e.version,
    waitlist_size: waitlistSize(deps, e.id),
    my_waitlist_position: userId ? waitlistPosition(deps, e.id, userId) : null,
    ...(weather ? { weather } : {}),
  };
}
const myEventIds = (deps: AppDeps, userId: number) =>
  new Set(deps.repos.userRegistrations(userId).map((e) => e.id));

export function portalRoutes(deps: AppDeps): Router {
  const r = Router();

  r.get(
    '/me',
    route((_req, res) => {
      const c = callerOf(res);
      const s = deps.settings.get();
      res.json({
        user: { id: c.userId, name: c.name, role: c.role, two_factor: c.mfa },
        timezone: deps.config.campus.timezone,
        unread: deps.notifier.unreadCount(c.userId),
        settings: { maintenance_banner: s.maintenance_banner, phone_verification: s.phone_verification },
        role_request: deps.roleRequests.latestFor(c.userId) ?? null,
      });
    }),
  );

  // ---- events ----
  r.get(
    '/events',
    route(async (req, res) => {
      const f = parse(EventQuery, req.query);
      const p = pageQuery(req, [], 'starts_at');
      const now = deps.now().toISOString();
      const { rows, total } = deps.repos.searchEvents({
        text: f.q,
        category: f.category,
        from: f.from ? `${f.from}T00:00:00.000Z` : f.upcoming === '1' ? now : undefined,
        to: f.to ? `${f.to}T23:59:59.999Z` : undefined,
        limit: p.pageSize,
        offset: p.offset,
      });
      const mine = myEventIds(deps, callerOf(res).userId);
      const cards = await Promise.all(rows.map((e) => eventCard(deps, e, mine, true, callerOf(res).userId)));
      res.json({ ...pageBody(cards, total, p.page, p.pageSize), timezone: deps.config.campus.timezone });
    }),
  );
  r.get(
    '/events/:id',
    route(async (req, res) => {
      const e = deps.repos.getEvent(idParam(req));
      if (!e) return void res.status(404).json({ error: 'not_found', message: 'No such event.' });
      res.json(await eventCard(deps, e, myEventIds(deps, callerOf(res).userId), true, callerOf(res).userId));
    }),
  );
  r.get('/venues', (_req, res) => {
    res.json({
      venues: deps.repos
        .listVenues()
        .map((v) => ({ id: v.id, name: v.name, capacity: v.capacity, outdoor: v.indoor === 0 })),
    });
  });

  r.post(
    '/events/:id/register',
    route((req, res) => {
      const c = callerOf(res);
      const out = registerUserForEvent(deps, idParam(req), c.userId);
      audit(deps, res, 'api.register', { event_id: out.event_id, status: out.status });
      res.json(out);
    }),
  );
  r.delete(
    '/events/:id/registration',
    route((req, res) => {
      const out = cancelUserRegistration(deps, idParam(req), callerOf(res).userId);
      audit(deps, res, 'api.cancel_registration', { event_id: out.event_id, status: out.status });
      res.json(out);
    }),
  );

  r.get(
    '/me/registrations',
    route(async (_req, res) => {
      const c = callerOf(res);
      const now = deps.now().toISOString();
      const all = deps.repos.userRegistrations(c.userId);
      const mine = new Set(all.map((e) => e.id));
      const cards = await Promise.all(all.map((e) => eventCard(deps, e, mine, e.ends_at >= now, c.userId)));
      res.json({
        upcoming: cards.filter((e) => e.ends_at >= now && !e.cancelled),
        past: cards.filter((e) => e.ends_at < now || e.cancelled).reverse(),
      });
    }),
  );

  // ---- notifications ----
  r.get(
    '/me/notifications',
    route((req, res) => {
      const c = callerOf(res);
      const p = pageQuery(req, [], 'id');
      const unreadOnly = req.query.unread === '1';
      const { rows, total } = deps.notifier.list(c.userId, {
        unreadOnly,
        limit: p.pageSize,
        offset: p.offset,
      });
      res.json({ ...pageBody(rows, total, p.page, p.pageSize), unread: deps.notifier.unreadCount(c.userId) });
    }),
  );
  r.post(
    '/me/notifications/read-all',
    route((_req, res) => void res.json({ updated: deps.notifier.markAllRead(callerOf(res).userId) })),
  );
  r.post(
    '/me/notifications/:id/read',
    route((req, res) => {
      const ok = deps.notifier.markRead(callerOf(res).userId, idParam(req));
      if (!ok) return void res.status(404).json({ error: 'not_found', message: 'No such notification.' });
      res.json({ ok: true });
    }),
  );

  // ---- organizer access ----
  r.get(
    '/me/role-request',
    route(
      (_req, res) => void res.json({ request: deps.roleRequests.latestFor(callerOf(res).userId) ?? null }),
    ),
  );
  r.post(
    '/me/role-request',
    route((req, res) => {
      const { reason } = parse(strict({ reason: z.string().trim().min(10).max(500) }), req.body);
      const clean = sanitizeText(reason);
      if (clean.length < 10) throw new ValidationError('Please explain in at least 10 characters.');
      const row = deps.roleRequests.create(callerOf(res).userId, clean);
      audit(deps, res, 'role_request.create', { request_id: row.id });
      res.status(201).json({ request: row });
    }),
  );
  return r;
}
