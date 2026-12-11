import '../shared/kit.css';
import './styles.css';
import { startView, toolError, type CallToolResult } from '../shared/app.js';
import { clear, fmtTime, h, localParts, statusBox } from '../shared/dom.js';

interface Slot {
  starts_at: string;
  ends_at: string;
  local_time: string;
  score: number;
  rain_probability: number | null;
  reasons: string[];
}
interface Busy {
  id: number;
  title: string;
  starts_at: string;
  ends_at: string;
}
interface Block {
  starts_at: string;
  ends_at: string;
  label: string;
  kind: 'busy' | 'slot' | 'conflict' | 'created';
  title: string;
}
interface Model {
  heading: string;
  tz: string | undefined;
  days: string[];
  blocks: Block[];
  rain: Map<string, number | null>;
  slots: Slot[];
  note?: string;
}

const START_H = 7;
const END_H = 23;
const HOUR_PX = 28;
const DAYS_PER_PAGE = 7;

const root = document.getElementById('root')!;
const status = statusBox();
const title = h('h1', { text: 'Schedule' });
const legend = h(
  'div',
  { class: 'row legend' },
  h('span', {}, h('span', { class: 'swatch sw-busy' }), 'Booked'),
  h('span', {}, h('span', { class: 'swatch sw-slot' }), 'Suggested slot (#rank)'),
  h('span', {}, h('span', { class: 'swatch sw-conflict' }), 'Conflict'),
);
const nav = h('div', { class: 'row nav' });
const cal = h('div', { class: 'cal' });
const list = h('div');
root.append(title, status.el, legend, nav, cal, list);
status.set('loading', 'Waiting for schedule data…');
let page = 0;

function addDays(d: string, n: number): string {
  const [y, m, dd] = d.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}
function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 31; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Builds the calendar model from suggest_best_slot or create_event results (success or conflict). */
function toModel(r: CallToolResult): Model | string {
  const err = toolError(r);
  const sc = (r.structuredContent ?? {}) as Record<string, unknown>;
  if (err) {
    const d = err.details as {
      timezone?: string;
      requested?: { title: string; venue: { name: string }; starts_at: string; ends_at: string };
      conflicts?: Busy[];
      alternative_slots?: Slot[];
    };
    if (!d.requested) return err.message;
    const tz = d.timezone;
    const day = localParts(d.requested.starts_at, tz).date;
    const blocks: Block[] = [
      ...(d.conflicts ?? []).map((c) => ({
        ...c,
        label: c.title,
        kind: 'busy' as const,
        title: `Booked: ${c.title}`,
      })),
      {
        starts_at: d.requested.starts_at,
        ends_at: d.requested.ends_at,
        label: `Requested: ${d.requested.title}`,
        kind: 'conflict',
        title: 'Your requested time clashes',
      },
      ...(d.alternative_slots ?? []).map((s, i) => ({
        ...s,
        label: `#${i + 1} free`,
        kind: 'slot' as const,
        title: `Alternative ${i + 1}: ${s.local_time}`,
      })),
    ];
    const allDays = blocks.map((b) => localParts(b.starts_at, tz).date).sort();
    return {
      heading: `Conflict at ${d.requested.venue.name}`,
      tz,
      days: dayRange(allDays[0] ?? day, allDays[allDays.length - 1] ?? day),
      blocks,
      rain: new Map(),
      slots: (d.alternative_slots ?? []).map((s) => ({
        ...s,
        rain_probability: null,
        reasons: ['free at this venue'],
      })),
      note: err.message,
    };
  }
  if (Array.isArray(sc.slots)) {
    const s = sc as {
      timezone: string;
      venue: { name: string; outdoor: boolean };
      date_from: string;
      date_to: string;
      slots: Slot[];
      busy: Busy[];
      weather_available: boolean;
      weather_note?: string;
    };
    const rain = new Map<string, number | null>();
    s.slots.forEach((x) => rain.set(localParts(x.starts_at, s.timezone).date, x.rain_probability));
    return {
      heading: `Best slots at ${s.venue.name} (${s.venue.outdoor ? 'outdoor' : 'indoor'})`,
      tz: s.timezone,
      days: dayRange(s.date_from, s.date_to),
      blocks: [
        ...s.busy.map((b) => ({ ...b, label: b.title, kind: 'busy' as const, title: `Booked: ${b.title}` })),
        ...s.slots.map((x, i) => ({
          ...x,
          label: `#${i + 1} · ${x.score}`,
          kind: 'slot' as const,
          title: `Rank ${i + 1}, score ${x.score}: ${x.reasons.join(', ')}`,
        })),
      ],
      rain,
      slots: s.slots,
      ...(s.venue.outdoor && !s.weather_available
        ? { note: s.weather_note ?? 'Forecast unavailable: rain not considered.' }
        : {}),
    };
  }
  if (sc.event) {
    const e = sc.event as {
      title: string;
      venue: { name: string };
      starts_at: string;
      ends_at: string;
      local_time: string;
    };
    const tz = sc.timezone as string | undefined;
    const day = localParts(e.starts_at, tz).date;
    return {
      heading: `Created: ${e.title}`,
      tz,
      days: [day],
      blocks: [
        {
          starts_at: e.starts_at,
          ends_at: e.ends_at,
          label: e.title,
          kind: 'created',
          title: `${e.title} at ${e.venue.name}`,
        },
      ],
      rain: new Map(),
      slots: [],
      note: `Booked ${e.venue.name}, ${e.local_time}.`,
    };
  }
  return 'Unexpected data from the server.';
}

function renderCalendar(m: Model): void {
  clear(cal);
  clear(nav);
  const pages = Math.ceil(m.days.length / DAYS_PER_PAGE);
  page = Math.min(page, pages - 1);
  const days = m.days.slice(page * DAYS_PER_PAGE, (page + 1) * DAYS_PER_PAGE);
  if (pages > 1) {
    const prev = h('button', { class: 'btn', text: '← Earlier', disabled: page === 0 });
    const next = h('button', { class: 'btn', text: 'Later →', disabled: page >= pages - 1 });
    prev.addEventListener('click', () => {
      page--;
      renderCalendar(m);
    });
    next.addEventListener('click', () => {
      page++;
      renderCalendar(m);
    });
    nav.append(prev, h('span', { class: 'muted', text: `Week ${page + 1} of ${pages}` }), next);
  }
  cal.style.setProperty('--days', String(days.length));
  cal.style.setProperty('--hour-px', `${HOUR_PX}px`);
  const height = (END_H - START_H) * HOUR_PX;

  cal.append(h('div', { class: 'cal-head' }));
  for (const d of days) {
    const rain = m.rain.get(d);
    cal.append(
      h(
        'div',
        { class: 'cal-head' },
        fmtTime(`${d}T12:00:00Z`, 'UTC', { weekday: 'short', day: 'numeric', month: 'short' }),
        rain !== undefined && rain !== null
          ? h('span', {
              class: 'rain',
              text: `${rain >= 60 ? '🌧️' : rain >= 30 ? '🌦️' : '☀️'} ${rain}% rain`,
            })
          : null,
      ),
    );
  }
  const hours = h('div', { class: 'hours' });
  hours.style.height = `${height}px`;
  for (let hr = START_H; hr <= END_H; hr += 2) {
    const l = h('div', { class: 'hour-label', text: `${String(hr).padStart(2, '0')}:00` });
    l.style.top = `${(hr - START_H) * HOUR_PX}px`;
    hours.append(l);
  }
  cal.append(hours);
  for (const d of days) {
    const col = h('div', { class: 'day', role: 'group', 'aria-label': d });
    col.style.height = `${height}px`;
    for (const b of m.blocks) {
      const p = localParts(b.starts_at, m.tz);
      if (p.date !== d) continue;
      const end = p.hour + (Date.parse(b.ends_at) - Date.parse(b.starts_at)) / 3_600_000;
      const top = Math.max(0, (p.hour - START_H) * HOUR_PX);
      const bottom = Math.min(height, (end - START_H) * HOUR_PX);
      if (bottom <= 0 || top >= height) continue;
      const el = h('div', {
        class: `block ${b.kind}`,
        title: `${b.title} (${fmtTime(b.starts_at, m.tz, { hour: '2-digit', minute: '2-digit' })}-${fmtTime(b.ends_at, m.tz, { hour: '2-digit', minute: '2-digit' })})`,
        text: b.label,
      });
      el.style.top = `${top}px`;
      el.style.height = `${Math.max(14, bottom - top - 2)}px`;
      col.append(el);
    }
    cal.append(col);
  }
}

function render(m: Model): void {
  page = 0;
  title.textContent = m.heading;
  const conflict = m.blocks.some((b) => b.kind === 'conflict');
  const created = m.blocks.some((b) => b.kind === 'created');
  status.set(conflict ? 'error' : created ? 'ok' : 'info', m.note ?? '');
  renderCalendar(m);
  clear(list);
  if (m.slots.length) {
    const ol = h('ol', { class: 'slots' });
    m.slots.forEach((s) =>
      ol.append(h('li', { text: `${s.local_time}: score ${s.score} (${s.reasons.join(', ')})` })),
    );
    list.append(h('h1', { text: 'Ranked suggestions' }), ol);
  } else if (m.blocks.every((b) => b.kind !== 'created')) {
    list.append(
      h('div', {
        class: 'empty',
        text: 'No free slot in this window. Try a wider date range or different hours.',
      }),
    );
  }
}

startView('schedule', {
  onInput: () => status.set('loading', 'Finding slots…'),
  onResult(r) {
    const m = toModel(r);
    if (typeof m === 'string') status.set('error', m);
    else render(m);
  },
  onConnectError: () => status.set('error', 'Not connected to a host.'),
});
