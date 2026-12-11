import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import { addDays, formatLocal, localDate } from '../lib/time.js';
import { UI_URIS } from '../resources/uiUris.js';
import { RULES } from '../rules.js';
import { registerTool } from './defineTool.js';
import { findSlots } from './slots.js';
import { Id, IsoDate } from './schemas.js';

const Input = z
  .object({
    venue_id: Id,
    duration_minutes: z.int().min(RULES.minDurationMinutes).max(RULES.maxDurationMinutes),
    date_from: IsoDate.describe('First local date to consider (YYYY-MM-DD)'),
    date_to: IsoDate.describe(
      `Last local date to consider (max ${RULES.maxSlotSearchDays} days after date_from)`,
    ),
    earliest_hour: z.int().min(RULES.earliestStartHour).max(22).default(9),
    latest_hour: z.int().min(8).max(RULES.latestEndHour).default(21),
    limit: z.int().min(1).max(10).default(5),
  })
  .strict();

export const SlotOut = z.object({
  starts_at: z.string(),
  ends_at: z.string(),
  local_time: z.string(),
  score: z.number(),
  rain_probability: z.number().nullable(),
  reasons: z.array(z.string()),
});

const Output = z.object({
  venue: z.object({ id: z.number(), name: z.string(), outdoor: z.boolean(), capacity: z.number() }),
  timezone: z.string(),
  duration_minutes: z.number(),
  date_from: z.string(),
  date_to: z.string(),
  weather_available: z.boolean(),
  weather_note: z.string().optional(),
  slots: z.array(SlotOut),
  /** Existing bookings in the window, for the schedule view's calendar. */
  busy: z.array(z.object({ id: z.number(), title: z.string(), starts_at: z.string(), ends_at: z.string() })),
});

/**
 * suggest_best_slot: ranks free slots at a venue in a date window. For outdoor venues the score
 * is penalized by the day's rain probability from Open-Meteo (see services/scheduling.ts).
 * Errors: NOT_FOUND (venue), VALIDATION (window too long / reversed / in the past).
 * UI: renders in the schedule view (ui://campuspulse/schedule.html).
 */
export function registerSuggestBestSlot(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'suggest_best_slot',
    title: 'Suggest the best time slot',
    description:
      'Rank free time slots for an event at a venue between two dates. Outdoor venues avoid days with a high rain probability (live forecast). Use before create_event.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: true, openWorldHint: true },
    uiResourceUri: UI_URIS.schedule,
    async run(args, { deps }) {
      const tz = deps.config.campus.timezone;
      const venue = deps.repos.getVenue(args.venue_id);
      if (!venue)
        throw new NotFoundError(`Venue #${args.venue_id} does not exist. Read campus://venues for the list.`);
      if (args.date_to < args.date_from) throw new ValidationError('date_to must be on or after date_from.');
      if (args.date_to > addDays(args.date_from, RULES.maxSlotSearchDays - 1)) {
        throw new ValidationError(`The window can be at most ${RULES.maxSlotSearchDays} days.`);
      }
      if (args.date_to < localDate(deps.now(), tz))
        throw new ValidationError('The window is entirely in the past.');
      if (args.latest_hour * 60 - args.earliest_hour * 60 < args.duration_minutes) {
        throw new ValidationError('The daily hour window is shorter than the event duration.');
      }

      const r = await findSlots(deps, {
        venue,
        dateFrom: args.date_from,
        dateTo: args.date_to,
        durationMinutes: args.duration_minutes,
        earliestHour: args.earliest_hour,
        latestHour: args.latest_hour,
        limit: args.limit,
      });
      const busy = deps.repos
        .searchEvents({
          venueId: venue.id,
          from: `${args.date_from}T00:00:00.000Z`,
          to: `${addDays(args.date_to, 1)}T23:59:59.999Z`,
          limit: 200,
          offset: 0,
        })
        .rows.map((e) => ({ id: e.id, title: e.title, starts_at: e.starts_at, ends_at: e.ends_at }));
      const slots = r.slots.map((s) => ({ ...s, local_time: formatLocal(s.starts_at, tz) }));
      const lines = slots.length
        ? slots.map((s, i) => `${i + 1}. ${s.local_time} (score ${s.score}; ${s.reasons.join(', ')})`)
        : ['No free slot found in that window. Try a wider window or different hours.'];
      const head =
        `Best slots at ${venue.name} (${venue.indoor ? 'indoor' : 'outdoor'}) for ${args.duration_minutes} min, ${args.date_from} to ${args.date_to}:` +
        (venue.indoor
          ? ''
          : r.weather_available
            ? ' (rain forecast applied)'
            : ` (${r.weather_note ?? 'forecast unavailable'})`);
      return {
        text: [head, ...lines].join('\n'),
        structured: {
          venue: { id: venue.id, name: venue.name, outdoor: venue.indoor === 0, capacity: venue.capacity },
          timezone: tz,
          duration_minutes: args.duration_minutes,
          date_from: args.date_from,
          date_to: args.date_to,
          weather_available: r.weather_available,
          ...(r.weather_note ? { weather_note: r.weather_note } : {}),
          slots,
          busy,
        },
      };
    },
  });
}
