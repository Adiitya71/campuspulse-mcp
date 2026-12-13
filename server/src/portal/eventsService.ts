import { promoteWaitlist, publishSeats } from '../services/waitlist.js';
import type { AppDeps } from '../context.js';
import type { Category, EventRow, EventView, Role } from '../db/types.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { sanitizeText } from '../lib/text.js';
import { addDays, formatLocal, localDate, localHour, toIso } from '../lib/time.js';
import { RULES } from '../rules.js';
import { findSlots } from '../tools/slots.js';

/**
 * Create, edit and cancel events, written once and used by the create_event tool, the organizer form
 * (POST /api/events), the admin console and the chat. Every rule lives here: future start inside the booking
 * window, allowed hours, capacity within the venue, no venue double-booking (a clash returns weather-ranked
 * alternative slots and free venues), organizers touch only their own events, and cancelling or changing an
 * event notifies everybody who registered.
 */
export interface EventInput {
  title: string;
  description: string;
  category: Category;
  venue_id: number;
  starts_at: string;
  duration_minutes: number;
  capacity: number;
}
export interface Actor {
  userId: number;
  role: Role;
}

function checkTiming(deps: AppDeps, startsAt: string, endsAt: string): void {
  const tz = deps.config.campus.timezone;
  const now = deps.now();
  if (startsAt <= now.toISOString()) throw new ValidationError('starts_at is in the past.');
  if (startsAt > new Date(now.getTime() + RULES.bookingWindowDays * 86_400_000).toISOString())
    throw new ValidationError(`Events can be booked at most ${RULES.bookingWindowDays} days ahead.`);
  const sameDay = localDate(startsAt, tz) === localDate(endsAt, tz);
  if (
    localHour(startsAt, tz) < RULES.earliestStartHour ||
    !sameDay ||
    localHour(endsAt, tz) > RULES.latestEndHour
  )
    throw new ValidationError(
      `Events must run between ${RULES.earliestStartHour}:00 and ${RULES.latestEndHour}:00 campus time on one day.`,
    );
}

/** Builds the CONFLICT error with alternatives (same venue, ranked by weather; and other free venues). */
async function clashError(
  deps: AppDeps,
  venue: { id: number; name: string },
  clashes: EventRow[],
  a: { title: string; startsAt: string; endsAt: string; capacity: number; duration: number },
): Promise<ConflictError> {
  const tz = deps.config.campus.timezone;
  const day = localDate(a.startsAt, tz);
  const v = deps.repos.getVenue(venue.id)!;
  const alt = await findSlots(deps, {
    venue: v,
    dateFrom: day,
    dateTo: addDays(day, 3),
    durationMinutes: a.duration,
    limit: 3,
  });
  const alternative_venues = deps.repos
    .listVenues()
    .filter((x) => x.id !== venue.id && x.capacity >= a.capacity)
    .filter((x) => deps.repos.findVenueConflicts(x.id, a.startsAt, a.endsAt).length === 0)
    .slice(0, 3)
    .map((x) => ({ id: x.id, name: x.name, outdoor: x.indoor === 0, capacity: x.capacity }));
  return new ConflictError(
    `${venue.name} is already booked at that time by ${clashes.map((c) => `#${c.id} ${JSON.stringify(c.title)}`).join(', ')}. Alternatives: ${
      alt.slots.map((s) => formatLocal(s.starts_at, tz)).join('; ') || 'none at this venue'
    }${alternative_venues.length ? `; free venues at that time: ${alternative_venues.map((x) => x.name).join(', ')}` : ''}.`,
    {
      timezone: tz,
      requested: {
        title: a.title,
        venue: { id: venue.id, name: venue.name },
        starts_at: a.startsAt,
        ends_at: a.endsAt,
      },
      conflicts: clashes.map((c) => ({
        id: c.id,
        title: c.title,
        starts_at: c.starts_at,
        ends_at: c.ends_at,
      })),
      alternative_slots: alt.slots.map((s) => ({
        starts_at: s.starts_at,
        ends_at: s.ends_at,
        local_time: formatLocal(s.starts_at, tz),
        score: s.score,
      })),
      alternative_venues,
    },
  );
}

function resolveVenue(deps: AppDeps, id: number) {
  const venue = deps.repos.getVenue(id);
  if (!venue) throw new NotFoundError(`Venue #${id} does not exist. Read campus://venues for the list.`);
  return venue;
}

export async function createEventCore(
  deps: AppDeps,
  organizerId: number,
  args: EventInput,
): Promise<EventView> {
  const venue = resolveVenue(deps, args.venue_id);
  const startsAt = toIso(args.starts_at);
  const endsAt = new Date(Date.parse(startsAt) + args.duration_minutes * 60_000).toISOString();
  checkTiming(deps, startsAt, endsAt);
  if (args.capacity > venue.capacity)
    throw new ValidationError(
      `Capacity ${args.capacity} exceeds ${venue.name}'s capacity of ${venue.capacity}.`,
    );
  const title = sanitizeText(args.title);
  const description = sanitizeText(args.description);
  if (title.length < 3) throw new ValidationError('title must contain at least 3 visible characters.');

  const result = deps.repos.db
    .transaction((): { clashes: EventRow[] } | { id: number } => {
      const clashes = deps.repos.findVenueConflicts(venue.id, startsAt, endsAt);
      if (clashes.length) return { clashes };
      return {
        id: deps.repos.insertEvent({
          title,
          description,
          category: args.category,
          venue_id: venue.id,
          starts_at: startsAt,
          ends_at: endsAt,
          capacity: args.capacity,
          organizer_id: organizerId,
          outdoor: venue.indoor ? 0 : 1,
        }),
      };
    })
    .immediate();
  if ('clashes' in result)
    throw await clashError(deps, venue, result.clashes, {
      title,
      startsAt,
      endsAt,
      capacity: args.capacity,
      duration: args.duration_minutes,
    });
  return deps.repos.getEvent(result.id)!;
}

function staleVersion(ev: EventView): ConflictError {
  return new ConflictError(
    `Event #${ev.id} was changed by someone else (now version ${ev.version}). Reload it and apply your edit again.`,
    { reason: 'STALE_VERSION', current_version: ev.version },
  );
}

function ownEvent(deps: AppDeps, actor: Actor, id: number): EventView {
  const ev = deps.repos.getEvent(id);
  if (!ev) throw new NotFoundError(`Event #${id} does not exist.`);
  if (actor.role !== 'admin' && ev.organizer_id !== actor.userId)
    throw new ForbiddenError('You can only change events you organize.');
  return ev;
}

async function tellRegistrants(deps: AppDeps, ev: EventView, kind: string, title: string, body: string) {
  for (const a of deps.repos.attendees(ev.id))
    await deps.notifier.notify(a.id, { kind, title, body, link: '/app/my-events', email: true });
}

/** Edits an event. Organizers: own events only; admins: any. Attendees are told when time or place changes. */
export async function updateEventCore(
  deps: AppDeps,
  actor: Actor,
  id: number,
  patch: Partial<EventInput>,
  expectedVersion?: number,
): Promise<EventView> {
  const ev = ownEvent(deps, actor, id);
  if (expectedVersion !== undefined && expectedVersion !== ev.version) throw staleVersion(ev);
  if (ev.cancelled_at) throw new ConflictError(`Event #${id} was cancelled and cannot be edited.`);
  if (ev.ends_at <= deps.now().toISOString()) throw new ValidationError('Past events cannot be edited.');
  const tz = deps.config.campus.timezone;
  const venue = resolveVenue(deps, patch.venue_id ?? ev.venue_id);
  const duration =
    patch.duration_minutes ?? Math.round((Date.parse(ev.ends_at) - Date.parse(ev.starts_at)) / 60_000);
  const startsAt = patch.starts_at ? toIso(patch.starts_at) : ev.starts_at;
  const endsAt = new Date(Date.parse(startsAt) + duration * 60_000).toISOString();
  const timeChanged = startsAt !== ev.starts_at || endsAt !== ev.ends_at;
  if (timeChanged) checkTiming(deps, startsAt, endsAt);
  const capacity = patch.capacity ?? ev.capacity;
  if (capacity > venue.capacity)
    throw new ValidationError(`Capacity ${capacity} exceeds ${venue.name}'s capacity of ${venue.capacity}.`);
  if (capacity < ev.registered)
    throw new ValidationError(
      `${ev.registered} people are already registered; capacity cannot go below that.`,
    );
  const title = patch.title !== undefined ? sanitizeText(patch.title) : ev.title;
  if (title.length < 3) throw new ValidationError('title must contain at least 3 visible characters.');
  const description = patch.description !== undefined ? sanitizeText(patch.description) : ev.description;

  const outcome = deps.repos.db
    .transaction((): { clashes: EventRow[] } | { ok: true } | { stale: true } => {
      const clashes = deps.repos.findVenueConflicts(venue.id, startsAt, endsAt).filter((c) => c.id !== id);
      if (clashes.length) return { clashes };
      const changed = deps.repos.db
        .prepare(
          `UPDATE events SET title=?, description=?, category=?, venue_id=?, starts_at=?, ends_at=?, capacity=?, outdoor=?, version=version+1 WHERE id=? AND version=?`,
        )
        .run(
          title,
          description,
          patch.category ?? ev.category,
          venue.id,
          startsAt,
          endsAt,
          capacity,
          venue.indoor ? 0 : 1,
          id,
          ev.version,
        );
      if (changed.changes === 0) return { stale: true };
      if (capacity > ev.capacity) promoteWaitlist(deps, id); // new seats go to the people waiting
      return { ok: true };
    })
    .immediate();
  if ('stale' in outcome) throw staleVersion(deps.repos.getEvent(id) ?? ev);
  publishSeats(deps, id);
  if ('clashes' in outcome)
    throw await clashError(deps, venue, outcome.clashes, { title, startsAt, endsAt, capacity, duration });
  const after = deps.repos.getEvent(id)!;
  if (timeChanged || venue.id !== ev.venue_id)
    await tellRegistrants(
      deps,
      after,
      'event_changed',
      `Event updated: ${after.title}`,
      `Now ${formatLocal(after.starts_at, tz)} at ${after.venue_name}.`,
    );
  return after;
}

/** Cancels (soft) an event and notifies every registered student. Returns how many were notified. */
export async function cancelEventCore(
  deps: AppDeps,
  actor: Actor,
  id: number,
  reason: string,
): Promise<number> {
  const ev = ownEvent(deps, actor, id);
  if (ev.cancelled_at) throw new ConflictError(`Event #${id} is already cancelled.`);
  if (ev.ends_at <= deps.now().toISOString()) throw new ValidationError('Past events cannot be cancelled.');
  deps.repos.db
    .prepare('UPDATE events SET cancelled_at = ?, version = version + 1 WHERE id = ?')
    .run(deps.now().toISOString(), id);
  const who = deps.repos.attendees(id);
  const waiting = deps.repos.db.prepare('SELECT user_id FROM waitlist WHERE event_id = ?').all(id) as Array<{
    user_id: number;
  }>;
  deps.repos.db.prepare('DELETE FROM waitlist WHERE event_id = ?').run(id);
  for (const w of waiting)
    await deps.notifier.notify(w.user_id, {
      kind: 'event_cancelled',
      title: `Event cancelled: ${ev.title}`,
      body: 'You were on the waitlist; the organizer cancelled this event.',
      link: '/app/events',
      email: true,
    });
  publishSeats(deps, id);
  await tellRegistrants(
    deps,
    ev,
    'event_cancelled',
    `Event cancelled: ${ev.title}`,
    reason ? `Reason: ${sanitizeText(reason)}` : 'The organizer cancelled this event.',
  );
  return who.length;
}
