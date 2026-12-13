/**
 * Organizer pages: hosted events (edit, cancel, attendees), the create/edit event form with live validation,
 * venue-clash message and weather-ranked slot suggestions, the attendee list with CSV export, and analytics.
 * Hiding these in the menu is only convenience: the server refuses every one of these calls for students.
 */
import { RULES } from '../../../../server/src/rules.js';
import {
  actionButton,
  ApiError,
  attempt,
  badge,
  button,
  confirmDialog,
  dataTable,
  debounce,
  download,
  el,
  errorState,
  field,
  fmtDate,
  fmtStamp,
  fmtTime,
  get,
  hydrateIcons,
  icon,
  input,
  localDateInput,
  pageStatus,
  patch,
  post,
  select,
  toast,
  toIsoInTz,
  tz,
  type Child,
} from '../kit.js';
import type { EventCard } from './events.js';

const CATS = ['tech', 'cultural', 'sports', 'workshop', 'placement'];
const hm = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));

/** "My events (hosted)": all events of this organizer (admins see everything). */
export function hostedPage(): Node {
  const add = el('a', 'btn primary', icon('plus', 14), 'Create event');
  add.href = '/app/organizer/create';
  add.dataset.link = '';
  const q = input('search', '', { placeholder: 'Search your events', 'aria-label': 'Search your events' });
  const t = dataTable<EventCard>({
    caption: 'Hosted events',
    cols: [
      { label: 'Event', cell: (e) => el('strong', '', e.title) },
      { label: 'When', cell: (e) => `${fmtDate(e.starts_at)} ${fmtTime(e.starts_at)}` },
      { label: 'Venue', cell: (e) => e.venue.name },
      { label: 'Seats', cell: (e) => `${e.registered}/${e.capacity}` },
      {
        label: 'Status',
        cell: (e) =>
          e.cancelled
            ? badge('Cancelled', 'bad')
            : Date.parse(e.ends_at) < Date.now()
              ? badge('Past')
              : badge('Upcoming', 'ok'),
      },
      {
        label: 'Actions',
        cell: (e) => {
          const box = el('div', 'row-actions');
          const link = (href: string, label: string) => {
            const a = el('a', 'btn sm', label);
            a.href = href;
            a.dataset.link = '';
            return a;
          };
          box.append(link(`/app/organizer/events/${e.id}/attendees`, 'Attendees'));
          if (!e.cancelled && Date.parse(e.ends_at) >= Date.now()) {
            box.append(
              link(`/app/organizer/events/${e.id}/check-in`, 'Check-in'),
              link(`/app/organizer/events/${e.id}/edit`, 'Edit'),
              actionButton(
                'Cancel event',
                async () => {
                  const c = await confirmDialog({
                    title: 'Cancel this event?',
                    text: 'Everyone registered will be notified.',
                    confirm: 'Cancel event',
                    danger: true,
                    note: { label: 'Reason (shown to attendees)' },
                  });
                  if (!c.ok) return;
                  if (
                    await attempt(
                      () => post(`/api/events/${e.id}/cancel`, { reason: c.note }),
                      'Event cancelled and attendees notified.',
                    )
                  )
                    void t.reload();
                },
                'btn sm danger-ghost',
              ),
            );
          }
          return box;
        },
      },
    ],
    load: async ({ page, pageSize }) => {
      const all = (await get<{ events: EventCard[] }>('/api/organizer/events')).events;
      // Upcoming events first (soonest first), then past and cancelled ones (newest first).
      const live = (e: EventCard) => !e.cancelled && Date.parse(e.ends_at) >= Date.now();
      const needle = q.value.trim().toLowerCase();
      const events = [...all.filter(live), ...all.filter((e) => !live(e)).reverse()].filter(
        (e) => !needle || e.title.toLowerCase().includes(needle),
      );
      return {
        rows: events.slice((page - 1) * pageSize, page * pageSize),
        total: events.length,
        pages: Math.max(1, Math.ceil(events.length / pageSize)),
      };
    },
    empty: { title: 'No events found', hint: 'Create an event, or change your search.' },
  });
  q.addEventListener(
    'input',
    debounce(() => void t.goFirst()),
  );
  return el('div', 'stack', el('div', 'toolbar', q, el('span', 'spacer'), add), t.el);
}

/** Create or edit form. In edit mode `existing` pre-fills the fields and the PATCH sends only what changed. */
export async function eventFormPage(existing?: EventCard, back = '/app/organizer/events'): Promise<Node> {
  const { venues } = await get<{
    venues: Array<{ id: number; name: string; capacity: number; outdoor: boolean }>;
  }>('/api/venues');
  const title = input('text', existing?.title ?? '', { maxlength: '120', required: '' });
  const category = select(
    CATS.map((c) => [c, c[0]!.toUpperCase() + c.slice(1)]),
    existing?.category ?? 'tech',
  );
  const venue = select(
    venues.map((v) => [String(v.id), `${v.name} (${v.capacity} seats${v.outdoor ? ', outdoor' : ''})`]),
    String(existing?.venue.id ?? venues[0]?.id ?? ''),
  );
  const date = input('date', existing ? localDateInput(existing.starts_at) : '', { required: '' });
  const start = input('time', existing ? hm(existing.starts_at) : '16:00', { required: '' });
  const end = input('time', existing ? hm(existing.ends_at) : '18:00', { required: '' });
  const capacity = input('number', String(existing?.capacity ?? 50), {
    min: '1',
    max: String(RULES.maxCapacity),
    required: '',
  });
  const desc = el('textarea', 'input');
  desc.rows = 4;
  desc.maxLength = 2000;
  desc.value = existing?.description ?? '';

  const msgs: Record<string, HTMLElement> = {};
  const msg = (k: string, f: HTMLElement) => (
    (msgs[k] = el('small', 'field-error')),
    msgs[k]!.setAttribute('role', 'alert'),
    f.append(msgs[k]!),
    f
  );
  const form = el('form', 'form');
  form.noValidate = true;
  const clash = el('div', 'clash');
  clash.setAttribute('role', 'alert');
  clash.hidden = true;
  const slots = el('div', 'slots');
  const minutes = () => {
    const [sh, sm] = start.value.split(':').map(Number);
    const [eh, em] = end.value.split(':').map(Number);
    return eh! * 60 + em! - (sh! * 60 + sm!);
  };
  const venueOf = () => venues.find((v) => String(v.id) === venue.value);

  function validate(): boolean {
    const err: Record<string, string> = {};
    if (title.value.trim().length < 3) err.title = 'Give the event a title of at least 3 characters.';
    if (!date.value) err.date = 'Pick a date.';
    else if (!existing && date.value < localDateInput(new Date().toISOString()))
      err.date = 'The date is in the past.';
    const d = minutes();
    if (!start.value || !end.value) err.time = 'Set a start and end time.';
    else if (d < RULES.minDurationMinutes)
      err.time = `The event must be at least ${RULES.minDurationMinutes} minutes long, and end after it starts.`;
    else if (d > RULES.maxDurationMinutes) err.time = `At most ${RULES.maxDurationMinutes / 60} hours.`;
    else if (
      Number(start.value.slice(0, 2)) < RULES.earliestStartHour ||
      Number(end.value.slice(0, 2)) * 60 + Number(end.value.slice(3)) > RULES.latestEndHour * 60
    )
      err.time = `Events run between ${RULES.earliestStartHour}:00 and ${RULES.latestEndHour}:00.`;
    const cap = Number(capacity.value);
    const v = venueOf();
    if (!Number.isInteger(cap) || cap < 1) err.capacity = 'Enter a whole number of seats.';
    else if (v && cap > v.capacity) err.capacity = `${v.name} holds ${v.capacity} people.`;
    for (const k of ['title', 'date', 'time', 'capacity']) if (msgs[k]) msgs[k]!.textContent = err[k] ?? '';
    return Object.keys(err).length === 0;
  }

  async function suggest(): Promise<void> {
    slots.replaceChildren();
    const d = minutes();
    if (!date.value || d < RULES.minDurationMinutes || d > RULES.maxDurationMinutes || !venue.value) return;
    const to = new Date(`${date.value}T12:00:00Z`);
    to.setUTCDate(to.getUTCDate() + 3);
    try {
      const r = await post('/api/suggest-slots', {
        venue_id: Number(venue.value),
        duration_minutes: d,
        date_from: date.value,
        date_to: to.toISOString().slice(0, 10),
      });
      if (!r.slots.length)
        return void slots.append(el('p', 'field-hint', 'No free slots in the next 4 days at this venue.'));
      slots.append(
        el(
          'p',
          'slots-title',
          icon('cloud-rain', 14),
          r.outdoor
            ? r.weather_available
              ? 'Best slots (ranked by rain forecast)'
              : 'Free slots (forecast unavailable)'
            : 'Free slots at this venue',
        ),
      );
      for (const s of r.slots as Array<{
        starts_at: string;
        ends_at: string;
        local_time: string;
        score: number;
        rain_probability?: number | null;
      }>) {
        const b = button('chip', '', `${s.local_time}`);
        b.addEventListener('click', () => {
          date.value = localDateInput(s.starts_at);
          start.value = hm(s.starts_at);
          end.value = hm(s.ends_at);
          clash.hidden = true;
          validate();
          void suggest();
        });
        slots.append(b);
      }
      hydrateIcons(slots);
    } catch {
      /* suggestions are optional */
    }
  }
  const refresh = () => {
    validate();
    clash.hidden = true;
    void suggestSoon();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const suggestSoon = () => (clearTimeout(timer), (timer = setTimeout(() => void suggest(), 400)));
  for (const f of [title, date, start, end, capacity, venue]) f.addEventListener('input', refresh);
  venue.addEventListener('change', refresh);

  const submit = button('btn primary', '', existing ? 'Save changes' : 'Create event');
  submit.type = 'submit';
  const row = (...c: Child[]) => el('div', 'form-row', ...c);
  form.append(
    msg('title', field('f-title', 'Title', title)),
    row(field('f-cat', 'Category', category), field('f-venue', 'Venue', venue)),
    row(
      msg('date', field('f-date', 'Date', date)),
      msg('time', field('f-start', 'Start time', start)),
      field('f-end', 'End time', end),
    ),
    msg('capacity', field('f-cap', 'Capacity', capacity, 'Seats available to students.')),
    field('f-desc', 'Description', desc),
    slots,
    clash,
    el('div', 'form-actions', submit),
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!validate()) return void toast('Fix the highlighted fields first.', 'error');
    submit.disabled = true;
    const body = {
      title: title.value.trim(),
      description: desc.value,
      category: category.value,
      venue_id: Number(venue.value),
      starts_at: toIsoInTz(date.value, start.value),
      duration_minutes: minutes(),
      capacity: Number(capacity.value),
    };
    try {
      if (existing) await patch(`/api/events/${existing.id}`, body);
      else await post('/api/events', body);
      toast(existing ? 'Event updated.' : 'Event created.', 'success');
      history.pushState({}, '', back);
      dispatchEvent(new PopStateEvent('popstate'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        clash.hidden = false;
        clash.replaceChildren(icon('warning', 16), el('span', '', e.message));
        hydrateIcons(clash);
        void suggest();
      } else toast(e instanceof Error ? e.message : String(e), 'error', 6000);
    } finally {
      submit.disabled = false;
    }
  });
  validate();
  void suggest();
  return el('div', 'card form-card', form);
}

/** Attendees of one event with CSV export. */
export async function attendeesPage(id: string, setTitle: (t: string) => void): Promise<Node> {
  const r = await get<{
    event: { id: number; title: string; capacity: number };
    attendees: Array<{ id: number; name: string; email: string; created_at: string }>;
  }>(`/api/events/${id}/attendees`);
  setTitle(`Attendees · ${r.event.title}`);
  const exp = actionButton(
    'Export CSV',
    () => download(`/api/events/${id}/attendees.csv`, `attendees-event-${id}.csv`),
    'btn sm',
    'download',
  );
  if (!r.attendees.length)
    return el(
      'div',
      'stack',
      pageStatus('empty', 'Nobody has registered yet', 'Share the event to get sign-ups.'),
    );
  const t = dataTable<(typeof r.attendees)[number]>({
    caption: 'Attendees',
    cols: [
      { label: 'Name', cell: (a) => a.name },
      { label: 'Email', cell: (a) => a.email },
      { label: 'Registered', cell: (a) => fmtStamp(a.created_at) },
    ],
    load: async ({ page, pageSize }) => ({
      rows: r.attendees.slice((page - 1) * pageSize, page * pageSize),
      total: r.attendees.length,
      pages: Math.max(1, Math.ceil(r.attendees.length / pageSize)),
    }),
    empty: { title: 'No attendees' },
  });
  return el(
    'div',
    'stack',
    el(
      'div',
      'toolbar',
      el('span', '', `${r.attendees.length} of ${r.event.capacity} seats taken`),
      el('span', 'spacer'),
      exp,
    ),
    t.el,
  );
}

/** Analytics for the organizer's own events: KPIs and a bar per event (registered vs capacity). */
export async function analyticsPage(): Promise<Node> {
  const a = await get<{
    events: number;
    upcoming: number;
    registrations: number;
    fill_rate: number;
    per_event: Array<{ id: number; title: string; registered: number; capacity: number }>;
  }>('/api/organizer/analytics');
  const tile = (label: string, value: string) =>
    el('div', 'kpi', el('span', 'kpi-value', value), el('span', 'kpi-label', label));
  const bars = el('ul', 'hbars');
  for (const e of a.per_event) {
    const pct = e.capacity ? Math.round((e.registered / e.capacity) * 100) : 0;
    const bar = el('span', 'hbar');
    bar.style.setProperty('--w', `${pct}%`);
    bars.append(
      el(
        'li',
        '',
        el('span', 'hbar-label', e.title),
        bar,
        el('span', 'hbar-val', `${e.registered}/${e.capacity}`),
      ),
    );
  }
  return el(
    'div',
    'stack',
    el(
      'div',
      'kpis',
      tile('Events', String(a.events)),
      tile('Upcoming', String(a.upcoming)),
      tile('Registrations', String(a.registrations)),
      tile('Fill rate', `${a.fill_rate}%`),
    ),
    el(
      'section',
      'card',
      el('h2', 'section-title', 'Registrations by event'),
      a.per_event.length ? bars : pageStatus('empty', 'No data yet', 'Create an event to see analytics.'),
    ),
  );
}

export async function editLoader(id: string): Promise<EventCard> {
  return get<EventCard>(`/api/events/${id}`);
}
void errorState;
