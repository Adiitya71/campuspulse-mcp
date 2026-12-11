/** Time helpers. All stored times are UTC ISO strings; "local" means the campus time zone. */

const dateFmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = dateFmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    dateFmtCache.set(tz, f);
  }
  return f;
}

function parts(d: Date, tz: string) {
  const p = Object.fromEntries(
    fmt(tz)
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { y: +p.year!, m: +p.month!, d: +p.day!, h: +p.hour!, min: +p.minute! };
}

/** Local calendar date (YYYY-MM-DD) of an instant in the given time zone. */
export function localDate(iso: string | Date, tz: string): string {
  const { y, m, d } = parts(new Date(iso), tz);
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Local hour (0-23, fractional minutes) of an instant in the given time zone. */
export function localHour(iso: string | Date, tz: string): number {
  const p = parts(new Date(iso), tz);
  return p.h + p.min / 60;
}

/** Offset (minutes) of the time zone from UTC at the given instant. */
function offsetMinutes(at: Date, tz: string): number {
  const p = parts(at, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
  return Math.round((asUtc - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

/** Converts a local date + minutes-after-midnight in `tz` to a UTC ISO string. */
export function zonedToUtc(date: string, minutesOfDay: number, tz: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const guess = new Date(Date.UTC(y, m - 1, d, 0, minutesOfDay));
  const off = offsetMinutes(guess, tz);
  return new Date(guess.getTime() - off * 60000).toISOString();
}

/** Adds whole days to a YYYY-MM-DD date string. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Canonical UTC ISO form, so stored strings compare correctly. */
export function toIso(input: string | Date): string {
  return new Date(input).toISOString();
}

/** Human-friendly local time, e.g. "Fri 12 Dec, 14:00". */
export function formatLocal(iso: string, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}
