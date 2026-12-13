import type { AppDeps } from '../context.js';
import { formatLocal } from '../lib/time.js';
import { findSlots } from '../tools/slots.js';

/**
 * Weather-alert job. For every upcoming outdoor event within the forecast window that has registrations, if
 * the forecast says >= 60% rain: tell the organizer (with a better slot suggestion at the same venue) and
 * every registered student. One alert per event per day (table weather_alerts), so running the job every
 * hour does not repeat itself. Weather being unavailable is not an error: nothing is sent.
 */
export const RAIN_ALERT_AT = 60;

export async function runWeatherAlerts(deps: AppDeps): Promise<{ checked: number; alerted: number }> {
  const now = deps.now();
  const tz = deps.config.campus.timezone;
  const today = now.toISOString().slice(0, 10);
  const horizon = new Date(now.getTime() + 7 * 86_400_000).toISOString();
  const { rows } = deps.repos.searchEvents({ from: now.toISOString(), to: horizon, limit: 200, offset: 0 });
  let checked = 0;
  let alerted = 0;
  for (const ev of rows) {
    if (ev.outdoor !== 1 || ev.cancelled_at || ev.registered === 0) continue;
    checked++;
    const w = await deps.weather.forEvent(ev.venue_lat, ev.venue_lon, ev.starts_at).catch(() => undefined);
    if (!w?.available || w.rain_probability == null || w.rain_probability < RAIN_ALERT_AT) continue;
    const fresh = deps.repos.db
      .prepare('INSERT OR IGNORE INTO weather_alerts (event_id, day) VALUES (?, ?)')
      .run(ev.id, today).changes;
    if (!fresh) continue;
    alerted++;
    let suggestion = '';
    try {
      const venue = deps.repos.getVenue(ev.venue_id);
      if (venue) {
        const day = ev.starts_at.slice(0, 10);
        const out = await findSlots(deps, {
          venue,
          dateFrom: day,
          dateTo: new Date(Date.parse(day) + 5 * 86_400_000).toISOString().slice(0, 10),
          durationMinutes: Math.round((Date.parse(ev.ends_at) - Date.parse(ev.starts_at)) / 60_000),
          limit: 3,
        });
        const s = out.slots.find((x) => x.starts_at !== ev.starts_at);
        if (s) suggestion = ` A drier option at the same venue: ${formatLocal(s.starts_at, tz)}.`;
      }
    } catch {
      /* suggestions are a bonus */
    }
    const when = formatLocal(ev.starts_at, tz);
    deps.notifier.enqueue(ev.organizer_id, {
      kind: 'weather_alert',
      title: `Rain forecast for ${ev.title}`,
      body: `${w.rain_probability}% chance of rain on ${when} at ${ev.venue_name}.${suggestion} Consider moving it.`,
      link: '/app/organizer',
      email: true,
      sms: true,
    });
    for (const a of deps.repos.attendees(ev.id))
      deps.notifier.enqueue(a.id, {
        kind: 'weather_alert',
        title: `Rain expected: ${ev.title}`,
        body: `${w.rain_probability}% chance of rain on ${when}. The organizer has been told; check for updates.`,
        link: '/app/my-events',
        email: true,
      });
  }
  await deps.notifier.outbox.flush();
  return { checked, alerted };
}
