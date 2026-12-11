import { describe, expect, it } from 'vitest';
import { findConflicts, overlaps, rankSlots } from '../../server/src/services/scheduling.js';
import { localDate, localHour, zonedToUtc } from '../../server/src/lib/time.js';
import { TZ } from '../helpers.js';

const iv = (s: string, e: string) => ({ starts_at: s, ends_at: e });

describe('overlaps / findConflicts', () => {
  it('uses half-open intervals', () => {
    const a = iv('2026-12-20T10:00:00.000Z', '2026-12-20T11:00:00.000Z');
    expect(overlaps(a, iv('2026-12-20T10:30:00.000Z', '2026-12-20T11:30:00.000Z'))).toBe(true);
    expect(overlaps(a, iv('2026-12-20T09:00:00.000Z', '2026-12-20T12:00:00.000Z'))).toBe(true); // contains
    expect(overlaps(a, iv('2026-12-20T11:00:00.000Z', '2026-12-20T12:00:00.000Z'))).toBe(false); // back-to-back
    expect(overlaps(a, iv('2026-12-20T09:00:00.000Z', '2026-12-20T10:00:00.000Z'))).toBe(false);
  });
  it('returns only the clashing bookings', () => {
    const busy = [
      iv('2026-12-20T08:00:00.000Z', '2026-12-20T09:00:00.000Z'),
      iv('2026-12-20T10:30:00.000Z', '2026-12-20T12:00:00.000Z'),
    ];
    expect(findConflicts(iv('2026-12-20T10:00:00.000Z', '2026-12-20T11:00:00.000Z'), busy)).toEqual([
      busy[1],
    ]);
  });
});

describe('rankSlots', () => {
  const base = {
    busy: [],
    dateFrom: '2026-12-20',
    dateTo: '2026-12-22',
    durationMinutes: 120,
    timezone: TZ,
    notBefore: '2026-12-01T00:00:00.000Z',
  };

  it('indoor: prefers comfortable hours, earliest first, max 2 per day', () => {
    const slots = rankSlots({ ...base, outdoor: false, rainByDay: null, limit: 6 });
    expect(slots).toHaveLength(6);
    expect(slots.every((s) => s.score === 100)).toBe(true);
    expect(localHour(slots[0]!.starts_at, TZ)).toBe(10);
    const perDay = new Map<string, number>();
    slots.forEach((s) =>
      perDay.set(localDate(s.starts_at, TZ), (perDay.get(localDate(s.starts_at, TZ)) ?? 0) + 1),
    );
    expect([...perDay.values()].every((n) => n <= 2)).toBe(true);
  });

  it('outdoor: penalizes rain proportionally and unknown forecasts by 10', () => {
    const rain = new Map<string, number | null>([
      ['2026-12-20', 80],
      ['2026-12-21', 10],
    ]);
    const slots = rankSlots({ ...base, outdoor: true, rainByDay: rain, limit: 6 });
    expect(localDate(slots[0]!.starts_at, TZ)).toBe('2026-12-21');
    expect(slots[0]!.score).toBe(94); // 100 - 10*0.6
    const unknownDay = slots.find((s) => localDate(s.starts_at, TZ) === '2026-12-22')!;
    expect(unknownDay.score).toBe(90);
    const rainy = slots.find((s) => localDate(s.starts_at, TZ) === '2026-12-20')!;
    expect(rainy.score).toBe(52); // 100 - 48
    expect(rainy.reasons.join()).toMatch(/rain 80%/);
  });

  it('skips slots that clash or start in the past', () => {
    const busy = [iv(zonedToUtc('2026-12-20', 9 * 60, TZ), zonedToUtc('2026-12-20', 21 * 60, TZ))];
    const slots = rankSlots({
      ...base,
      busy,
      outdoor: false,
      rainByDay: null,
      limit: 20,
      perDayLimit: 20,
      notBefore: zonedToUtc('2026-12-21', 15 * 60, TZ),
    });
    expect(slots.some((s) => localDate(s.starts_at, TZ) === '2026-12-20')).toBe(false);
    expect(slots.every((s) => s.starts_at >= zonedToUtc('2026-12-21', 15 * 60, TZ))).toBe(true);
  });

  it('never returns overlapping suggestions', () => {
    const slots = rankSlots({ ...base, outdoor: false, rainByDay: null, limit: 10, perDayLimit: 10 });
    for (const a of slots) for (const b of slots) if (a !== b) expect(overlaps(a, b)).toBe(false);
  });

  it('respects the daily window and duration', () => {
    const slots = rankSlots({
      ...base,
      outdoor: false,
      rainByDay: null,
      dayStartMinutes: 18 * 60,
      dayEndMinutes: 21 * 60,
      durationMinutes: 180,
      limit: 10,
    });
    expect(slots).toHaveLength(3); // one 18:00-21:00 slot per day
    expect(slots.every((s) => localHour(s.starts_at, TZ) === 18)).toBe(true);
  });
});
