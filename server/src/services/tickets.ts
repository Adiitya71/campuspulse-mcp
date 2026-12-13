import { createHmac, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';
import type { AppDeps } from '../context.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/**
 * Tickets and check-in. A ticket is `v1.<payload>.<signature>`: the payload is `event:user:expiry` and the
 * signature is an HMAC-SHA256 under a key derived from the server secret (domain-separated, so it can never
 * be confused with a JWT or an OTP). It cannot be forged or edited, and it expires when the event ends. The
 * QR code is just this string. Scanning is checked server-side: signature, expiry, the registration still
 * exists, the event is not cancelled, the scanner owns the event (or is an admin), and the (event, user)
 * check-in row is inserted once: the second scan hits the primary key and is rejected as a duplicate.
 */
const EARLY_MS = 2 * 3600_000; // doors open two hours before the start

const key = (deps: AppDeps) =>
  createHmac('sha256', deps.config.auth.secret).update('campuspulse:ticket:v1').digest();
const b64 = (s: string) => Buffer.from(s).toString('base64url');
const sign = (deps: AppDeps, body: string) =>
  createHmac('sha256', key(deps)).update(body).digest('base64url');

export function issueTicket(
  deps: AppDeps,
  eventId: number,
  userId: number,
): { token: string; expires_at: string } {
  const ev = deps.repos.getEvent(eventId);
  if (!ev) throw new NotFoundError(`Event #${eventId} does not exist.`);
  if (ev.cancelled_at) throw new ValidationError('This event was cancelled.');
  if (!deps.repos.isRegistered(eventId, userId))
    throw new ForbiddenError('Only registered students get a ticket.');
  const exp = Math.floor(Date.parse(ev.ends_at) / 1000);
  const body = b64(`${eventId}:${userId}:${exp}`);
  return { token: `v1.${body}.${sign(deps, body)}`, expires_at: ev.ends_at };
}

export async function ticketQrSvg(token: string): Promise<string> {
  return QRCode.toString(token, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', width: 240 });
}

export type TicketCheck =
  | { ok: true; event_id: number; user_id: number }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' };

export function verifyTicket(deps: AppDeps, token: string, nowMs = deps.now().getTime()): TicketCheck {
  const m = /^v1\.([A-Za-z0-9_-]{8,200})\.([A-Za-z0-9_-]{20,64})$/.exec(token.trim());
  if (!m) return { ok: false, reason: 'malformed' };
  const [, body, sig] = m as unknown as [string, string, string];
  const want = Buffer.from(sign(deps, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got))
    return { ok: false, reason: 'bad_signature' };
  const parts = Buffer.from(body, 'base64url').toString().split(':').map(Number);
  const [event_id, user_id, exp] = parts as [number, number, number];
  if (![event_id, user_id, exp].every(Number.isInteger)) return { ok: false, reason: 'malformed' };
  if (nowMs / 1000 > exp) return { ok: false, reason: 'expired' };
  return { ok: true, event_id, user_id };
}

export interface CheckInResult {
  status: 'checked_in';
  event_id: number;
  user_id: number;
  attendee: string;
  checked_in: number;
  registered: number;
}

/** Validates a scanned ticket (or the student id for manual entry) and records the check-in once. */
export function checkIn(
  deps: AppDeps,
  scanner: { userId: number; role: string },
  input: { token?: string; event_id?: number; user_id?: number },
): CheckInResult {
  let eventId: number;
  let userId: number;
  if (input.token) {
    const t = verifyTicket(deps, input.token);
    if (!t.ok) throw new ValidationError(`Invalid ticket (${t.reason.replace('_', ' ')}).`);
    ({ event_id: eventId, user_id: userId } = t);
    if (input.event_id && input.event_id !== eventId)
      throw new ValidationError('This ticket is for a different event.');
  } else if (input.event_id && input.user_id) {
    // Manual entry: the organizer looks the student up by id when the camera is not available.
    ({ event_id: eventId, user_id: userId } = { event_id: input.event_id, user_id: input.user_id });
  } else throw new ValidationError('Give a ticket token, or an event_id and user_id for manual entry.');

  const { repos } = deps;
  const ev = repos.getEvent(eventId);
  if (!ev) throw new NotFoundError(`Event #${eventId} does not exist.`);
  if (scanner.role !== 'admin' && ev.organizer_id !== scanner.userId)
    throw new ForbiddenError('You can only check people in to events you organize.');
  if (ev.cancelled_at) throw new ValidationError('This event was cancelled.');
  const now = deps.now().getTime();
  if (now < Date.parse(ev.starts_at) - EARLY_MS) throw new ValidationError('Check-in has not opened yet.');
  if (now > Date.parse(ev.ends_at)) throw new ValidationError('This event has ended.');
  const att = repos.attendees(eventId).find((a) => a.id === userId);
  if (!att) throw new ValidationError('That person is not registered for this event.');

  const inserted = repos.db
    .prepare('INSERT OR IGNORE INTO checkins (event_id, user_id, checked_at, by_user_id) VALUES (?,?,?,?)')
    .run(eventId, userId, deps.now().toISOString(), scanner.userId).changes;
  if (!inserted) {
    logger.info('duplicate check-in rejected', { eventId });
    throw new ConflictError(`${att.name} is already checked in.`, { reason: 'ALREADY_CHECKED_IN' });
  }
  const checked = checkedInCount(deps, eventId);
  deps.bus.publish({ type: 'checkin', event_id: eventId, checked_in: checked });
  return {
    status: 'checked_in',
    event_id: eventId,
    user_id: userId,
    attendee: att.name,
    checked_in: checked,
    registered: ev.registered,
  };
}

export function checkedInCount(deps: AppDeps, eventId: number): number {
  return (
    deps.repos.db.prepare('SELECT COUNT(*) n FROM checkins WHERE event_id = ?').get(eventId) as { n: number }
  ).n;
}
