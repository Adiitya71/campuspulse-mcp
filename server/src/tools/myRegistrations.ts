import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { UI_URIS } from '../resources/uiUris.js';
import { registerTool } from './defineTool.js';
import { eventLine, presentEvent, UNTRUSTED_NOTE, weatherFor } from './present.js';
import { EventOut } from './schemas.js';

// No parameters on purpose: whose registrations to list is decided by the API key, never by an argument.
const Input = z.object({}).strict();
const Output = z.object({
  /** Marks this result as "my events" so the events view renders the personal list, not the board. */
  scope: z.literal('mine'),
  events: z.array(EventOut.extend({ registered_by_me: z.literal(true) })),
  total: z.number(),
  timezone: z.string(),
});

/**
 * my_registrations: the calling user's upcoming (not yet ended) registrations, soonest first, with seats
 * left and, for outdoor events, the forecast summary. Available to every role; the user is always the
 * principal behind the API key. UI: the events view in "my events" mode (Cancel on each event).
 */
export function registerMyRegistrations(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'my_registrations',
    title: 'My registered events',
    description:
      'List the events the current user is registered for (upcoming only, soonest first), with seats left and the weather for outdoor events. Takes no arguments: it always returns the caller’s own registrations. Shows the personal list with Cancel buttons when the host supports UI.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: true, openWorldHint: true },
    uiResourceUri: UI_URIS.events,
    async run(_args, { deps, principal }) {
      const rows = deps.repos.registeredEvents(principal.userId, deps.now().toISOString());
      const events = await Promise.all(
        rows.map(async (r) => ({
          ...presentEvent(r, deps, await weatherFor(r, deps)),
          registered_by_me: true as const,
        })),
      );
      const text = events.length
        ? [
            `You are registered for ${events.length} upcoming event(s). ${UNTRUSTED_NOTE}`,
            ...events.map(eventLine),
          ].join('\n')
        : 'You have no registrations yet.';
      return {
        text,
        structured: {
          scope: 'mine' as const,
          events,
          total: events.length,
          timezone: deps.config.campus.timezone,
        },
      };
    },
  });
}
