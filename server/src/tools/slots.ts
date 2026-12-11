import type { AppDeps } from '../context.js';
import type { VenueRow } from '../db/types.js';
import { addDays, zonedToUtc } from '../lib/time.js';
import { rankSlots, type RankedSlot } from '../services/scheduling.js';

export interface SlotSearch {
  venue: VenueRow;
  dateFrom: string;
  dateTo: string;
  durationMinutes: number;
  earliestHour?: number;
  latestHour?: number;
  limit?: number;
}

/**
 * Loads bookings for the venue and (for outdoor venues) the rain forecast, then ranks free slots.
 * Weather failure never fails the call: slots are still returned, with `weather_available: false`.
 */
export async function findSlots(
  deps: AppDeps,
  q: SlotSearch,
): Promise<{ slots: RankedSlot[]; weather_available: boolean; weather_note?: string }> {
  const tz = deps.config.campus.timezone;
  const windowStart = zonedToUtc(q.dateFrom, 0, tz);
  const windowEnd = zonedToUtc(addDays(q.dateTo, 1), 0, tz);
  const busy = deps.repos.eventsAtVenueBetween(q.venue.id, windowStart, windowEnd);
  const outdoor = q.venue.indoor === 0;

  let rainByDay: Map<string, number | null> | null = null;
  let weather_note: string | undefined;
  if (outdoor) {
    const r = await deps.weather.rainByDay(q.venue.lat, q.venue.lon);
    rainByDay = r.map;
    if (r.error) weather_note = r.error;
  }
  const slots = rankSlots({
    busy,
    dateFrom: q.dateFrom,
    dateTo: q.dateTo,
    durationMinutes: q.durationMinutes,
    dayStartMinutes: (q.earliestHour ?? 9) * 60,
    dayEndMinutes: (q.latestHour ?? 21) * 60,
    timezone: tz,
    outdoor,
    rainByDay,
    notBefore: deps.now().toISOString(),
    limit: q.limit ?? 5,
  });
  return {
    slots,
    weather_available: outdoor ? !weather_note : false,
    ...(weather_note ? { weather_note } : {}),
  };
}
