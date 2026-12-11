import type { FunctionCall, LlmProvider, LlmRequest, LlmResponse, Turn } from './types.js';

/**
 * Deterministic, offline "LLM" for tests and for demos without internet or an API key.
 * It understands a handful of intents and plans the same tool calls a real model would:
 *   "find tech events this week"          -> search_events
 *   "tell me about event #12"             -> get_event_details
 *   "register me for #12" / "...for the garba night" -> (search_events) -> register_for_event
 *   "best slot for a 2h event at the Central Lawn"    -> suggest_best_slot
 *   "show registration analytics"         -> event_analytics
 * After tool results arrive it writes a short summary from the structured data.
 */
export class MockProvider implements LlmProvider {
  readonly name = 'mock';

  async generate(req: LlmRequest): Promise<LlmResponse> {
    const lastUser = [...req.history]
      .reverse()
      .find((t): t is Extract<Turn, { role: 'user' }> => t.role === 'user');
    const msg = (lastUser?.text ?? '').toLowerCase();
    const since = req.history.slice(req.history.lastIndexOf(lastUser!) + 1);
    const results = since
      .filter((t): t is Extract<Turn, { role: 'tool' }> => t.role === 'tool')
      .flatMap((t) => t.results);
    const has = (name: string) => req.tools.some((t) => t.name === name);
    const call = (name: string, args: Record<string, unknown>): LlmResponse => {
      if (!has(name))
        return {
          text: `The ${name} tool is not available to your role (${req.context.role}), so I can't do that.`,
        };
      const c: FunctionCall = { id: `mock-${results.length + 1}`, name, args };
      return { calls: [c] };
    };
    const last = results.at(-1);
    const sc = (last?.response.structuredContent ?? {}) as Record<string, unknown>;
    const failed = last?.response.isError === true;
    const idMatch = /#\s?(\d+)|event (\d+)/.exec(msg);
    const eventId = idMatch ? Number(idMatch[1] ?? idMatch[2]) : undefined;

    // ---- intent: cancel a registration ----
    if (/\b(cancel|unregister|withdraw)\b/.test(msg) && eventId) {
      if (!results.length) return call('cancel_registration', { event_id: eventId });
      return { text: summarize(last!.name, sc, failed, last!.response) };
    }

    // ---- intent: register ----
    if (/\b(register|sign me up|book me|enrol|enroll)\b/.test(msg)) {
      if (!results.length)
        return eventId
          ? call('register_for_event', { event_id: eventId })
          : call('search_events', searchArgs(msg, req.context.today));
      if (last!.name === 'search_events' && !failed) {
        const ev = (sc.events as Array<{ id: number; seats_left: number }> | undefined)?.find(
          (e) => e.seats_left > 0,
        );
        if (!ev) return { text: 'I could not find a matching event with free seats.' };
        return call('register_for_event', { event_id: ev.id });
      }
      return { text: summarize(last!.name, sc, failed, last!.response) };
    }
    if (results.length) return { text: summarize(last!.name, sc, failed, last!.response) };

    // ---- first step for other intents ----
    if (/\b(analytics|stats|statistics|fill rate|dashboard|how many (people )?registered)\b/.test(msg))
      return call('event_analytics', {});
    if (/\b(slot|best time|when should|schedule)\b/.test(msg)) {
      const today = req.context.today;
      return call('suggest_best_slot', {
        venue_id: venueFrom(msg) ?? 6,
        duration_minutes: /(\d+)\s*h/.test(msg) ? Number(/(\d+)\s*h/.exec(msg)![1]) * 60 : 120,
        date_from: addDays(today, 1),
        date_to: addDays(today, 7),
      });
    }
    if (eventId && /\b(detail|about|more|weather|info)\b/.test(msg))
      return call('get_event_details', { event_id: eventId });
    if (/\b(hello|hi|help|what can you do)\b/.test(msg) && !/event/.test(msg)) {
      return {
        text: `Hi ${req.context.userName}! Ask me to find events, show details for an event (#id), or register you. Tools available to you: ${req.tools.map((t) => t.name).join(', ')}.`,
      };
    }
    return call('search_events', searchArgs(msg, req.context.today));
  }
}

const CATEGORIES = ['tech', 'cultural', 'sports', 'workshop', 'placement'];
const VENUES: Array<[RegExp, number]> = [
  [/auditorium/, 1],
  [/seminar hall a/, 2],
  [/seminar hall b/, 3],
  [/lab/, 4],
  [/library/, 5],
  [/lawn/, 6],
  [/sports ground|ground/, 7],
  [/open air|theatre|theater/, 8],
];
const venueFrom = (m: string) => VENUES.find(([re]) => re.test(m))?.[1];
const STOP = new Set([
  'find',
  'show',
  'me',
  'events',
  'event',
  'the',
  'a',
  'an',
  'for',
  'any',
  'are',
  'there',
  'what',
  'which',
  'this',
  'next',
  'week',
  'today',
  'tonight',
  'tomorrow',
  'month',
  'coming',
  'days',
  '7',
  '30',
  'register',
  'sign',
  'up',
  'book',
  'please',
  'to',
  'in',
  'on',
  'at',
  'of',
  'upcoming',
  'campus',
  'is',
  'my',
  'i',
  'want',
  'can',
  'you',
  'enrol',
  'enroll',
  'night',
  'list',
  'all',
  'some',
]);

/** Date phrases a real model would turn into from/to (inclusive, campus-local dates). */
function dateRange(msg: string, today: string): { from: string; to: string } | undefined {
  if (/\btoday\b|\btonight\b/.test(msg)) return { from: today, to: today };
  if (/\btomorrow\b/.test(msg)) return { from: addDays(today, 1), to: addDays(today, 1) };
  if (/\bnext week\b/.test(msg)) return { from: addDays(today, 7), to: addDays(today, 13) };
  if (/\b(this week|coming week|next 7 days)\b/.test(msg)) return { from: today, to: addDays(today, 6) };
  if (/\b(this month|next 30 days)\b/.test(msg)) return { from: today, to: addDays(today, 29) };
  return undefined;
}

function searchArgs(msg: string, today: string): Record<string, unknown> {
  const range = dateRange(msg, today);
  const category = CATEGORIES.find((c) => msg.includes(c));
  const words = msg
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !STOP.has(w) && w !== category);
  return {
    ...(category ? { category } : {}),
    ...(range ?? {}),
    ...(words.length ? { query: words.slice(0, 2).join(' ') } : {}),
    page_size: 6,
  };
}

function addDays(d: string, n: number): string {
  const [y, m, dd] = d.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}

function summarize(
  tool: string,
  sc: Record<string, unknown>,
  failed: boolean,
  response: Record<string, unknown>,
): string {
  if (failed) {
    const err =
      (sc.error as { message?: string } | undefined)?.message ?? String(response.text ?? 'unknown error');
    return `That didn't work: ${err}`;
  }
  switch (tool) {
    case 'search_events': {
      const ev =
        (sc.events as Array<{ id: number; title: string; local_time: string; seats_left: number }>) ?? [];
      if (!ev.length) return 'I found no matching upcoming events. Try another keyword or category.';
      return (
        `I found ${sc.total} event(s). Here are the first ${ev.length}:\n` +
        ev.map((e) => `• #${e.id} ${e.title}: ${e.local_time}, ${e.seats_left} seats left`).join('\n') +
        '\nAsk me for details (e.g. "tell me about #' +
        ev[0]!.id +
        '") or to register.'
      );
    }
    case 'get_event_details': {
      const e = sc.event as {
        id: number;
        title: string;
        local_time: string;
        venue: { name: string };
        seats_left: number;
        weather?: { available: boolean; summary?: string };
      };
      const w = e.weather
        ? e.weather.available
          ? ` Weather: ${e.weather.summary}.`
          : ' Weather forecast unavailable.'
        : '';
      return `#${e.id} ${e.title} is on ${e.local_time} at ${e.venue.name}, ${e.seats_left} seats left.${w}`;
    }
    case 'cancel_registration':
      return sc.status === 'cancelled'
        ? `Cancelled. You're no longer registered for "${sc.event_title}" (${sc.seats_left} seats left).`
        : `You weren't registered for "${sc.event_title}", so nothing changed.`;
    case 'register_for_event':
      return sc.status === 'registered'
        ? `Done! You're registered for "${sc.event_title}" (${sc.seats_left} seats left).`
        : `You were already registered for "${sc.event_title}".`;
    case 'suggest_best_slot': {
      const slots = (sc.slots as Array<{ local_time: string; score: number; reasons: string[] }>) ?? [];
      const v = sc.venue as { name: string };
      return slots.length
        ? `Best slots at ${v.name}:\n` +
            slots
              .slice(0, 3)
              .map((s, i) => `${i + 1}. ${s.local_time} (score ${s.score}: ${s.reasons.join(', ')})`)
              .join('\n')
        : 'No free slot found in that window.';
    }
    case 'event_analytics': {
      const t = sc.totals as { events: number; registrations: number; fill_rate: number };
      return `Across ${t.events} events there are ${t.registrations} registrations (fill rate ${Math.round(t.fill_rate * 100)}%). The dashboard shows the breakdown.`;
    }
    default:
      return 'Done.';
  }
}
