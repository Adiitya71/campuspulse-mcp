import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { createEventCore } from '../portal/eventsService.js';
import { UI_URIS } from '../resources/uiUris.js';
import { RULES } from '../rules.js';
import { registerTool } from './defineTool.js';
import { presentEvent, UNTRUSTED_NOTE, eventLine } from './present.js';
import { Category, EventOut, Id, IdempotencyKey, IsoDateTime } from './schemas.js';

const Input = z
  .object({
    title: z.string().trim().min(3).max(120),
    description: z.string().max(2000).default(''),
    category: Category,
    venue_id: Id,
    starts_at: IsoDateTime.describe('Start, ISO 8601 with offset, e.g. 2026-12-20T16:00:00+05:30'),
    duration_minutes: z.int().min(RULES.minDurationMinutes).max(RULES.maxDurationMinutes),
    capacity: z.int().min(1).max(RULES.maxCapacity),
    idempotency_key: IdempotencyKey,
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
    async run({ idempotency_key: _key, ...args }, { deps, principal }) {
      const tz = deps.config.campus.timezone;
      const created = await createEventCore(deps, principal.userId, args);
      const event = presentEvent(created, deps);
      return {
        text: `Created event. ${UNTRUSTED_NOTE}\n${eventLine(event)}`,
        structured: { event, timezone: tz },
      };
    },
  });
}
