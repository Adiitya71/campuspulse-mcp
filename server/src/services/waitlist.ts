import type { AppDeps } from '../context.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';

/**
 * Waitlist. A full event keeps a first-come queue (`waitlist`, ordered by id). When a seat frees up (a
 * cancellation, an admin removal, or the organizer raising capacity) `promoteWaitlist` moves people from the
 * front of the queue into `registrations` in the SAME transaction as the change that freed the seat, so a
 * seat can never be both free and promised, and two simultaneous cancellations can never promote the same
 * person twice (the queue row is deleted in the transaction that inserts the registration). Each promoted
 * student gets an in-app notification plus email/SMS (queued, with retry).
 */
export interface WaitlistState {
  event_id: number;
  position: number | null;
  size: number;
}

export function waitlistSize(deps: AppDeps, eventId: number): number {
  return (
    deps.repos.db.prepare('SELECT COUNT(*) n FROM waitlist WHERE event_id = ?').get(eventId) as { n: number }
  ).n;
}

/** 1-based place in the queue, or null when the user is not waiting. */
export function waitlistPosition(deps: AppDeps, eventId: number, userId: number): number | null {
  const me = deps.repos.db
    .prepare('SELECT id FROM waitlist WHERE event_id = ? AND user_id = ?')
    .get(eventId, userId) as { id: number } | undefined;
  if (!me) return null;
  return (
    deps.repos.db
      .prepare('SELECT COUNT(*) n FROM waitlist WHERE event_id = ? AND id <= ?')
      .get(eventId, me.id) as {
      n: number;
    }
  ).n;
}

export function myWaitlists(deps: AppDeps, userId: number) {
  const rows = deps.repos.db
    .prepare(
      `SELECT w.event_id FROM waitlist w JOIN events e ON e.id = w.event_id
       WHERE w.user_id = ? AND e.cancelled_at IS NULL AND e.ends_at >= ? ORDER BY e.starts_at`,
    )
    .all(userId, deps.now().toISOString()) as Array<{ event_id: number }>;
  return rows.map((r) => ({
    event_id: r.event_id,
    position: waitlistPosition(deps, r.event_id, userId),
    size: waitlistSize(deps, r.event_id),
  }));
}

/** Tells live viewers the new seat count / waitlist length (call after the transaction commits). */
export function publishSeats(deps: AppDeps, eventId: number): void {
  const ev = deps.repos.getEvent(eventId);
  if (!ev) return;
  deps.bus.publish({
    type: 'seats',
    event_id: eventId,
    seats_left: Math.max(0, ev.capacity - ev.registered),
    waitlist: waitlistSize(deps, eventId),
  });
  const rows = deps.repos.db
    .prepare('SELECT user_id FROM waitlist WHERE event_id = ?')
    .all(eventId) as Array<{
    user_id: number;
  }>;
  for (const r of rows)
    deps.bus.publish({
      type: 'waitlist',
      user_id: r.user_id,
      event_id: eventId,
      position: waitlistPosition(deps, eventId, r.user_id),
    });
}

/** Joins the queue of a FULL event. Idempotent. */
export function joinWaitlist(
  deps: AppDeps,
  eventId: number,
  userId: number,
): WaitlistState & { joined: boolean } {
  const { repos } = deps;
  const joined = repos.db
    .transaction((): boolean => {
      const ev = repos.getEvent(eventId);
      if (!ev) throw new NotFoundError(`Event #${eventId} does not exist.`);
      if (ev.cancelled_at) throw new ValidationError(`Event #${ev.id} was cancelled.`);
      if (ev.starts_at <= deps.now().toISOString())
        throw new ValidationError(`Event #${ev.id} has already started.`);
      if (repos.isRegistered(ev.id, userId))
        throw new ConflictError(`You are already registered for #${ev.id}.`, {
          reason: 'ALREADY_REGISTERED',
        });
      if (ev.registered < ev.capacity)
        throw new ConflictError(`Event #${ev.id} still has seats; register directly.`, {
          reason: 'SEATS_AVAILABLE',
        });
      return (
        repos.db
          .prepare('INSERT OR IGNORE INTO waitlist (event_id, user_id, created_at) VALUES (?,?,?)')
          .run(ev.id, userId, deps.now().toISOString()).changes > 0
      );
    })
    .immediate();
  publishSeats(deps, eventId);
  return {
    event_id: eventId,
    position: waitlistPosition(deps, eventId, userId),
    size: waitlistSize(deps, eventId),
    joined,
  };
}

export function leaveWaitlist(deps: AppDeps, eventId: number, userId: number): { left: boolean } {
  const left =
    deps.repos.db.prepare('DELETE FROM waitlist WHERE event_id = ? AND user_id = ?').run(eventId, userId)
      .changes > 0;
  if (left) {
    publishSeats(deps, eventId);
    deps.bus.publish({ type: 'waitlist', user_id: userId, event_id: eventId, position: null });
  }
  return { left };
}

/**
 * Fills free seats from the front of the queue. MUST be called inside the transaction that freed the seat.
 * Returns the promoted user ids (the caller publishes live updates after commit).
 */
export function promoteWaitlist(deps: AppDeps, eventId: number): number[] {
  const { repos } = deps;
  const ev = repos.getEvent(eventId);
  if (!ev || ev.cancelled_at || ev.starts_at <= deps.now().toISOString()) return [];
  let free = ev.capacity - ev.registered;
  const promoted: number[] = [];
  while (free > 0) {
    const next = repos.db
      .prepare('SELECT id, user_id FROM waitlist WHERE event_id = ? ORDER BY id LIMIT 1')
      .get(eventId) as { id: number; user_id: number } | undefined;
    if (!next) break;
    repos.db.prepare('DELETE FROM waitlist WHERE id = ?').run(next.id);
    if (repos.isRegistered(eventId, next.user_id)) continue;
    repos.insertRegistration(eventId, next.user_id, deps.now().toISOString());
    deps.notifier.enqueue(next.user_id, {
      kind: 'waitlist_promoted',
      title: `You are in: ${ev.title}`,
      body: 'A seat opened up and you were moved from the waitlist to registered.',
      link: '/app/my-events',
      email: true,
      sms: true,
    });
    promoted.push(next.user_id);
    deps.bus.publish({
      type: 'waitlist',
      user_id: next.user_id,
      event_id: eventId,
      position: null,
      promoted: true,
    });
    free--;
  }
  return promoted;
}
