import { planManageEvent } from './mockEvents.js';
import { planWaitlist } from './mockWaitlist.js';
import type { FunctionCall, LlmProvider, LlmRequest, LlmResponse, Turn } from './types.js';

/**
 * Deterministic, offline "LLM" for tests and for demos without internet or an API key.
 * It understands a handful of intents and plans the same tool calls a real model would:
 *   "find tech events this week"          -> search_events
 *   "tell me about event #12"             -> get_event_details
 *   "register me for #12" / "...for the garba night" -> (search_events) -> register_for_event
 *   "cancel my registration for the garba night"      -> search_events -> cancel_registration (yours only)
 *   "my events" / "my registrations" / "what am I registered for" / "/mine" -> my_registrations
 *   "create an event Hack Night on 20 Dec at 6pm at the Central Lawn, tech, capacity 120"
 *                                         -> create_event (asks for whatever is missing first)
 *   "change event #12 capacity to 80" / "cancel event #12" (then "yes")  -> update_event / cancel_event (see mockEvents.ts)
 *   "join the waitlist for #12" / "leave the waitlist for #12" / "check in user 7 to event 12"  (see mockWaitlist.ts)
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

    // ---- intent: create an event (organizer / admin) ----
    const draft = createDraft(req.history, req.context.today, req.context.tz ?? 'Asia/Kolkata');
    if (draft) {
      if (!has('create_event')) return call('create_event', {}); // the "not available to your role" answer
      if (results.length) return { text: summarize(last!.name, sc, failed, last!.response) };
      if (draft.missing.length) return { text: askForMissing(draft) };
      return call('create_event', draft.args);
    }

    // ---- intents: waitlist and check-in (before event cancel, which also reacts to "cancel") ----
    const queued = planWaitlist({
      msg,
      eventId,
      history: req.history,
      results,
      has,
      call,
      tz: req.context.tz ?? 'Asia/Kolkata',
    });
    if (queued) return queued;

    // ---- intents: edit or cancel an event (organizer / admin) ----
    const managed = planManageEvent({
      msg,
      eventId,
      history: req.history,
      results,
      has,
      call,
      tz: req.context.tz ?? 'Asia/Kolkata',
    });
    if (managed) return managed;

    // ---- intent: cancel a registration ----
    if (/\b(cancel|unregister|withdraw)\b/.test(msg)) {
      if (eventId) {
        if (!results.length) return call('cancel_registration', { event_id: eventId });
        return { text: summarize(last!.name, sc, failed, last!.response) };
      }
      // By name: look the event up, then cancel the one the user is actually registered for.
      if (!results.length)
        return call('search_events', { ...searchArgs(msg, req.context.today), page_size: 20 });
      if (last!.name === 'search_events' && !failed) {
        const mine = (
          (sc.events as Array<{
            id: number;
            title: string;
            local_time: string;
            registered_by_me?: boolean;
          }>) ?? []
        ).filter((e) => e.registered_by_me);
        if (!mine.length)
          return {
            text: "You're not registered for any matching upcoming event, so there is nothing to cancel.",
          };
        return call('cancel_registration', { event_id: mine[0]!.id }); // the soonest one
      }
      // Several matches: the soonest was cancelled above; say what is left so nothing is a surprise.
      const found = results.find((r) => r.name === 'search_events')?.response.structuredContent as
        | { events?: Array<{ id: number; title: string; local_time: string; registered_by_me?: boolean }> }
        | undefined;
      const rest = (found?.events ?? []).filter((e) => e.registered_by_me).slice(1);
      const note = rest.length
        ? `\nYou're still registered for ${rest.map((e) => `#${e.id} ${e.title} (${e.local_time})`).join(', ')}. Say "cancel #${rest[0]!.id}" to cancel that one too.`
        : '';
      return { text: summarize(last!.name, sc, failed, last!.response) + note };
    }

    // ---- intent: my registered events ----
    if (
      /\b(my (registered )?events|my registrations|my bookings|registered (events|for)|what am i (registered|signed up) (for|to))\b|^\/mine\b/.test(
        msg,
      )
    ) {
      if (!results.length) return call('my_registrations', {});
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
export const venueFrom = (m: string) => VENUES.find(([re]) => re.test(m))?.[1];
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
  'cancel',
  'registration',
  'registrations',
  'unregister',
  'withdraw',
  'from',
  'booking',
  'spot',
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
    case 'my_registrations': {
      const ev =
        (sc.events as Array<{
          id: number;
          title: string;
          local_time: string;
          venue: { name: string };
          seats_left: number;
        }>) ?? [];
      if (!ev.length) return 'You have no registrations yet. Ask me to show events to find something.';
      return (
        `You are registered for ${ev.length} upcoming event(s):\n` +
        ev.map((e) => `• #${e.id} ${e.title}: ${e.local_time}, ${e.venue.name}`).join('\n') +
        '\nSay e.g. "cancel #' +
        ev[0]!.id +
        '" to cancel one.'
      );
    }
    case 'create_event': {
      const e = sc.event as {
        id: number;
        title: string;
        local_time: string;
        venue: { name: string };
        capacity: number;
      };
      return `Created #${e.id} "${e.title}" on ${e.local_time} at ${e.venue.name}, capacity ${e.capacity}.`;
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

// ---------------------------------------------------------------------------------------------------------
// Creating an event from a sentence (what a real model does with the create_event schema)
// ---------------------------------------------------------------------------------------------------------
const CREATE_RE = /\b(create|add|schedule|organi[sz]e|host|set up|plan)\b[^.?!]*\bevent\b/i;
const ASK_MARKER = 'To create the event I still need';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

interface Draft {
  fields: {
    title?: string;
    category?: string;
    venue_id?: number;
    date?: string;
    time?: string;
    capacity?: number;
    duration_minutes: number;
  };
  missing: string[];
  args: Record<string, unknown>;
}

/** The create request this turn belongs to, or undefined. Follow-ups answer our "still need" question. */
function createDraft(history: Turn[], today: string, tz: string): Draft | undefined {
  const users = history.flatMap((t, i) => (t.role === 'user' ? [{ i, text: t.text }] : []));
  const cur = users.at(-1);
  if (!cur) return undefined;
  const prevModel = [...history.slice(0, cur.i)].reverse().find((t) => t.role === 'model' && t.text);
  const answering = prevModel?.role === 'model' && prevModel.text?.startsWith(ASK_MARKER) === true;
  if (!CREATE_RE.test(cur.text) && !answering) return undefined;
  if (!answering && /\b(slot|best time|when should)\b/i.test(cur.text)) return undefined; // that is suggest_best_slot
  // The segment: from the message that asked to create, to now.
  let from = users.length - 1;
  while (from > 0 && !CREATE_RE.test(users[from]!.text)) from--;
  const texts = users.slice(from).map((u) => u.text);
  const all = texts.join('. ');
  const low = all.toLowerCase();

  const title = titleFrom(texts[0]!, all);
  // Words in the title ("AI Lab", "Sports Quiz") must not be read as a venue, category or date.
  const body = title ? low.split(title.toLowerCase()).join(' ') : low;
  const fields: Draft['fields'] = { duration_minutes: durationFrom(body) };
  fields.title = title;
  fields.category = CATEGORIES.find((c) => new RegExp(`\\b${c}\\b`).test(body));
  fields.venue_id = venueFrom(body);
  fields.date = dateFrom(body, today);
  fields.time = timeFrom(body);
  fields.capacity = capacityFrom(body);
  // A bare answer to the last question: "120", or just a title.
  const reply = texts.length > 1 ? texts.at(-1)!.trim() : '';
  if (reply) {
    if (fields.capacity === undefined && /^\d{1,5}$/.test(reply)) fields.capacity = Number(reply);
    if (!fields.title && reply.length >= 3 && reply.length <= 120 && !/\d/.test(reply)) fields.title = reply;
  }

  const labels: Array<[keyof Draft['fields'], string]> = [
    ['title', 'title'],
    ['category', 'category (tech, cultural, sports, workshop or placement)'],
    ['date', 'date'],
    ['time', 'start time'],
    ['venue_id', 'venue'],
    ['capacity', 'capacity'],
  ];
  const missing = labels.filter(([k]) => fields[k] === undefined).map(([, l]) => l);
  const args = missing.length
    ? {}
    : {
        title: fields.title,
        category: fields.category,
        venue_id: fields.venue_id,
        starts_at: `${fields.date}T${fields.time}:00${offsetFor(tz, fields.date!)}`,
        duration_minutes: fields.duration_minutes,
        capacity: fields.capacity,
      };
  return { fields, missing, args };
}

function askForMissing(d: Draft): string {
  const f = d.fields;
  const have = [
    f.title && `title "${f.title}"`,
    f.category && `category ${f.category}`,
    f.date && `date ${f.date}`,
    f.time && `time ${f.time}`,
    f.venue_id && `venue #${f.venue_id}`,
    f.capacity && `capacity ${f.capacity}`,
  ].filter(Boolean);
  return (
    `${ASK_MARKER}: ${d.missing.join(', ')}.` +
    (have.length ? ` So far I have ${have.join(', ')}.` : '') +
    ' Reply with the missing details (one message is fine).'
  );
}

const STOP_TITLE =
  /[,;]|\s+(?:on|at|in|from|with|for|capacity|seats|starting|starts|category|date|venue|tomorrow|today|next|this)\b|\s+\d{4}-\d{2}-\d{2}|\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\s+\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;

function titleFrom(first: string, all: string): string | undefined {
  const quoted = /["“”']([^"“”']{3,120})["“”']/.exec(all);
  if (quoted) return quoted[1]!.trim();
  const labelled = /\b(?:title|name)\s*[:=]\s*([^,;.\n]{3,120})/i.exec(all);
  if (labelled) return labelled[1]!.trim();
  const m =
    /\b(?:create|add|schedule|organi[sz]e|host|set up|plan)\s+(?:an?\s+|the\s+|new\s+)*(?:[\w-]+\s+){0,2}?event\b\s*(?:called|named|titled|:|-)?\s*(.*)$/i.exec(
      first,
    );
  if (!m) return undefined;
  const rest = m[1]!.replace(/^(?:called|named|titled)\s+/i, '').trim();
  const cut = STOP_TITLE.exec(rest);
  const title = (cut ? rest.slice(0, cut.index) : rest).replace(/[.\s]+$/, '').trim();
  return title.length >= 3 ? title : undefined;
}

function durationFrom(low: string): number {
  const h = /(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)\b/.exec(low);
  if (h) return Math.round(Number(h[1]) * 60);
  const mi = /(\d+)\s*(?:min|mins|minutes)\b/.exec(low);
  return mi ? Number(mi[1]) : 120;
}

function capacityFrom(low: string): number | undefined {
  const a = /\b(?:capacity|seats|limit|max(?:imum)?|up to)\s*(?:of|is|:)?\s*(\d{1,5})\b/.exec(low);
  if (a) return Number(a[1]);
  const b = /\b(\d{1,5})\s*(?:people|seats|attendees|students|participants|capacity)\b/.exec(low);
  return b ? Number(b[1]) : undefined;
}

export function timeFrom(low: string): string | undefined {
  const ap = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/.exec(low);
  if (ap) {
    let h = Number(ap[1]) % 12;
    if (ap[3] === 'pm') h += 12;
    return `${String(h).padStart(2, '0')}:${ap[2] ?? '00'}`;
  }
  const hm = /(?<![\d-])([01]?\d|2[0-3]):([0-5]\d)(?!\d)/.exec(low);
  return hm ? `${hm[1]!.padStart(2, '0')}:${hm[2]}` : undefined;
}

function dateFrom(low: string, today: string): string | undefined {
  const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(low);
  if (iso) return iso[0];
  const year = Number(today.slice(0, 4));
  const fix = (mo: number, d: number, y?: number): string => {
    let yy = y ?? year;
    let s = `${yy}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (!y && s < today) {
      yy++;
      s = `${yy}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
    return s;
  };
  const mon = MONTHS.join('|');
  const dm = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${mon})[a-z]*(?:,?\\s+(\\d{4}))?`).exec(low);
  if (dm) return fix(MONTHS.indexOf(dm[2]!), Number(dm[1]), dm[3] ? Number(dm[3]) : undefined);
  const md = new RegExp(`\\b(${mon})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`).exec(low);
  if (md) return fix(MONTHS.indexOf(md[1]!), Number(md[2]), md[3] ? Number(md[3]) : undefined);
  if (/\btomorrow\b/.test(low)) return addDays(today, 1);
  if (/\btoday\b/.test(low)) return today;
  const wd = WEEKDAYS.find((w) => new RegExp(`\\b${w}\\b`).test(low));
  if (wd) {
    const now = new Date(`${today}T12:00:00Z`).getUTCDay();
    const delta = (WEEKDAYS.indexOf(wd) - now + 7) % 7 || 7;
    return addDays(today, delta);
  }
  return undefined;
}

/** "+05:30" for a campus-local date (the tool wants an ISO time with an offset). */
export function offsetFor(tz: string, date: string): string {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
    .formatToParts(new Date(`${date}T12:00:00Z`))
    .find((p) => p.type === 'timeZoneName')?.value;
  const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(part ?? '');
  return m ? `${m[1]}${m[2]!.padStart(2, '0')}:${m[3] ?? '00'}` : '+00:00';
}
