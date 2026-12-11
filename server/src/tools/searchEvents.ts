import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { sanitizeText } from '../lib/text.js';
import { toIso } from '../lib/time.js';
import { ValidationError } from '../lib/errors.js';
import { registerTool } from './defineTool.js';
import { eventLine, presentEvent, UNTRUSTED_NOTE, weatherFor } from './present.js';
import { Category, EventOut, Id, IsoDateOrDateTime } from './schemas.js';
import { UI_URIS } from '../resources/uiUris.js';

const Input = z
  .object({
    query: z.string().max(100).optional().describe('Free text matched against title and description'),
    category: Category.optional(),
    from: IsoDateOrDateTime.optional().describe('Only events ending on/after this date or date-time'),
    to: IsoDateOrDateTime.optional().describe('Only events starting on/before this date or date-time'),
    venue_id: Id.optional(),
    include_past: z.boolean().default(false).describe('Include events that already ended'),
    page: z.int().min(1).max(1000).default(1),
    page_size: z.int().min(1).max(50).default(10),
  })
  .strict();

const Output = z.object({
  /** Each event also says whether the caller is registered (drives the board's Register/Cancel state). */
  events: z.array(EventOut.extend({ registered_by_me: z.boolean() })),
  page: z.number(),
  page_size: z.number(),
  total: z.number(),
  total_pages: z.number(),
  /** Campus time zone (IANA), so views show dates as the campus sees them. */
  timezone: z.string(),
});

/** Converts a date ("2026-12-20") to the start or end of that UTC day; passes date-times through. */
function boundary(s: string | undefined, end: boolean): string | undefined {
  if (!s) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T${end ? '23:59:59.999' : '00:00:00.000'}Z`;
  return toIso(s);
}

/**
 * search_events: filter campus events by text, category, date range and venue (paginated).
 * Inputs: all optional; past events excluded unless include_past. Output: events with
 * seats_left and (outdoor only) a weather summary. Errors: VALIDATION (bad range).
 * UI: renders in the events board (ui://campuspulse/events.html).
 */
export function registerSearchEvents(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'search_events',
    title: 'Search campus events',
    description:
      'Find campus events by text, category (tech, cultural, sports, workshop, placement), date range or venue. ' +
      'Returns seats left and, for outdoor events, a weather forecast. Shows an interactive events board when the host supports UI.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: true, openWorldHint: true },
    uiResourceUri: UI_URIS.events,
    async run(args, { deps, principal }) {
      let from = boundary(args.from, false);
      const to = boundary(args.to, true);
      if (from && to && from > to) throw new ValidationError('"from" must be before "to".');
      const nowIso = deps.now().toISOString();
      if (!args.include_past && (!from || from < nowIso)) from = nowIso;

      const { rows, total } = deps.repos.searchEvents({
        text: args.query ? sanitizeText(args.query) : undefined,
        category: args.category,
        from,
        to,
        venueId: args.venue_id,
        limit: args.page_size,
        offset: (args.page - 1) * args.page_size,
      });
      const events = await Promise.all(
        rows.map(async (r) => ({
          ...presentEvent(r, deps, await weatherFor(r, deps)),
          registered_by_me: deps.repos.isRegistered(r.id, principal.userId),
        })),
      );
      const total_pages = Math.max(1, Math.ceil(total / args.page_size));
      const header = total
        ? `Found ${total} event(s); page ${args.page} of ${total_pages}. ${UNTRUSTED_NOTE}`
        : 'No events match those filters.';
      return {
        text: [header, ...events.map(eventLine)].join('\n'),
        structured: {
          events,
          page: args.page,
          page_size: args.page_size,
          total,
          total_pages,
          timezone: deps.config.campus.timezone,
        },
      };
    },
  });
}
