/**
 * Pure scheduling logic (no I/O), so it is easy to unit test:
 * venue-conflict detection and weather-aware slot ranking.
 */
import { addDays, localDate, localHour, zonedToUtc } from '../lib/time.js';

export interface Interval {
  starts_at: string;
  ends_at: string;
}

/** Half-open interval overlap: [a.start, a.end) intersects [b.start, b.end). */
export function overlaps(a: Interval, b: Interval): boolean {
  return a.starts_at < b.ends_at && a.ends_at > b.starts_at;
}

/** Returns the busy intervals that clash with the candidate. */
export function findConflicts<T extends Interval>(candidate: Interval, busy: T[]): T[] {
  return busy.filter((b) => overlaps(candidate, b));
}

export interface RankedSlot extends Interval {
  score: number;
  rain_probability: number | null;
  reasons: string[];
}

export interface RankSlotsInput {
  /** Existing bookings at the venue. */
  busy: Interval[];
  /** Inclusive local date range, YYYY-MM-DD. */
  dateFrom: string;
  dateTo: string;
  durationMinutes: number;
  /** Local day window in minutes after midnight (default 09:00–21:00). */
  dayStartMinutes?: number;
  dayEndMinutes?: number;
  stepMinutes?: number;
  timezone: string;
  outdoor: boolean;
  /** Rain probability (0-100) per local date; null when the forecast is unavailable. */
  rainByDay: Map<string, number | null> | null;
  /** Slots starting before this instant are skipped. */
  notBefore: string;
  limit?: number;
  /** At most this many suggestions per day, so results are spread out. */
  perDayLimit?: number;
}

/** Weight of rain probability in the score: 80% rain costs 48 points. */
export const RAIN_WEIGHT = 0.6;
/** Penalty for outdoor slots on days with no forecast (unknown risk). */
export const UNKNOWN_WEATHER_PENALTY = 10;
/** Penalty for slots outside the 10:00–19:00 "comfortable" window. */
export const OFF_HOURS_PENALTY = 5;

/**
 * Enumerates candidate slots in the window, drops any that clash with existing bookings,
 * scores the rest and returns the best first.
 *
 * Score = 100
 *   − rain% × 0.6         (outdoor venues only)
 *   − 10                  (outdoor, no forecast for that day)
 *   − 5                   (starts before 10:00 or ends after 19:00 local)
 * Ties are broken by the earlier start. Returned suggestions never overlap each other.
 */
export function rankSlots(input: RankSlotsInput): RankedSlot[] {
  const {
    dayStartMinutes = 9 * 60,
    dayEndMinutes = 21 * 60,
    stepMinutes = 60,
    limit = 5,
    perDayLimit = 2,
  } = input;
  const candidates: RankedSlot[] = [];

  for (let day = input.dateFrom; day <= input.dateTo; day = addDays(day, 1)) {
    for (let m = dayStartMinutes; m + input.durationMinutes <= dayEndMinutes; m += stepMinutes) {
      const starts_at = zonedToUtc(day, m, input.timezone);
      const ends_at = new Date(Date.parse(starts_at) + input.durationMinutes * 60_000).toISOString();
      if (starts_at < input.notBefore) continue;
      const slot = { starts_at, ends_at };
      if (findConflicts(slot, input.busy).length) continue;

      let score = 100;
      const reasons: string[] = [];
      let rain: number | null = null;
      if (input.outdoor) {
        rain = input.rainByDay?.get(day) ?? null;
        if (rain === null) {
          score -= UNKNOWN_WEATHER_PENALTY;
          reasons.push(`no forecast for ${day} (-${UNKNOWN_WEATHER_PENALTY})`);
        } else {
          const p = Math.round(rain * RAIN_WEIGHT);
          score -= p;
          reasons.push(p === 0 ? `rain ${rain}% (dry)` : `rain ${rain}% (-${p})`);
        }
      }
      const startH = localHour(starts_at, input.timezone);
      const endH = startH + input.durationMinutes / 60;
      if (startH < 10 || endH > 19) {
        score -= OFF_HOURS_PENALTY;
        reasons.push(`outside 10:00-19:00 (-${OFF_HOURS_PENALTY})`);
      }
      if (!reasons.length) reasons.push('free, comfortable hours' + (input.outdoor ? '' : ', indoor venue'));
      candidates.push({ ...slot, score, rain_probability: rain, reasons });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.starts_at.localeCompare(b.starts_at));
  const perDay = new Map<string, number>();
  const out: RankedSlot[] = [];
  for (const c of candidates) {
    const d = localDate(c.starts_at, input.timezone);
    const n = perDay.get(d) ?? 0;
    if (n >= perDayLimit) continue;
    if (out.some((o) => overlaps(o, c))) continue; // suggestions are distinct alternatives
    perDay.set(d, n + 1);
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}
