import '../shared/base.css';
import './styles.css';
import { startView, toolError, type CallToolResult } from '../shared/app.js';
import { clear, h, statusBox } from '../shared/dom.js';

interface Weather {
  available: boolean;
  summary?: string;
  rain_probability?: number | null;
  reason?: string;
}
interface EventItem {
  id: number;
  title: string;
  description: string;
  category: string;
  venue: { id: number; name: string };
  local_time: string;
  capacity: number;
  registered: number;
  seats_left: number;
  outdoor: boolean;
  weather?: Weather;
}
interface SearchResult {
  events: EventItem[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

const CATEGORIES = ['all', 'tech', 'cultural', 'sports', 'workshop', 'placement'] as const;
const state = {
  query: '',
  category: 'all' as (typeof CATEGORIES)[number],
  page: 1,
  data: null as SearchResult | null,
};

const root = document.getElementById('root')!;
const status = statusBox();
const search = h('input', {
  type: 'search',
  placeholder: 'Search events…',
  'aria-label': 'Search events',
  maxlength: 100,
});
const chips = h('div', { class: 'row', role: 'group', 'aria-label': 'Category' });
const grid = h('div', { class: 'grid' });
const pager = h('div', { class: 'row pager' });
root.append(
  h('h1', { text: 'Campus events' }),
  h('div', { class: 'row' }, search, chips),
  status.el,
  grid,
  pager,
);
status.set('loading', 'Waiting for event data…');

for (const c of CATEGORIES) {
  const b = h('button', { class: 'chip cat', 'aria-pressed': String(c === state.category), text: c });
  b.addEventListener('click', () => {
    state.category = c;
    state.page = 1;
    chips.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    void refresh();
  });
  chips.append(b);
}
let debounce: ReturnType<typeof setTimeout> | undefined;
search.addEventListener('input', () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    state.query = search.value.trim();
    state.page = 1;
    void refresh();
  }, 300);
});

function weatherBadge(w: Weather | undefined): HTMLElement | null {
  if (!w) return null;
  if (!w.available) return h('span', { class: 'badge', title: w.reason ?? '', text: '⛅ forecast n/a' });
  const rain = w.rain_probability ?? 0;
  const icon = rain >= 60 ? '🌧️' : rain >= 30 ? '🌦️' : '☀️';
  return h('span', { class: 'badge', title: w.summary ?? '', text: `${icon} ${rain}% rain` });
}

function seatsBadge(e: EventItem): HTMLElement {
  if (e.seats_left <= 0) return h('span', { class: 'badge seats-full', text: 'Full' });
  const cls = e.seats_left / e.capacity < 0.2 ? 'seats-warn' : 'seats-good';
  return h('span', { class: `badge ${cls}`, text: `${e.seats_left} seats left` });
}

function card(e: EventItem): HTMLElement {
  const msg = h('div', { class: 'card-msg', role: 'status', 'aria-live': 'polite' });
  const btn = h('button', {
    class: 'primary',
    text: e.seats_left > 0 ? 'Register' : 'Event full',
    disabled: e.seats_left <= 0,
  });
  const seats = seatsBadge(e);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Registering…';
    msg.className = 'card-msg';
    msg.textContent = '';
    try {
      const r = await app.callServerTool({ name: 'register_for_event', arguments: { event_id: e.id } });
      const err = toolError(r);
      if (err) {
        const full = err.details.reason === 'EVENT_FULL';
        btn.textContent = full ? 'Event full' : 'Register';
        btn.disabled = full;
        msg.className = 'card-msg error';
        msg.textContent = full ? 'Sorry, this event is full.' : err.message;
        return;
      }
      const out = r.structuredContent as { status: string; seats_left: number };
      e.seats_left = out.seats_left;
      seats.replaceWith(seatsBadge(e));
      btn.textContent = out.status === 'registered' ? 'Registered ✓' : 'Already registered';
      msg.className = 'card-msg ok';
      msg.textContent = out.status === 'registered' ? 'You are registered!' : 'You were already registered.';
    } catch {
      btn.disabled = false;
      btn.textContent = 'Register';
      msg.className = 'card-msg error';
      msg.textContent = 'Could not reach the server. Try again.';
    }
  });
  return h(
    'article',
    { class: 'card', 'data-event-id': e.id },
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'badge cat', text: e.category }),
      seats,
      e.outdoor ? weatherBadge(e.weather) : null,
    ),
    h('h2', { text: e.title }),
    h('div', { class: 'meta', text: `${e.local_time} · ${e.venue.name}${e.outdoor ? ' (outdoor)' : ''}` }),
    h('p', { class: 'desc', text: e.description }),
    h('div', { class: 'actions' }, msg, btn),
  );
}

function render(data: SearchResult): void {
  state.data = data;
  clear(grid);
  clear(pager);
  if (!data.events.length) {
    grid.append(h('div', { class: 'empty', text: 'No events match these filters.' }));
    status.set('info', '');
    return;
  }
  data.events.forEach((e) => grid.append(card(e)));
  status.set('info', `${data.total} event(s) · page ${data.page} of ${data.total_pages}`);
  if (data.total_pages > 1) {
    const prev = h('button', { text: '← Prev', disabled: data.page <= 1 });
    const next = h('button', { text: 'Next →', disabled: data.page >= data.total_pages });
    prev.addEventListener('click', () => {
      state.page--;
      void refresh();
    });
    next.addEventListener('click', () => {
      state.page++;
      void refresh();
    });
    pager.append(prev, h('span', { class: 'muted', text: `${data.page}/${data.total_pages}` }), next);
  }
}

function handleResult(r: CallToolResult): void {
  const err = toolError(r);
  if (err) return status.set('error', err.message);
  const data = r.structuredContent as SearchResult | undefined;
  if (!data?.events) return status.set('error', 'Unexpected data from the server.');
  render(data);
}

async function refresh(): Promise<void> {
  status.set('loading', 'Loading events…');
  try {
    const args: Record<string, unknown> = { page: state.page, page_size: 12 };
    if (state.query) args.query = state.query;
    if (state.category !== 'all') args.category = state.category;
    handleResult(await app.callServerTool({ name: 'search_events', arguments: args }));
  } catch {
    status.set('error', 'Could not load events. Check the connection and try again.');
  }
}

const app = startView('events', {
  onInput(args) {
    if (typeof args.query === 'string') search.value = args.query;
    if (typeof args.category === 'string') {
      state.category = args.category as typeof state.category;
      chips
        .querySelectorAll('button')
        .forEach((x) => x.setAttribute('aria-pressed', String(x.textContent === state.category)));
    }
    status.set('loading', 'Loading events…');
  },
  onResult: handleResult,
  onConnectError: () => status.set('error', 'Not connected to a host.'),
});
