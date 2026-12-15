/**
 * Events view (ui://campuspulse/events.html), two modes:
 * - board (search_events): filters (category, day, free seats), sort, cards with a date block,
 *   category chip, weather badge, animated seat meter and optimistic Register / Cancel;
 * - detail (get_event_details, or "Details" on a card): hero, timeline, forecast strip with an
 *   outdoor-risk indicator, seats ring, Register / Cancel, attendee avatars (admins/organizer only).
 * Renders the pushed tool result instantly; actions go through app.callServerTool (same user + RBAC).
 */
import '../shared/kit.css';
import './styles.css';
import { startView, toolError, type CallToolResult } from '../shared/app.js';
import { clear, h, localParts, s } from '../shared/dom.js';
import { weatherChip } from '../../../server/src/lib/weatherChip.js';
import { catColor, cssVar, emptyState, errorState, ico, meter, seatColor, toast } from '../shared/kit.js';

interface Weather {
  available: boolean;
  summary?: string;
  rain_probability?: number | null;
  temp_min_c?: number | null;
  temp_max_c?: number | null;
  reason?: string;
}
interface Ev {
  id: number;
  title: string;
  description: string;
  category: string;
  venue: { name: string };
  organizer?: { name: string };
  starts_at: string;
  ends_at: string;
  local_time: string;
  capacity: number;
  registered: number;
  seats_left: number;
  outdoor: boolean;
  weather?: Weather;
  registered_by_me?: boolean;
}
interface Search {
  events: Ev[];
  page: number;
  total: number;
  total_pages: number;
}
interface Detail {
  event: Ev;
  registered_by_me: boolean;
  registration_open: boolean;
  attendees?: Array<{ id: number; name: string }>;
}

const CATS = ['all', 'tech', 'cultural', 'sports', 'workshop', 'placement'];
const DAYS: Array<[string, string]> = [
  ['any', 'Any day'],
  ['today', 'Today'],
  ['week', 'Next 7 days'],
  ['weekend', 'Weekend'],
];
let TZ: string | undefined; // campus time zone, sent by the server with every result
const st = {
  q: '',
  cat: 'all',
  day: 'any',
  free: false,
  sort: 'soon',
  page: 1,
  data: null as Search | null,
  mode: 'board' as 'board' | 'mine', // 'mine' = the personal list (my_registrations)
  now: Date.now(),
};

const root = document.getElementById('root')!;
const app = startView('events', {
  onInput(a) {
    if (typeof a.event_id === 'number' && a.query === undefined) return skeleton(true);
    if (typeof a.query === 'string') st.q = a.query;
    if (typeof a.category === 'string') st.cat = a.category;
    skeleton(false);
  },
  onResult: (r) => show(r),
  onConnectError: () =>
    root.replaceChildren(errorState('Not connected', 'This view needs a host to load events.')),
});

// ---------------- shared bits ----------------
const fmt = (iso: string, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: TZ, ...o }).format(new Date(iso));
/** The weather chip every card carries: forecast, "Indoor", or "Forecast not available" (see weatherChip.ts). */
function weatherBadge(e: Pick<Ev, 'outdoor' | 'weather'>): HTMLElement {
  const c = weatherChip(e);
  return h(
    'span',
    {
      class: 'wx-chip',
      'data-kind': c.kind,
      'data-weather': c.condition ?? undefined,
      title: c.label,
      role: 'img',
      'aria-label': c.label,
    },
    ico(c.icon, 12),
    c.text,
  );
}
function catChip(c: string): HTMLElement {
  const d = h('i', { class: 'dot' });
  cssVar(d, '--c', catColor(c));
  return h('span', { class: 'badge cat' }, d, c);
}
const seatsText = (e: Ev) => (e.seats_left <= 0 ? 'Full' : `${e.seats_left} of ${e.capacity} seats left`);

/** Register / cancel with an optimistic update; reverts on error. */
async function act(e: Ev, cancel: boolean, redraw: () => void): Promise<void> {
  const prev = { left: e.seats_left, mine: e.registered_by_me };
  // In "My events" a cancel removes the row: wait for the server, then reload the list (no optimistic flip).
  const mineList = st.mode === 'mine' && cancel;
  if (!mineList) {
    e.registered_by_me = !cancel;
    e.seats_left += cancel ? 1 : -1;
    redraw();
  }
  try {
    const r = await app.callServerTool({
      name: cancel ? 'cancel_registration' : 'register_for_event',
      arguments: { event_id: e.id },
    });
    const err = toolError(r);
    if (err)
      throw new Error(err.details.reason === 'EVENT_FULL' ? 'Sorry, this event is full.' : err.message);
    const out = r.structuredContent as { status: string; seats_left: number };
    e.seats_left = out.seats_left;
    e.registered_by_me = !cancel;
    if (!mineList) redraw();
    toast(
      cancel
        ? out.status === 'cancelled'
          ? `Cancelled: ${e.title}`
          : 'You were not registered.'
        : out.status === 'registered'
          ? `Registered for ${e.title}`
          : 'You were already registered.',
      out.status === 'cancelled' || out.status === 'registered' ? 'ok' : 'info',
    );
    if (mineList) void load('my_registrations', {}); // refresh the list
  } catch (x) {
    e.seats_left = prev.left;
    e.registered_by_me = prev.mine;
    if (!mineList) redraw();
    toast((x as Error).message || 'Could not reach the server.', 'err');
  }
}

/** After a redraw replaced the focused button, put focus on the (new) primary action. */
function focusAction(scope: HTMLElement): void {
  scope.querySelector<HTMLElement>('.btn.done, .btn.primary:not([disabled])')?.focus();
}

function actionButton(e: Ev, redraw: () => void, open = true): HTMLButtonElement {
  const mine = !!e.registered_by_me;
  const full = !mine && e.seats_left <= 0;
  if (full && open) return waitlistButton(e);
  const b = h('button', {
    class: `btn ${mine ? 'done' : 'primary'}`,
    text: mine ? 'Registered ✓' : full ? 'Full' : 'Register',
    disabled: !mine && (full || !open),
    'aria-label': mine ? `Registered for ${e.title}` : `Register for ${e.title}`,
  });
  if (!mine) b.addEventListener('click', () => void act(e, false, redraw));
  return b;
}

/** A full event offers the waitlist: the server registers the first person in line when a seat opens. */
function waitlistButton(e: Ev): HTMLButtonElement {
  const b = h('button', {
    class: 'btn primary',
    text: 'Join waitlist',
    'aria-label': `Join the waitlist for ${e.title}`,
  });
  b.addEventListener('click', () => {
    b.disabled = true;
    void (async () => {
      try {
        const r = await app.callServerTool({ name: 'join_waitlist', arguments: { event_id: e.id } });
        const err = toolError(r);
        if (err) throw new Error(err.message);
        const out = r.structuredContent as { position: number | null; size: number };
        b.textContent = `Waitlist #${out.position ?? '?'} ✓`;
        b.className = 'btn done';
        toast(`You are number ${out.position} of ${out.size} on the waitlist.`, 'ok');
      } catch (x) {
        b.disabled = false;
        toast(x instanceof Error ? x.message : String(x), 'err');
      }
    })();
  });
  return b;
}
function cancelButton(e: Ev, redraw: () => void): HTMLButtonElement {
  const b = h('button', {
    class: 'btn danger',
    text: 'Cancel',
    'aria-label': `Cancel registration for ${e.title}`,
  });
  b.addEventListener('click', () => void act(e, true, redraw));
  return b;
}

function skeleton(detail: boolean): void {
  const grid = h('div', { class: detail ? '' : 'grid', 'aria-busy': 'true', 'aria-label': 'Loading' });
  for (let i = 0; i < (detail ? 1 : 3); i++)
    grid.append(h('div', { class: `skel ${detail ? 'sk-hero' : 'sk-card'}` }));
  root.replaceChildren(h('div', { class: 'skel sk-line' }), grid);
}

function show(r: CallToolResult): void {
  const err = toolError(r);
  if (err)
    return void root.replaceChildren(errorState('Could not load events', err.message, () => void browse()));
  const sc = r.structuredContent as (Partial<Search & Detail> & { timezone?: string }) | undefined;
  if (sc?.timezone) TZ = sc.timezone;
  if (sc?.event) return detail(sc as Detail);
  if (sc?.events && (sc as { scope?: string }).scope === 'mine') return mine(sc.events);
  if (sc?.events) {
    st.mode = 'board';
    st.data = sc as Search;
    return board();
  }
  root.replaceChildren(
    errorState('Unexpected data', 'The server sent a result this view does not understand.'),
  );
}

async function load(name: string, args: Record<string, unknown>): Promise<void> {
  try {
    show(await app.callServerTool({ name, arguments: args }));
  } catch {
    root.replaceChildren(
      errorState('Connection problem', 'Could not reach the server.', () => void load(name, args)),
    );
  }
}
const browse = () => {
  const a: Record<string, unknown> = { page: st.page, page_size: 12 };
  if (st.q) a.query = st.q;
  if (st.cat !== 'all') a.category = st.cat;
  return load('search_events', a);
};

// ---------------- board ----------------
const inDay = (e: Ev): boolean => {
  if (st.day === 'any') return true;
  const d = localParts(e.starts_at, TZ).date;
  const today = localParts(new Date(st.now).toISOString(), TZ).date;
  if (st.day === 'today') return d === today;
  const days = (Date.parse(d) - Date.parse(today)) / 864e5;
  if (st.day === 'week') return days >= 0 && days < 7;
  const wd = new Date(`${d}T12:00:00Z`).getUTCDay();
  return days >= 0 && days < 7 && (wd === 0 || wd === 6);
};

function board(): void {
  const data = st.data!;
  const search = h('input', {
    class: 'input search',
    type: 'search',
    placeholder: 'Search events…',
    'aria-label': 'Search events',
    maxlength: 100,
    value: st.q,
  });
  let t: ReturnType<typeof setTimeout>;
  search.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      st.q = search.value.trim();
      st.page = 1;
      void browse();
    }, 300);
  });
  const sort = h('select', { class: 'input', 'aria-label': 'Sort events' });
  for (const [v, l] of [
    ['soon', 'Soonest first'],
    ['seats', 'Most seats left'],
    ['az', 'Title A–Z'],
  ])
    sort.append(h('option', { value: v!, text: l!, selected: v === st.sort }));
  sort.addEventListener('change', () => {
    st.sort = sort.value;
    draw();
  });

  const cats = h('div', { class: 'row', role: 'group', 'aria-label': 'Category' });
  for (const c of CATS) {
    const b = h(
      'button',
      { class: 'chip cap', 'aria-pressed': String(c === st.cat) },
      c === 'all' ? null : h('i', { class: 'dot' }),
      c,
    );
    if (c !== 'all') cssVar(b.firstElementChild as HTMLElement, '--c', catColor(c));
    b.addEventListener('click', () => {
      st.cat = c;
      st.page = 1;
      void browse();
    });
    cats.append(b);
  }
  const days = h('div', { class: 'row', role: 'group', 'aria-label': 'Day' });
  for (const [v, l] of DAYS) {
    const b = h('button', { class: 'chip', 'aria-pressed': String(v === st.day), text: l });
    b.addEventListener('click', () => {
      st.day = v;
      days.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      draw();
    });
    days.append(b);
  }
  const free = h('button', { class: 'chip', 'aria-pressed': String(st.free), text: 'Free seats' });
  free.addEventListener('click', () => {
    st.free = !st.free;
    free.setAttribute('aria-pressed', String(st.free));
    draw();
  });
  days.append(free);

  const count = h('span', { class: 'muted count', role: 'status' });
  const grid = h('div', { class: 'grid' });
  const pager = h('div', { class: 'row pager' });
  root.replaceChildren(
    h(
      'div',
      { class: 'head' },
      h('div', {}, h('h1', { text: 'Campus events' }), count),
      h('div', { class: 'row' }, search, sort),
    ),
    h('div', { class: 'filters' }, cats, days),
    grid,
    pager,
  );

  function draw(): void {
    const list = data.events.filter((e) => inDay(e) && (!st.free || e.seats_left > 0));
    list.sort((a, b) =>
      st.sort === 'seats'
        ? b.seats_left - a.seats_left
        : st.sort === 'az'
          ? a.title.localeCompare(b.title)
          : a.starts_at.localeCompare(b.starts_at),
    );
    count.textContent = `${list.length} of ${data.total} event${data.total === 1 ? '' : 's'}${data.total_pages > 1 ? ` · page ${data.page} of ${data.total_pages}` : ''}`;
    clear(grid);
    if (!list.length) grid.append(emptyState('No events match', 'Try another category, day or search.'));
    for (const e of list) grid.append(card(e));
    clear(pager);
    if (data.total_pages > 1) {
      for (const [label, d] of [
        ['← Previous', -1],
        ['Next →', 1],
      ] as const) {
        const b = h('button', {
          class: 'btn',
          text: label,
          disabled: d < 0 ? data.page <= 1 : data.page >= data.total_pages,
        });
        b.addEventListener('click', () => {
          st.page = data.page + d;
          void browse();
        });
        pager.append(b);
      }
    }
  }
  draw();
}

// ---------------- my events ----------------
function mine(events: Ev[]): void {
  st.mode = 'mine';
  const browseBtn = h('button', { class: 'btn primary', text: 'Browse events' });
  browseBtn.addEventListener('click', () => {
    st.mode = 'board';
    skeleton(false);
    void browse();
  });
  if (!events.length) {
    root.replaceChildren(
      h('div', { class: 'head' }, h('div', {}, h('h1', { text: 'My events' }))),
      h(
        'div',
        { class: 'state', role: 'status' },
        ico('cal', 22),
        h('strong', { text: 'You have no registrations yet' }),
        h('span', { text: 'Find something you like and register in one click.' }),
        browseBtn,
      ),
    );
    return;
  }
  const grid = h('div', { class: 'grid' });
  for (const e of events) grid.append(card(e));
  root.replaceChildren(
    h(
      'div',
      { class: 'head' },
      h(
        'div',
        {},
        h('h1', { text: 'My events' }),
        h('span', {
          class: 'muted count',
          role: 'status',
          text: `${events.length} upcoming registration${events.length === 1 ? '' : 's'}`,
        }),
      ),
      browseBtn,
    ),
    grid,
  );
}

function card(e: Ev): HTMLElement {
  const el = h('article', {
    class: 'card lift ev wx-edge',
    'data-event-id': e.id,
    'data-weather': weatherChip(e).condition ?? undefined,
    'aria-label': e.title,
  });
  const redraw = () => {
    const hadFocus = el.contains(document.activeElement);
    const next = card(e);
    el.replaceWith(next);
    if (hadFocus) focusAction(next); // keep the keyboard user's place
  };
  const details = h('button', { class: 'btn', text: 'Details', 'aria-label': `Details for ${e.title}` });
  details.addEventListener('click', () => {
    skeleton(true);
    void load('get_event_details', { event_id: e.id });
  });
  el.append(
    h(
      'div',
      { class: 'ev-top' },
      h(
        'div',
        { class: 'date', 'aria-hidden': 'true' },
        h('span', { text: fmt(e.starts_at, { month: 'short' }) }),
        h('b', { text: fmt(e.starts_at, { day: 'numeric' }) }),
        h('span', { text: fmt(e.starts_at, { weekday: 'short' }) }),
      ),
      h('div', { class: 'row tags' }, catChip(e.category), weatherBadge(e)),
    ),
    h('h2', { text: e.title }),
    h(
      'p',
      { class: 'muted meta' },
      `${fmt(e.starts_at, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} · ${e.venue.name}${e.outdoor ? ' · outdoor' : ''}`,
    ),
    h(
      'div',
      { class: 'seats' },
      meter(
        e.registered / e.capacity,
        seatColor(e.seats_left, e.capacity),
        `${e.registered} of ${e.capacity} seats taken`,
      ),
      h('span', { class: 'muted', text: seatsText(e) }),
    ),
    h(
      'div',
      { class: 'actions' },
      details,
      e.registered_by_me ? cancelButton(e, redraw) : null,
      actionButton(e, redraw),
    ),
  );
  return el;
}

// ---------------- detail ----------------
function detail(d: Detail): void {
  const e = d.event;
  e.registered_by_me = d.registered_by_me;
  const redraw = () => {
    const hadFocus = root.contains(document.activeElement);
    detail({ ...d, registered_by_me: !!e.registered_by_me });
    if (hadFocus) focusAction(root);
  };
  const back = h(
    'button',
    { class: 'btn back', 'aria-label': 'Back to all events' },
    ico('back', 14),
    st.data ? 'All events' : 'Browse events',
  );
  back.addEventListener('click', () => (st.data ? board() : void browse()));

  // seats ring
  const r = 34;
  const frac = e.registered / e.capacity;
  const arc = s('circle', {
    cx: 40,
    cy: 40,
    r,
    class: 'ring-val',
    'stroke-dasharray': `0 ${2 * Math.PI * r}`,
  });
  cssVar(arc, 'stroke', seatColor(e.seats_left, e.capacity));
  requestAnimationFrame(() =>
    requestAnimationFrame(() =>
      arc.setAttribute('stroke-dasharray', `${2 * Math.PI * r * frac} ${2 * Math.PI * r}`),
    ),
  );
  const ring = s(
    'svg',
    {
      viewBox: '0 0 80 80',
      width: 80,
      height: 80,
      role: 'img',
      'aria-label': `${Math.round(frac * 100)}% of seats taken`,
    },
    s('circle', { cx: 40, cy: 40, r, class: 'ring-bg' }),
    arc,
    s('text', { x: 40, y: 45, 'text-anchor': 'middle', class: 'ring-txt' }, `${Math.round(frac * 100)}%`),
  );

  const actions = h(
    'div',
    { class: 'row' },
    e.registered_by_me && d.registration_open ? cancelButton(e, redraw) : null,
    actionButton(e, redraw, d.registration_open),
  );
  const hero = h(
    'header',
    { class: 'hero' },
    h(
      'div',
      { class: 'row' },
      catChip(e.category),
      d.registration_open
        ? h('span', { class: 'badge b-ok', text: 'Registration open' })
        : h('span', { class: 'badge', text: 'Registration closed' }),
    ),
    h('h1', { text: e.title }),
    h('p', { class: 'muted', text: e.description }),
  );
  cssVar(hero, '--c', catColor(e.category));

  const time = `${fmt(e.starts_at, { weekday: 'long', day: 'numeric', month: 'long' })}, ${fmt(e.starts_at, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}–${fmt(e.ends_at, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
  const line = (i: Parameters<typeof ico>[0], k: string, v: string) =>
    h(
      'li',
      {},
      h('span', { class: 'tl-ic' }, ico(i, 16)),
      h('div', {}, h('span', { class: 'muted', text: k }), h('strong', { text: v })),
    );
  const timeline = h(
    'ol',
    { class: 'timeline' },
    line('cal', 'When', time),
    line('pin', 'Where', `${e.venue.name} · ${e.outdoor ? 'outdoor' : 'indoor'}`),
    e.organizer ? line('user', 'Organizer', e.organizer.name) : null,
  );

  root.replaceChildren(
    h('div', { class: 'row' }, back),
    hero,
    h(
      'div',
      { class: 'detail' },
      h('section', { class: 'card pad' }, h('h2', { text: 'Details' }), timeline),
      h(
        'section',
        { class: 'card pad seats-card' },
        h('h2', { text: 'Seats' }),
        h(
          'div',
          { class: 'row' },
          ring,
          h(
            'div',
            {},
            h('strong', { text: seatsText(e) }),
            h('p', { class: 'muted', text: `${e.registered} registered` }),
          ),
        ),
        actions,
      ),
    ),
    forecast(e),
  );
  if (d.attendees) root.append(attendees(d.attendees));
}

function forecast(e: Ev): HTMLElement {
  const box = h('section', { class: 'card pad' }, h('h2', { text: 'Weather on the day' }));
  const w = e.weather;
  if (!e.outdoor)
    box.append(h('p', { class: 'muted', text: 'Indoor venue: the weather does not affect this event.' }));
  else if (!w?.available)
    box.append(h('p', { class: 'muted', text: `Forecast unavailable${w?.reason ? `: ${w.reason}` : '.'}` }));
  else {
    const rain = w.rain_probability ?? 0;
    const [label, cls] = rain >= 60 ? ['High', 'b-bad'] : rain >= 30 ? ['Medium', 'b-warn'] : ['Low', 'b-ok'];
    const cell = (k: string, v: string) =>
      h('div', { class: 'fc' }, h('span', { class: 'muted', text: k }), h('strong', { text: v }));
    box.append(
      h(
        'div',
        { class: 'strip' },
        cell('Rain', `${rain}%`),
        cell('Low', w.temp_min_c != null ? `${Math.round(w.temp_min_c)}°C` : '–'),
        cell('High', w.temp_max_c != null ? `${Math.round(w.temp_max_c)}°C` : '–'),
        h(
          'div',
          { class: 'fc' },
          h('span', { class: 'muted', text: 'Outdoor risk' }),
          h('span', { class: `badge ${cls}` }, ico(rain >= 30 ? 'drop' : 'sun', 12), label),
        ),
      ),
      h('p', { class: 'muted', text: w.summary ?? '' }),
    );
  }
  return box;
}

function attendees(list: Array<{ id: number; name: string }>): HTMLElement {
  const max = 14;
  const stack = h('div', { class: 'avatars' });
  for (const a of list.slice(0, max)) {
    const ini = a.name
      .replace(/^(Dr|Prof)\.?\s+/i, '')
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] ?? '')
      .join('');
    const av = h('span', { class: 'av', title: a.name, text: ini });
    cssVar(av, '--h', String((a.id * 47) % 360));
    stack.append(av);
  }
  if (list.length > max) stack.append(h('span', { class: 'av more', text: `+${list.length - max}` }));
  return h(
    'section',
    { class: 'card pad' },
    h('h2', {}, `Attendees `, h('span', { class: 'muted', text: `(${list.length})` })),
    list.length ? stack : h('p', { class: 'muted', text: 'Nobody has registered yet.' }),
    h('p', { class: 'muted small', text: 'Visible to admins and this event’s organizer only.' }),
  );
}
