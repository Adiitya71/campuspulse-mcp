import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { NotFoundError } from '../lib/errors.js';
import { UI_URIS } from '../resources/uiUris.js';
import { registerTool } from './defineTool.js';
import { eventLine, presentEvent, UNTRUSTED_NOTE, weatherFor } from './present.js';
import { EventOut, Id } from './schemas.js';

const Input = z.object({ event_id: Id.describe('Event id, e.g. from search_events') }).strict();
const Output = z.object({
  event: EventOut,
  registered_by_me: z.boolean(),
  registration_open: z.boolean(),
  timezone: z.string(),
  /** Only for admins and the event's own organizer (privacy: students never see who registered). */
  attendees: z.array(z.object({ id: z.number(), name: z.string() })).optional(),
});

/**
 * get_event_details: one event with seats left, whether the caller is registered and,
 * for outdoor events, the live Open-Meteo forecast (or `weather.available=false` with a reason).
 * Admins and the event's organizer also get the attendee list. UI: the events view in detail mode.
 * Errors: NOT_FOUND.
 */
export function registerGetEventDetails(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'get_event_details',
    title: 'Get event details',
    description:
      'Get full details of one event: description, venue, time, seats left, whether you are registered, and the weather forecast for outdoor events.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: true, openWorldHint: true },
    uiResourceUri: UI_URIS.events,
    async run({ event_id }, { deps, principal }) {
      const row = deps.repos.getEvent(event_id);
      if (!row) throw new NotFoundError(`Event #${event_id} does not exist.`);
      const event = presentEvent(row, deps, await weatherFor(row, deps));
      const registered_by_me = deps.repos.isRegistered(event_id, principal.userId);
      const registration_open = row.starts_at > deps.now().toISOString() && event.seats_left > 0;
      const weatherLine = event.outdoor
        ? event.weather?.available
          ? `Weather: ${event.weather.summary}`
          : `Weather: unavailable (${event.weather && !event.weather.available ? event.weather.reason : 'n/a'})`
        : 'Indoor event (weather not relevant).';
      return {
        text: [
          UNTRUSTED_NOTE,
          eventLine(event),
          `Description: ${JSON.stringify(event.description)}`,
          `Organizer: ${event.organizer.name}`,
          weatherLine,
          registered_by_me
            ? 'You are registered.'
            : registration_open
              ? 'Registration is open.'
              : 'Registration is closed.',
        ].join('\n'),
        structured: {
          event,
          registered_by_me,
          registration_open,
          timezone: deps.config.campus.timezone,
          ...(principal.role === 'admin' || row.organizer_id === principal.userId
            ? { attendees: deps.repos.attendees(event_id) }
            : {}),
        },
      };
    },
  });
}
