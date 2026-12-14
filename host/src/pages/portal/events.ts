/**
 * Portal pages for everyone: Browse events (search, category chips, date filter, weather badge, Register and
 * Cancel buttons), My events (upcoming and past with Cancel), and Tickets. They use the same server code as
 * the register_for_event and cancel_registration tools, through /api/events and /api/me/registrations.
 */
import { onLive } from '../live.js';
import { showTicket } from './tickets.js';
import {
  actionButton,
  attempt,
  badge,
  button,
  confirmDialog,
  debounce,
  del,
  download,
  el,
  errorState,
  fmtDate,
  fmtTime,
  get,
  hydrateIcons,
  icon,
  input,
  pageStatus,
  post,
  qs,
  skeleton,
  toast,
  tz,
  type Child,
} from '../kit.js';

export interface EventCard {
  id: number;
  title: string;
  description: string;
  category: string;
  venue: { id: number; name: string };
  starts_at: string;
  ends_at: string;
  capacity: number;
  registered: number;
  seats_left: number;
  outdoor: boolean;
  organizer: { id: number; name: string };
  cancelled: boolean;
  registered_by_me: boolean;
  waitlist_size?: number;
  my_waitlist_position?: number | null;
  weather?: { available: boolean; rain_probability?: number | null; summary?: string; reason?: string };
}
type Weather = EventCard['weather'];

const seatsText = (e: Pick<EventCard, 'seats_left' | 'capacity' | 'waitlist_size'>) =>
  e.seats_left === 0
    ? `Full${e.waitlist_size ? ` · ${e.waitlist_size} waiting` : ''}`
    : `${e.seats_left} of ${e.capacity} seats left`;

/**
 * Pages that show event cards register a reload function here; a live "waitlist" message for me (my place
 * changed, or I got a seat) reloads whichever one is still on screen. Seat counts are patched in place.
 */
const refreshers = new Set<() => void>();
export function refreshOnLive(root: HTMLElement, load: () => void): void {
  const fn = () => (root.isConnected ? load() : refreshers.delete(fn));
  refreshers.add(fn);
}
let liveHooked = false;
function hookLive(): void {
  if (liveHooked) return;
  liveHooked = true;
  onLive((m) => {
    if (m.type === 'seats')
      document.querySelectorAll<HTMLElement>(`[data-event-id="${m.event_id}"]`).forEach((card) => {
        const t = card.querySelector('.seats-text');
        if (t)
          t.textContent = seatsText({
            seats_left: m.seats_left,
            capacity: Number(card.dataset.capacity ?? 0),
            waitlist_size: m.waitlist,
          });
        const bar = card.querySelector<HTMLElement>('.seat-bar');
        const cap = Number(card.dataset.capacity ?? 0);
        if (bar && cap > 0) {
          const used = Math.round(((cap - m.seats_left) / cap) * 100);
          bar.style.setProperty('--fill', String(used));
          if (used >= 85) bar.dataset.level = 'high';
          else delete bar.dataset.level;
        }
      });
    if (m.type === 'waitlist') {
      if (m.promoted) toast('A seat opened up. Check My events.', 'success');
      [...refreshers].forEach((f) => f());
    }
  });
}

/** clear / cloud / rain, from the rain chance: drives the card's colored edge and the weather chip. */
function conditionOf(w: Weather): 'clear' | 'cloud' | 'rain' {
  const rain = w?.available ? (w.rain_probability ?? 0) : 0;
  return rain >= 60 ? 'rain' : rain >= 30 ? 'cloud' : 'clear';
}

function weatherBadge(w: Weather): Child {
  if (!w) return null;
  if (!w.available) return badge('Forecast unavailable', 'neutral');
  const rain = w.rain_probability ?? 0;
  const b = el('span', 'weather-chip', icon(rain >= 60 ? 'cloud-rain' : 'cloud-rain', 12), `${rain}% rain`);
  b.dataset.weather = conditionOf(w);
  b.title = w.summary ?? '';
  return b;
}

/** Thin bar showing how full the event is (purely visual; the text next to it carries the numbers). */
function seatBar(e: Pick<EventCard, 'seats_left' | 'capacity'>): HTMLElement {
  const used = e.capacity > 0 ? Math.round(((e.capacity - e.seats_left) / e.capacity) * 100) : 0;
  const bar = el('div', 'seat-bar', el('span'));
  bar.setAttribute('aria-hidden', 'true');
  bar.style.setProperty('--fill', String(used));
  if (used >= 85) bar.dataset.level = 'high';
  return bar;
}

/** One event as a card, with the right button for the viewer. `onChange` re-renders after an action. */
export function eventCardEl(
  e: EventCard,
  onChange: () => void,
  opts: { cancelLabel?: string; reasons?: string[] } = {},
): HTMLElement {
  const past = Date.parse(e.ends_at) < Date.now();
  const full = e.seats_left === 0;
  const actions = el('div', 'card-actions');
  if (e.cancelled) actions.append(badge('Cancelled', 'bad'));
  else if (e.registered_by_me) {
    if (!past)
      actions.append(
        badge('You are registered', 'ok'),
        actionButton('Ticket', () => showTicket(e), 'btn sm', 'ticket'),
        actionButton(
          'Calendar',
          () => download(`/api/events/${e.id}/ics`, `event-${e.id}.ics`),
          'btn sm',
          'calendar',
        ),
        actionButton(
          opts.cancelLabel ?? 'Cancel registration',
          async () => {
            const c = await confirmDialog({
              title: 'Cancel registration?',
              text: `Free your seat for “${e.title}”?`,
              confirm: 'Cancel registration',
              danger: true,
            });
            if (!c.ok) return;
            if (await attempt(() => del(`/api/events/${e.id}/registration`), 'Registration cancelled.'))
              onChange();
          },
          'btn sm',
        ),
      );
  } else if (!past && full && e.my_waitlist_position) {
    actions.append(
      badge(`Waitlist #${e.my_waitlist_position}`, 'warn'),
      actionButton(
        'Leave waitlist',
        async () => {
          if (await attempt(() => del(`/api/events/${e.id}/waitlist`), 'You left the waitlist.')) onChange();
        },
        'btn sm',
      ),
    );
  } else if (!past && full) {
    actions.append(
      actionButton(
        'Join waitlist',
        async () => {
          if (await attempt(() => post(`/api/events/${e.id}/waitlist`), `On the waitlist for ${e.title}.`))
            onChange();
        },
        'btn sm primary',
        'calendar-clock',
      ),
    );
  } else if (!past)
    actions.append(
      actionButton(
        'Register',
        async () => {
          if (await attempt(() => post(`/api/events/${e.id}/register`), `Registered for ${e.title}.`))
            onChange();
        },
        'btn sm primary',
        'ticket',
      ),
    );
  const card = el(
    'article',
    'event-card',
    el(
      'div',
      'event-top',
      badge(e.category, 'accent'),
      weatherBadge(e.weather),
      e.outdoor ? badge('Outdoor', 'neutral') : null,
    ),
    el('h3', '', e.title),
    el(
      'p',
      'event-meta',
      icon('calendar', 14),
      `${fmtDate(e.starts_at)} · ${fmtTime(e.starts_at)}–${fmtTime(e.ends_at)}`,
    ),
    el('p', 'event-meta', icon('pin', 14), e.venue.name),
    seatBar(e),
    el(
      'p',
      'event-meta',
      icon('users', 14),
      Object.assign(el('span', 'seats-text'), { textContent: seatsText(e) }),
      ` · by ${e.organizer.name}`,
    ),
    opts.reasons?.length ? el('ul', 'why', ...opts.reasons.slice(0, 3).map((r) => el('li', '', r))) : null,
    e.description ? el('p', 'event-desc', e.description) : null,
    actions,
  );
  card.setAttribute('aria-label', e.title);
  if (e.weather?.available) card.dataset.weather = conditionOf(e.weather);
  card.dataset.category = e.category;
  card.dataset.eventId = String(e.id);
  card.dataset.capacity = String(e.capacity);
  hookLive();
  return card;
}

const CATEGORIES = ['tech', 'cultural', 'sports', 'workshop', 'placement'];

export function browsePage(): Node {
  const root = el('div', 'stack');
  let category = '';
  let page = 1;
  const q = input('search', '', { placeholder: 'Search events', 'aria-label': 'Search events' });
  const date = input('date', '', { 'aria-label': 'On or after date' });
  const chips = el('div', 'chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Category');
  const list = el('div', 'event-grid');
  const recs = el('section', 'recs');
  const pager = el('div', 'pager');
  const status = el('div');

  const chip = (value: string, label: string) => {
    const b = button('chip', '', label);
    b.setAttribute('aria-pressed', String(category === value));
    b.addEventListener('click', () => {
      category = value;
      page = 1;
      chips.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === b)));
      void load();
    });
    return b;
  };
  chips.append(chip('', 'All'), ...CATEGORIES.map((c) => chip(c, c[0]!.toUpperCase() + c.slice(1))));

  let seq = 0; // only the newest request may paint (an older, slower answer must not overwrite it)
  async function load(): Promise<void> {
    const mine = ++seq;
    recs.hidden = !!(q.value.trim() || category || date.value); // picks only on the unfiltered page
    status.replaceChildren(skeleton(3));
    list.replaceChildren();
    pager.replaceChildren();
    try {
      const r = await get(
        `/api/events${qs({ q: q.value.trim(), category, from: date.value, page, page_size: 9 })}`,
      );
      if (mine !== seq) return;
      status.replaceChildren();
      if (!r.rows.length)
        return void status.append(
          pageStatus('empty', 'No events match', 'Try a different search, category or date.'),
        );
      for (const e of r.rows as EventCard[]) list.append(eventCardEl(e, () => void load()));
      hydrateIcons(list);
      const prev = button('btn sm', '', 'Previous');
      const next = button('btn sm', '', 'Next');
      prev.disabled = page <= 1;
      next.disabled = page >= r.pages;
      prev.addEventListener('click', () => (page--, void load()));
      next.addEventListener('click', () => (page++, void load()));
      pager.append(
        el('span', '', `${r.total} events · page ${page} of ${r.pages}`),
        el('span', 'spacer'),
        prev,
        next,
      );
    } catch (e) {
      if (mine === seq) status.replaceChildren(errorState(e, () => void load()));
    }
  }
  refreshOnLive(root, () => void load());
  q.addEventListener(
    'input',
    debounce(() => ((page = 1), void load())),
  );
  date.addEventListener('change', () => ((page = 1), void load()));
  const reloadAll = () => {
    void load();
    void loadRecs(recs, reloadAll);
  };
  root.append(recs, el('div', 'toolbar', q, date), chips, status, list, pager);
  void loadRecs(recs, reloadAll);
  void load();
  void tz;
  return root;
}

async function registrationsView(kind: 'upcoming' | 'past'): Promise<Node> {
  const r = await get<{ upcoming: EventCard[]; past: EventCard[] }>('/api/me/registrations');
  const rows = r[kind];
  const box = el('div', 'stack');
  if (!rows.length)
    return pageStatus(
      'empty',
      kind === 'upcoming' ? 'No upcoming registrations' : 'Nothing here yet',
      'Find something on the Browse events page.',
    );
  const grid = el('div', 'event-grid');
  const again = () => void renderMyEvents(box);
  for (const e of rows) grid.append(eventCardEl(e, again));
  box.append(grid);
  return box;
}

async function renderMyEvents(host: HTMLElement): Promise<void> {
  host.replaceChildren(skeleton(3));
  try {
    const up = await registrationsView('upcoming');
    const past = await registrationsView('past');
    host.replaceChildren(
      el('h2', 'section-title', 'Upcoming'),
      up,
      el('h2', 'section-title', 'Past and cancelled'),
      past,
    );
    hydrateIcons(host);
  } catch (e) {
    host.replaceChildren(errorState(e, () => void renderMyEvents(host)));
  }
}
export function myEventsPage(): Node {
  const host = el('div', 'stack');
  refreshOnLive(host, () => void renderMyEvents(host));
  void renderMyEvents(host);
  return host;
}

/** "Recommended for you": a few picks, each with the reasons the server gives (never an unexplained list). */
async function loadRecs(box: HTMLElement, onChange: () => void): Promise<void> {
  try {
    const r = await get<{ recommendations: Array<{ reasons: string[]; event: EventCard }> }>(
      '/api/me/recommendations',
    );
    if (!r.recommendations.length) return;
    const grid = el('div', 'event-grid');
    for (const x of r.recommendations.slice(0, 3))
      grid.append(eventCardEl(x.event, onChange, { reasons: x.reasons }));
    box.replaceChildren(el('h2', 'section-title', 'Recommended for you'), grid);
    hydrateIcons(box);
  } catch {
    /* recommendations are a bonus; the page works without them */
  }
}
