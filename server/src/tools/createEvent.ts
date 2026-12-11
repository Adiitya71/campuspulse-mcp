import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import type { EventRow } from '../db/types.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { sanitizeText } from '../lib/text.js';
import { addDays, formatLocal, localDate, localHour, toIso } from '../lib/time.js';
import { UI_URIS } from '../resources/uiUris.js';
import { RULES } from '../rules.js';
import { registerTool } from './defineTool.js';
import { presentEvent, UNTRUSTED_NOTE, eventLine } from './present.js';
import { findSlots } from './slots.js';
import { Category, EventOut, Id, IsoDateTime } from './schemas.js';

const Input = z
  .object({
    title: z.string().trim().min(3).max(120),
    description: z.string().max(2000).default(''),
    category: Category,
    venue_id: Id,
    starts_at: IsoDateTime.describe('Start, ISO 8601 with offset, e.g. 2026-12-20T16:00:00+05:30'),
    duration_minutes: z.int().min(RULES.minDurationMinutes).max(RULES.maxDurationMinutes),
    capacity: z.int().min(1).max(RULES.maxCapacity),
  })
  .strict();

const Output = z.object({ event: EventOut, timezone: z.string() });

/**
 * create_event: validates and creates an event organized by the caller.
 * Checks: future start within the booking window, allowed hours, capacity <= venue capacity,
 * and no overlap with another event at the venue. On a clash it fails with CONFLICT and returns
 * `alternative_slots` (same venue, weather-ranked) and `alternative_venues` (same time).
 * Errors: VALIDATION, NOT_FOUND (venue), CONFLICT.
 */
export function registerCreateEvent(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'create_event',
    title: 'Create an event',
    description:
      'Create a campus event (organizers and admins). Rejects past dates, venue double-booking and over-capacity; on a clash it suggests free alternative slots and venues. Read campus://policies/event-rules first.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    uiResourceUri: UI_URIS.schedule,
    async run(args, { deps, principal }) {
      const tz = deps.config.campus.timezone;
      const now = deps.now();
      const venue = deps.repos.getVenue(args.venue_id);
      if (!venue)
        throw new NotFoundError(`Venue #${args.venue_id} does not exist. Read campus://venues for the list.`);

      const starts_at = toIso(args.starts_at);
      const ends_at = new Date(Date.parse(starts_at) + args.duration_minutes * 60_000).toISOString();
      if (starts_at <= now.toISOString()) throw new ValidationError('starts_at is in the past.');
      if (starts_at > new Date(now.getTime() + RULES.bookingWindowDays * 86_400_000).toISOString()) {
        throw new ValidationError(`Events can be booked at most ${RULES.bookingWindowDays} days ahead.`);
      }
      const startH = localHour(starts_at, tz);
      const sameDay = localDate(starts_at, tz) === localDate(ends_at, tz);
      if (startH < RULES.earliestStartHour || !sameDay || localHour(ends_at, tz) > RULES.latestEndHour) {
        throw new ValidationError(
          `Events must run between ${RULES.earliestStartHour}:00 and ${RULES.latestEndHour}:00 campus time on one day.`,
        );
      }
      if (args.capacity > venue.capacity) {
        throw new ValidationError(
          `Capacity ${args.capacity} exceeds ${venue.name}'s capacity of ${venue.capacity}.`,
        );
      }
      const title = sanitizeText(args.title);
      const description = sanitizeText(args.description);
      if (title.length < 3) throw new ValidationError('title must contain at least 3 visible characters.');

      const insert = deps.repos.db.transaction((): { clashes: EventRow[] } | { id: number } => {
        const clashes = deps.repos.findVenueConflicts(venue.id, starts_at, ends_at);
        if (clashes.length) return { clashes };
        return {
          id: deps.repos.insertEvent({
            title,
            description,
            category: args.category,
            venue_id: venue.id,
            starts_at,
            ends_at,
            capacity: args.capacity,
            organizer_id: principal.userId,
            outdoor: venue.indoor ? 0 : 1,
          }),
        };
      });
      const result = insert.immediate();

      if ('clashes' in result) {
        const day = localDate(starts_at, tz);
        const alt = await findSlots(deps, {
          venue,
          dateFrom: day,
          dateTo: addDays(day, 3),
          durationMinutes: args.duration_minutes,
          limit: 3,
        });
        const alternative_venues = deps.repos
          .listVenues()
          .filter((v) => v.id !== venue.id && v.capacity >= args.capacity)
          .filter((v) => deps.repos.findVenueConflicts(v.id, starts_at, ends_at).length === 0)
          .slice(0, 3)
          .map((v) => ({ id: v.id, name: v.name, outdoor: v.indoor === 0, capacity: v.capacity }));
        throw new ConflictError(
          `${venue.name} is already booked at that time by ${result.clashes
            .map((c) => `#${c.id} ${JSON.stringify(c.title)}`)
            .join(', ')}. Alternatives: ${
            alt.slots.map((s) => formatLocal(s.starts_at, tz)).join('; ') || 'none at this venue'
          }${alternative_venues.length ? `; free venues at that time: ${alternative_venues.map((v) => v.name).join(', ')}` : ''}.`,
          {
            timezone: tz,
            requested: { title, venue: { id: venue.id, name: venue.name }, starts_at, ends_at },
            conflicts: result.clashes.map((c) => ({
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

      const created = deps.repos.getEvent(result.id)!;
      const event = presentEvent(created, deps);
      return {
        text: `Created event. ${UNTRUSTED_NOTE}\n${eventLine(event)}`,
        structured: { event, timezone: tz },
      };
    },
  });
}
