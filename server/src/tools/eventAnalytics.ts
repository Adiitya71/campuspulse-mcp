import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { addDays, localDate, toIso } from '../lib/time.js';
import { UI_URIS } from '../resources/uiUris.js';
import { registerTool } from './defineTool.js';
import { Category, Id, IsoDateOrDateTime } from './schemas.js';

const Input = z
  .object({
    event_id: Id.optional().describe('Analytics for one event only'),
    from: IsoDateOrDateTime.optional(),
    to: IsoDateOrDateTime.optional(),
  })
  .strict();

const Row = z.object({
  id: z.number(),
  title: z.string(),
  category: Category,
  starts_at: z.string(),
  capacity: z.number(),
  registered: z.number(),
  fill_rate: z.number(),
  organizer: z.string(),
});

const Output = z.object({
  scope: z.enum(['own', 'all']),
  totals: z.object({
    events: z.number(),
    registrations: z.number(),
    capacity: z.number(),
    fill_rate: z.number(),
  }),
  events: z.array(Row),
  top_categories: z.array(z.object({ category: Category, events: z.number(), registrations: z.number() })),
  /** Registrations per day (campus time zone) over the last TIMELINE_DAYS days, zero-filled. */
  timeline: z.array(z.object({ date: z.string(), registrations: z.number() })),
});

const TIMELINE_DAYS = 28;

const round = (x: number) => Math.round(x * 1000) / 1000;
const dateBoundary = (s: string | undefined, end: boolean) =>
  !s
    ? undefined
    : /^\d{4}-\d{2}-\d{2}$/.test(s)
      ? `${s}T${end ? '23:59:59.999' : '00:00:00.000'}Z`
      : toIso(s);

/**
 * event_analytics: registrations per event, fill rate and top categories.
 * Organizers see only events they organize (scope "own"); admins see all (scope "all").
 * Errors: NOT_FOUND, FORBIDDEN (an organizer asking about someone else's event), VALIDATION.
 * UI: renders in the dashboard (ui://campuspulse/dashboard.html).
 */
export function registerEventAnalytics(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'event_analytics',
    title: 'Event registration analytics',
    description:
      'Registration analytics: registrations per event, fill rate and top categories. Organizers see their own events; admins see all events.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: true, openWorldHint: false },
    uiResourceUri: UI_URIS.dashboard,
    async run(args, { deps, principal }) {
      const scope: 'own' | 'all' = principal.role === 'admin' ? 'all' : 'own';
      if (args.event_id !== undefined) {
        const ev = deps.repos.getEvent(args.event_id);
        if (!ev) throw new NotFoundError(`Event #${args.event_id} does not exist.`);
        if (scope === 'own' && ev.organizer_id !== principal.userId) {
          throw new ForbiddenError('Organizers can only see analytics for their own events.');
        }
      }
      const from = dateBoundary(args.from, false);
      const to = dateBoundary(args.to, true);
      if (from && to && from > to) throw new ValidationError('"from" must be before "to".');

      const rows = deps.repos.analytics({
        organizerId: scope === 'own' ? principal.userId : undefined,
        eventId: args.event_id,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      });
      const events = rows.map((e) => ({
        id: e.id,
        title: e.title,
        category: e.category,
        starts_at: e.starts_at,
        capacity: e.capacity,
        registered: e.registered,
        fill_rate: round(e.registered / e.capacity),
        organizer: e.organizer_name,
      }));
      const registrations = events.reduce((a, e) => a + e.registered, 0);
      const capacity = events.reduce((a, e) => a + e.capacity, 0);
      const byCat = new Map<z.infer<typeof Category>, { events: number; registrations: number }>();
      for (const e of events) {
        const c = byCat.get(e.category) ?? { events: 0, registrations: 0 };
        c.events++;
        c.registrations += e.registered;
        byCat.set(e.category, c);
      }
      const top_categories = [...byCat]
        .map(([category, v]) => ({ category, ...v }))
        .sort((a, b) => b.registrations - a.registrations);
      const totals = {
        events: events.length,
        registrations,
        capacity,
        fill_rate: capacity ? round(registrations / capacity) : 0,
      };
      const best = [...events].sort((a, b) => b.fill_rate - a.fill_rate).slice(0, 3);
      const text = [
        `Analytics (${scope === 'all' ? 'all events' : 'your events'}): ${totals.events} events, ${registrations} registrations, overall fill rate ${(totals.fill_rate * 100).toFixed(1)}%.`,
        top_categories.length
          ? `Top categories: ${top_categories.map((c) => `${c.category} (${c.registrations})`).join(', ')}.`
          : 'No events in range.',
        ...best.map(
          (e) =>
            `- #${e.id} ${JSON.stringify(e.title)}: ${e.registered}/${e.capacity} (${(e.fill_rate * 100).toFixed(0)}%)`,
        ),
      ].join('\n');
      const tz = deps.config.campus.timezone;
      const today = localDate(deps.now(), tz);
      const perDay = new Map<string, number>();
      for (const t of deps.repos.registrationTimes(events.map((e) => e.id))) {
        const d = localDate(t, tz);
        perDay.set(d, (perDay.get(d) ?? 0) + 1);
      }
      const timeline = Array.from({ length: TIMELINE_DAYS }, (_, i) => {
        const date = addDays(today, i - TIMELINE_DAYS + 1);
        return { date, registrations: perDay.get(date) ?? 0 };
      });
      return { text, structured: { scope, totals, events, top_categories, timeline } };
    },
  });
}
