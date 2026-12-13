import type { AppDeps } from '../context.js';
import type { EventView } from '../db/types.js';

/**
 * "Recommended for you". A transparent score, not a black box: every point comes with a sentence that is
 * shown to the student ("Because you registered for 3 tech events"). Signals: categories and organizers of
 * the events you registered for before, how full the event is ("filling up"), how soon it starts, and the
 * weather for outdoor events. Events you already joined, cancelled or full events are skipped. With no
 * history (a new account) it falls back to what is popular and soon, and says so.
 */
export interface Recommendation {
  event_id: number;
  score: number;
  reasons: string[];
}

export async function recommend(deps: AppDeps, userId: number, limit = 6): Promise<Recommendation[]> {
  const { repos } = deps;
  const now = deps.now();
  const history = repos.userRegistrations(userId);
  const byCategory = new Map<string, number>();
  const byOrganizer = new Map<number, number>();
  for (const e of history) {
    byCategory.set(e.category, (byCategory.get(e.category) ?? 0) + 1);
    byOrganizer.set(e.organizer_id, (byOrganizer.get(e.organizer_id) ?? 0) + 1);
  }
  const mine = new Set(history.map((e) => e.id));
  const waiting = new Set(
    (
      repos.db.prepare('SELECT event_id FROM waitlist WHERE user_id = ?').all(userId) as Array<{
        event_id: number;
      }>
    ).map((r) => r.event_id),
  );
  const { rows } = repos.searchEvents({ from: now.toISOString(), limit: 200, offset: 0 });
  const scored: Array<Recommendation & { ev: EventView }> = [];
  for (const ev of rows) {
    if (mine.has(ev.id) || waiting.has(ev.id) || ev.cancelled_at || ev.registered >= ev.capacity) continue;
    let score = 0;
    const reasons: string[] = [];
    const cat = byCategory.get(ev.category) ?? 0;
    if (cat) {
      score += Math.min(cat, 4) * 2;
      reasons.push(`Because you registered for ${cat} ${ev.category} event${cat > 1 ? 's' : ''}`);
    }
    const org = byOrganizer.get(ev.organizer_id) ?? 0;
    if (org) {
      score += Math.min(org, 3);
      reasons.push(`You have been to ${org} event${org > 1 ? 's' : ''} by ${ev.organizer_name}`);
    }
    const fill = ev.registered / ev.capacity;
    if (fill >= 0.7) {
      score += 2;
      reasons.push(`Filling up fast: ${Math.round(fill * 100)}% of seats taken`);
    } else if (fill >= 0.4) {
      score += 1;
      reasons.push('Popular with other students');
    }
    const days = (Date.parse(ev.starts_at) - now.getTime()) / 86_400_000;
    if (days <= 7) {
      score += 1.5;
      reasons.push(days < 1.5 ? 'Starting very soon' : 'Happens this week');
    }
    if (ev.outdoor === 1) {
      const w = await deps.weather.forEvent(ev.venue_lat, ev.venue_lon, ev.starts_at).catch(() => undefined);
      if (w?.available && w.rain_probability != null) {
        if (w.rain_probability >= 60) score -= 2;
        else if (w.rain_probability <= 20) {
          score += 0.5;
          reasons.push('Clear weather in the forecast');
        }
      }
    }
    if (!history.length)
      reasons.unshift(
        'Suggested because it is popular and coming up (register for events to get personal picks)',
      );
    if (!reasons.length) reasons.push('Coming up soon on campus');
    scored.push({ event_id: ev.id, score: Math.round(score * 10) / 10, reasons, ev });
  }
  scored.sort((a, b) => b.score - a.score || Date.parse(a.ev.starts_at) - Date.parse(b.ev.starts_at));
  return scored.slice(0, limit).map(({ event_id, score, reasons }) => ({ event_id, score, reasons }));
}
