/**
 * Portal pages for everyone: Browse events (search, category chips, date filter, weather badge, Register and
 * Cancel buttons), My events (upcoming and past with Cancel), and Tickets. They use the same server code as
 * the register_for_event and cancel_registration tools, through /api/events and /api/me/registrations.
 */
import {
  actionButton,
  attempt,
  badge,
  button,
  confirmDialog,
  debounce,
  del,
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
  weather?: { available: boolean; rain_probability?: number | null; summary?: string; reason?: string };
}
type Weather = EventCard['weather'];

function weatherBadge(w: Weather): Child {
  if (!w) return null;
  if (!w.available) return badge('Forecast unavailable', 'neutral');
  const rain = w.rain_probability ?? 0;
  const b = badge(`${rain}% rain`, rain >= 60 ? 'bad' : rain >= 30 ? 'warn' : 'ok');
  b.prepend(icon('cloud-rain', 12));
  b.title = w.summary ?? '';
  return b;
}

/** One event as a card, with the right button for the viewer. `onChange` re-renders after an action. */
export function eventCardEl(
  e: EventCard,
  onChange: () => void,
  opts: { cancelLabel?: string } = {},
): HTMLElement {
  const past = Date.parse(e.ends_at) < Date.now();
  const full = e.seats_left === 0;
  const actions = el('div', 'card-actions');
  if (e.cancelled) actions.append(badge('Cancelled', 'bad'));
  else if (e.registered_by_me) {
    if (!past)
      actions.append(
        badge('You are registered', 'ok'),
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
  } else if (!past)
    actions.append(
      actionButton(
        full ? 'Full' : 'Register',
        async () => {
          if (await attempt(() => post(`/api/events/${e.id}/register`), `Registered for ${e.title}.`))
            onChange();
        },
        'btn sm primary',
        'ticket',
      ),
    );
  const btn = actions.querySelector('button.primary');
  if (btn && full) (btn as HTMLButtonElement).disabled = true;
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
    el(
      'p',
      'event-meta',
      icon('users', 14),
      full ? 'Full' : `${e.seats_left} of ${e.capacity} seats left`,
      ` · by ${e.organizer.name}`,
    ),
    e.description ? el('p', 'event-desc', e.description) : null,
    actions,
  );
  card.setAttribute('aria-label', e.title);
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

  async function load(): Promise<void> {
    status.replaceChildren(skeleton(3));
    list.replaceChildren();
    pager.replaceChildren();
    try {
      const r = await get(
        `/api/events${qs({ q: q.value.trim(), category, from: date.value, page, page_size: 9 })}`,
      );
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
      status.replaceChildren(errorState(e, () => void load()));
    }
  }
  q.addEventListener(
    'input',
    debounce(() => ((page = 1), void load())),
  );
  date.addEventListener('change', () => ((page = 1), void load()));
  root.append(el('div', 'toolbar', q, date), chips, status, list, pager);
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
  void renderMyEvents(host);
  return host;
}

/** Tickets: one row per upcoming registration with its ticket reference (QR codes arrive in milestone M5). */
export async function ticketsPage(): Promise<Node> {
  const r = await get<{ upcoming: EventCard[] }>('/api/me/registrations');
  if (!r.upcoming.length)
    return pageStatus('empty', 'No tickets yet', 'Register for an event and your ticket appears here.');
  const grid = el('div', 'event-grid');
  for (const e of r.upcoming)
    grid.append(
      el(
        'article',
        'event-card ticket',
        el('h3', '', e.title),
        el('p', 'event-meta', icon('calendar', 14), `${fmtDate(e.starts_at)} · ${fmtTime(e.starts_at)}`),
        el('p', 'event-meta', icon('pin', 14), e.venue.name),
        el('p', 'ticket-ref', `Ticket CP-${e.id}`),
      ),
    );
  return grid;
}
