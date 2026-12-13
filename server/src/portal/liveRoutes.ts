import { Router } from 'express';
import * as z from 'zod/v4';
import { verifyPassword } from '../accounts/passwords.js';
import type { AppDeps } from '../context.js';
import { ForbiddenError, NotFoundError } from '../lib/errors.js';
import { metrics } from '../lib/metrics.js';
import {
  buildIcs,
  hasFeedToken,
  myCalendarEvents,
  revokeFeedToken,
  rotateFeedToken,
} from '../services/calendar.js';
import { deleteMyAccount, exportMyData } from '../services/privacy.js';
import { recommend } from '../services/recommendations.js';
import { issueTicket, ticketQrSvg } from '../services/tickets.js';
import { joinWaitlist, leaveWaitlist, myWaitlists, waitlistSize } from '../services/waitlist.js';
import { audit, callerOf, idParam, parse, route, sendError, strict } from './http.js';
import { eventCard } from './portalRoutes.js';

/**
 * Routes for the M5 features that every signed-in user may call, all scoped to the caller's own id (taken
 * from the verified token, never from the URL or body): the waitlist, tickets with a QR code, live updates
 * over Server-Sent Events, notification preferences, recommendations with their reasons, calendar export
 * (one event, all events, and the secret-token feed), and the privacy tools (export my data, delete my account).
 */
const MAX_STREAMS_PER_USER = 5;
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM');
const Prefs = strict({
  in_app: z.boolean(),
  email: z.boolean(),
  sms: z.boolean(),
  quiet_start: HHMM.nullable(),
  quiet_end: HHMM.nullable(),
}).refine((p) => (p.quiet_start === null) === (p.quiet_end === null), 'set both quiet hours or neither');

export function liveRoutes(deps: AppDeps): Router {
  const r = Router();
  const streams = new Map<number, number>();
  const deleteTries = new Map<number, number[]>(); // wrong-password attempts at account deletion

  // ---- waitlist ----
  r.post(
    '/events/:id/waitlist',
    route((req, res) => {
      const out = joinWaitlist(deps, idParam(req), callerOf(res).userId);
      audit(deps, res, 'api.join_waitlist', { event_id: out.event_id });
      res.json(out);
    }),
  );
  r.delete(
    '/events/:id/waitlist',
    route((req, res) => {
      const out = leaveWaitlist(deps, idParam(req), callerOf(res).userId);
      audit(deps, res, 'api.leave_waitlist', { event_id: idParam(req) });
      res.json(out);
    }),
  );
  r.get('/me/waitlist', (_req, res) => void res.json({ waitlists: myWaitlists(deps, callerOf(res).userId) }));
  r.get(
    '/events/:id/waitlist-size',
    route((req, res) => void res.json({ size: waitlistSize(deps, idParam(req)) })),
  );

  // ---- tickets ----
  r.get(
    '/events/:id/ticket',
    route(async (req, res) => {
      const t = issueTicket(deps, idParam(req), callerOf(res).userId);
      res.json({ ...t, svg: await ticketQrSvg(t.token) });
    }),
  );

  // ---- notification preferences ----
  r.get('/me/notification-prefs', (_req, res) => void res.json(deps.notifier.prefs(callerOf(res).userId)));
  r.put(
    '/me/notification-prefs',
    route((req, res) => {
      const c = callerOf(res);
      const p = parse(Prefs, req.body);
      audit(deps, res, 'api.notification_prefs', { sms: p.sms, email: p.email });
      res.json(deps.notifier.setPrefs(c.userId, p));
    }),
  );

  // ---- recommendations ----
  r.get(
    '/me/recommendations',
    route(async (_req, res) => {
      const c = callerOf(res);
      const recs = await recommend(deps, c.userId, 6);
      const mine = new Set<number>();
      const items = [];
      for (const rec of recs) {
        const ev = deps.repos.getEvent(rec.event_id);
        if (ev) items.push({ ...rec, event: await eventCard(deps, ev, mine, true, c.userId) });
      }
      res.json({ recommendations: items });
    }),
  );

  // ---- calendar ----
  r.get(
    '/events/:id/ics',
    route((req, res) => {
      const ev = deps.repos.getEvent(idParam(req));
      if (!ev) throw new NotFoundError('No such event.');
      res.set({
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': `attachment; filename="event-${ev.id}.ics"`,
      });
      res.send(buildIcs(deps, [ev], ev.title));
    }),
  );
  r.get(
    '/me/calendar.ics',
    route((_req, res) => {
      res.set({
        'Content-Type': 'text/calendar; charset=utf-8',
        'Content-Disposition': 'attachment; filename="campuspulse.ics"',
      });
      res.send(buildIcs(deps, myCalendarEvents(deps, callerOf(res).userId), 'My CampusPulse events'));
    }),
  );
  r.get(
    '/me/calendar-feed',
    (_req, res) => void res.json({ active: hasFeedToken(deps, callerOf(res).userId) }),
  );
  r.post(
    '/me/calendar-feed',
    route((req, res) => {
      const token = rotateFeedToken(deps, callerOf(res).userId);
      audit(deps, res, 'api.calendar_feed_rotate', {});
      // The token is shown once. The URL points at this API; the host proxies /calendar/* to it.
      res.status(201).json({ token, path: `/calendar/${token}.ics` });
    }),
  );
  r.delete(
    '/me/calendar-feed',
    route((_req, res) => {
      revokeFeedToken(deps, callerOf(res).userId);
      res.json({ active: false });
    }),
  );

  // ---- privacy ----
  r.get(
    '/me/export',
    route((_req, res) => {
      const c = callerOf(res);
      audit(deps, res, 'api.export_my_data', {});
      res.set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="my-campuspulse-data.json"',
      });
      res.send(JSON.stringify(exportMyData(deps, c.userId), null, 2));
    }),
  );
  r.delete(
    '/me',
    route(async (req, res) => {
      const c = callerOf(res);
      const body = parse(
        strict({ password: z.string().min(1).max(200), confirm: z.literal('DELETE') }),
        req.body,
      );
      // Deleting an account needs the password again, even with a valid token (a stolen token is not enough).
      const tries = (deleteTries.get(c.userId) ?? []).filter((t) => t > Date.now() - 10 * 60_000);
      if (tries.length >= 5) throw new ForbiddenError('Too many wrong passwords. Try again in 10 minutes.');
      if (!(await verifyPassword(body.password, c.account.password_hash))) {
        deleteTries.set(c.userId, [...tries, Date.now()]);
        throw new ForbiddenError('That password is not correct.');
      }
      const out = deleteMyAccount(deps, c.userId);
      audit(deps, res, 'api.delete_account', { user_id: c.userId });
      res.json({ deleted: true, ...out });
    }),
  );

  // ---- live updates (Server-Sent Events) ----
  r.get('/stream', (req, res) => {
    const c = callerOf(res);
    if ((streams.get(c.userId) ?? 0) >= MAX_STREAMS_PER_USER)
      return sendError(res, 429, 'too_many_streams', 'Too many open live connections.');
    streams.set(c.userId, (streams.get(c.userId) ?? 0) + 1);
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    res.write('retry: 3000\n\n');
    send({ type: 'hello', unread: deps.notifier.unreadCount(c.userId) });
    metrics.inc('sse_connections_total', 'Live-update connections opened');
    const unsub = deps.bus.subscribe((e) => {
      // Seat counts are public; waitlist positions and notifications only go to their owner;
      // check-in counts only to organizers and admins.
      if (e.type === 'seats') return send(e);
      if ((e.type === 'waitlist' || e.type === 'notification') && e.user_id === c.userId) return send(e);
      if (e.type === 'checkin' && c.role !== 'student') return send(e);
    });
    const beat = setInterval(() => {
      // The access token lives 15 minutes; end the stream when the session is no longer valid.
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
      if (!token || !deps.accounts.authenticate(token, ['access'])) return res.end();
      res.write(': keep-alive\n\n');
    }, 25_000);
    req.on('close', () => {
      clearInterval(beat);
      unsub();
      streams.set(c.userId, Math.max(0, (streams.get(c.userId) ?? 1) - 1));
    });
  });

  return r;
}
