import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { ValidationError } from '../lib/errors.js';
import { updateEventCore } from '../portal/eventsService.js';
import { RULES } from '../rules.js';
import { registerTool } from './defineTool.js';
import { eventLine, presentEvent, UNTRUSTED_NOTE } from './present.js';
import { Category, EventOut, Id, IdempotencyKey, IsoDateTime } from './schemas.js';

/**
 * update_event: changes an event the caller organizes (admins: any event). Only the fields you pass change;
 * the same rules as create_event apply (future start, allowed hours, venue capacity, no venue clash with
 * alternatives on conflict). Registered people are notified when the time or place changes.
 * Errors: VALIDATION, NOT_FOUND, FORBIDDEN (someone else's event), CONFLICT (clash, cancelled event).
 */
const Input = z
  .object({
    event_id: Id,
    title: z.string().trim().min(3).max(120).optional(),
    description: z.string().max(2000).optional(),
    category: Category.optional(),
    venue_id: Id.optional(),
    starts_at: IsoDateTime.optional().describe('New start, ISO 8601 with offset'),
    duration_minutes: z.int().min(RULES.minDurationMinutes).max(RULES.maxDurationMinutes).optional(),
    capacity: z.int().min(1).max(RULES.maxCapacity).optional(),
    expected_version: z
      .int()
      .min(1)
      .optional()
      .describe(
        'Optimistic lock: the event version you last saw (event.version). A stale value fails with CONFLICT instead of overwriting someone else’s edit.',
      ),
    idempotency_key: IdempotencyKey,
  })
  .strict();
const Output = z.object({ event: EventOut, timezone: z.string() });

export function registerUpdateEvent(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'update_event',
    title: 'Edit an event',
    description:
      'Change an event you organize (organizers and admins). Pass event_id and only the fields to change: title, description, category, venue_id, starts_at, duration_minutes, capacity. Registered people are notified when the time or venue changes.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run({ event_id, expected_version, idempotency_key: _key, ...patch }, { deps, principal }) {
      if (!Object.keys(patch).length) throw new ValidationError('Pass at least one field to change.');
      const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      const ev = await updateEventCore(
        deps,
        { userId: principal.userId, role: principal.role },
        event_id,
        clean,
        expected_version,
      );
      const event = presentEvent(ev, deps);
      return {
        text: `Updated event. ${UNTRUSTED_NOTE}\n${eventLine(event)}`,
        structured: { event, timezone: deps.config.campus.timezone },
      };
    },
  });
}
