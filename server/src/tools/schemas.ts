import * as z from 'zod/v4';
import { CATEGORIES } from '../db/types.js';

/** Positive database id. */
export const Id = z.int().min(1).max(2_147_483_647);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** True if YYYY-MM-DD is a real calendar date (JS Date.parse silently rolls 2026-02-30 over to March). */
export function isCalendarDate(ymd: string): boolean {
  const d = new Date(ymd + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

/** ISO 8601 date-time with an explicit offset, e.g. 2026-12-20T15:00:00+05:30. */
export const IsoDateTime = z
  .string()
  .max(40)
  .regex(ISO_DATETIME, 'must be an ISO 8601 date-time with offset, e.g. 2026-12-20T15:00:00+05:30')
  .refine((s) => isCalendarDate(s.slice(0, 10)) && !Number.isNaN(Date.parse(s)), 'is not a real date-time');

/** ISO 8601 calendar date, e.g. 2026-12-20. */
export const IsoDate = z
  .string()
  .regex(ISO_DATE, 'must be an ISO date like 2026-12-20')
  .refine(isCalendarDate, 'is not a real date');

/** Either a date or a date-time (used for search ranges). */
export const IsoDateOrDateTime = z
  .string()
  .max(40)
  .refine(
    (s) => ISO_DATE.test(s) || ISO_DATETIME.test(s),
    'must be an ISO date (2026-12-20) or date-time with offset',
  )
  .refine(
    (s) =>
      isCalendarDate(s.slice(0, 10)) && !Number.isNaN(Date.parse(ISO_DATE.test(s) ? s + 'T00:00:00Z' : s)),
    'is not a real date',
  );

export const Category = z.enum(CATEGORIES);

// ---------- output shapes (also used as MCP outputSchema) ----------

export const WeatherOut = z.union([
  z.object({
    available: z.literal(true),
    date: z.string(),
    rain_probability: z.number().nullable(),
    temp_min_c: z.number().nullable(),
    temp_max_c: z.number().nullable(),
    summary: z.string(),
    source: z.literal('open-meteo'),
  }),
  z.object({ available: z.literal(false), reason: z.string() }),
]);

export const EventOut = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string(),
  category: Category,
  venue: z.object({ id: z.number(), name: z.string() }),
  starts_at: z.string(),
  ends_at: z.string(),
  local_time: z.string(),
  capacity: z.number(),
  registered: z.number(),
  seats_left: z.number(),
  outdoor: z.boolean(),
  organizer: z.object({ id: z.number(), name: z.string() }),
  /** Optimistic-lock counter; pass it back as expected_version when editing. */
  version: z.number().optional(),
  weather: WeatherOut.optional(),
});
export type EventOutT = z.infer<typeof EventOut>;

/**
 * Optional on every write tool: send the same key again (a retry after a timeout, a double click) and the
 * original result is returned instead of the action running twice. Keys are per user and per tool.
 */
export const IdempotencyKey = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'letters, digits, - and _ only')
  .optional()
  .describe('Optional retry key (8-64 chars). Repeating a call with the same key returns the first result.');
