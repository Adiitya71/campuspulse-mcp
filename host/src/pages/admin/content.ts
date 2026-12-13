/**
 * Admin content pages: Events (all events, edit and cancel with attendee notification, attendees), Registrations
 * (search by user or event, remove one) and Venues (add and edit: name, capacity, indoor/outdoor, coordinates).
 * Editing an event reuses the organizer form of the portal; the server lets an admin change any event.
 */
import {
  actionButton,
  attempt,
  badge,
  button,
  confirmDialog,
  dataTable,
  debounce,
  del,
  el,
  field,
  fmtStamp,
  fmtWhen,
  get,
  icon,
  input,
  post,
  put,
  qs,
  select,
  toast,
  type Col,
} from '../kit.js';
import type { EventCard } from '../portal/events.js';

export function eventsPage(): Node {
  const q = input('search', '', { placeholder: 'Search events', 'aria-label': 'Search events' });
  const status = select([
    ['all', 'All'],
    ['upcoming', 'Upcoming'],
    ['past', 'Past'],
    ['cancelled', 'Cancelled'],
  ]);
  status.setAttribute('aria-label', 'Filter by status');
  const link = (href: string, label: string) => {
    const a = el('a', 'btn sm', label);
    a.href = href;
    a.dataset.link = '';
    return a;
  };
  const cols: Col<EventCard>[] = [
    {
      label: 'Event',
      sort: 'title',
      cell: (e) =>
        el('div', '', el('strong', '', e.title), el('small', 'muted', `#${e.id} · ${e.organizer.name}`)),
    },
    { label: 'When', sort: 'starts_at', cell: (e) => fmtWhen(e.starts_at) },
    { label: 'Venue', cell: (e) => e.venue.name },
    { label: 'Category', sort: 'category', cell: (e) => badge(e.category) },
    { label: 'Seats', sort: 'registered', cell: (e) => `${e.registered}/${e.capacity}` },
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
        const box = el('div', 'row-actions', link(`/admin/events/${e.id}/attendees`, 'Attendees'));
        if (!e.cancelled && Date.parse(e.ends_at) >= Date.now())
          box.append(
            link(`/admin/events/${e.id}/edit`, 'Edit'),
            actionButton(
              'Cancel',
              async () => {
                const c = await confirmDialog({
                  title: `Cancel “${e.title}”?`,
                  text: `${e.registered} registered people will be notified.`,
                  confirm: 'Cancel event',
                  danger: true,
                  note: { label: 'Reason (shown to attendees)' },
                });
                if (
                  c.ok &&
                  (await attempt(
                    () => post(`/api/events/${e.id}/cancel`, { reason: c.note }),
                    'Event cancelled and attendees notified.',
                  ))
                )
                  void t.reload();
              },
              'btn sm danger-ghost',
            ),
          );
        return box;
      },
    },
  ];
  const t = dataTable<EventCard>({
    caption: 'Events',
    cols,
    sort: { key: 'starts_at', dir: 'asc' },
    load: ({ page, pageSize, sort, dir }) =>
      get(
        `/api/admin/events${qs({ q: q.value.trim(), status: status.value, page, page_size: pageSize, sort, dir })}`,
      ),
    empty: { title: 'No events match', hint: 'Change the filter or search.' },
  });
  q.addEventListener(
    'input',
    debounce(() => void t.goFirst()),
  );
  status.addEventListener('change', () => void t.goFirst());
  return el('div', 'stack', el('div', 'toolbar', q, status), t.el);
}

interface RegRow {
  id: number;
  event_id: number;
  event_title: string;
  starts_at: string;
  cancelled_at: string | null;
  user_id: number;
  user_name: string;
  user_email: string;
  created_at: string;
}
export function registrationsPage(): Node {
  const q = input('search', '', {
    placeholder: 'Search by user or event',
    'aria-label': 'Search registrations',
  });
  const t = dataTable<RegRow>({
    caption: 'Registrations',
    cols: [
      {
        label: 'User',
        cell: (r) => el('div', '', el('strong', '', r.user_name), el('small', 'muted', r.user_email)),
      },
      { label: 'Event', cell: (r) => `#${r.event_id} ${r.event_title}` },
      { label: 'Event date', cell: (r) => fmtWhen(r.starts_at) },
      { label: 'Registered', sort: 'created', cell: (r) => fmtStamp(r.created_at) },
      {
        label: 'Actions',
        cell: (r) =>
          actionButton(
            'Remove',
            async () => {
              const c = await confirmDialog({
                title: 'Remove registration?',
                text: `${r.user_name} loses their seat in “${r.event_title}” and is notified.`,
                confirm: 'Remove',
                danger: true,
              });
              if (
                c.ok &&
                (await attempt(() => del(`/api/admin/registrations/${r.id}`), 'Registration removed.'))
              )
                void t.reload();
            },
            'btn sm danger-ghost',
          ),
      },
    ],
    sort: { key: 'id', dir: 'desc' },
    load: ({ page, pageSize, sort, dir }) =>
      get(`/api/admin/registrations${qs({ q: q.value.trim(), page, page_size: pageSize, sort, dir })}`),
    empty: { title: 'No registrations found' },
  });
  q.addEventListener(
    'input',
    debounce(() => void t.goFirst()),
  );
  return el('div', 'stack', el('div', 'toolbar', q), t.el);
}

interface Venue {
  id: number;
  name: string;
  capacity: number;
  indoor: boolean;
  lat: number;
  lon: number;
  events: number;
}
export function venuesPage(): Node {
  const host = el('div', 'stack');
  async function load(): Promise<void> {
    const { venues } = await get<{ venues: Venue[] }>('/api/admin/venues');
    const add = button('btn primary', '', icon('plus', 14), 'Add venue');
    add.addEventListener('click', () => void edit());
    const t = dataTable<Venue>({
      caption: 'Venues',
      cols: [
        { label: 'Name', cell: (v) => el('strong', '', v.name) },
        { label: 'Capacity', cell: (v) => String(v.capacity) },
        {
          label: 'Type',
          cell: (v) => badge(v.indoor ? 'Indoor' : 'Outdoor', v.indoor ? 'neutral' : 'accent'),
        },
        { label: 'Latitude, longitude', cell: (v) => `${v.lat}, ${v.lon}` },
        { label: 'Events', cell: (v) => String(v.events) },
        { label: 'Actions', cell: (v) => actionButton('Edit', () => edit(v), 'btn sm') },
      ],
      load: async ({ page, pageSize }) => ({
        rows: venues.slice((page - 1) * pageSize, page * pageSize),
        total: venues.length,
        pages: Math.max(1, Math.ceil(venues.length / pageSize)),
      }),
      empty: { title: 'No venues yet', hint: 'Add the first venue.' },
    });
    host.replaceChildren(el('div', 'toolbar', el('span', 'spacer'), add), t.el);
  }
  async function edit(v?: Venue): Promise<void> {
    const name = input('text', v?.name ?? '', { required: '', maxlength: '80' });
    const cap = input('number', String(v?.capacity ?? 100), { min: '1', max: '10000', required: '' });
    const type = select(
      [
        ['0', 'Outdoor'],
        ['1', 'Indoor'],
      ],
      v?.indoor === false ? '0' : '1',
    );
    const lat = input('number', String(v?.lat ?? 19.03), {
      step: 'any',
      min: '-90',
      max: '90',
      required: '',
    });
    const lon = input('number', String(v?.lon ?? 73.03), {
      step: 'any',
      min: '-180',
      max: '180',
      required: '',
    });
    const form = el('form', 'dialog-body');
    form.method = 'dialog';
    const save = button('btn primary', '', 'Save');
    save.type = 'submit';
    const cancel = button('btn', '', 'Cancel');
    const dlg = el('dialog', 'dialog', form);
    dlg.setAttribute('aria-label', v ? 'Edit venue' : 'Add venue');
    form.append(
      el('h2', '', v ? 'Edit venue' : 'Add venue'),
      field('v-name', 'Name', name),
      field('v-cap', 'Capacity', cap),
      field('v-type', 'Type', type),
      el('div', 'form-row', field('v-lat', 'Latitude', lat), field('v-lon', 'Longitude', lon)),
      el('div', 'dialog-actions', cancel, save),
    );
    cancel.addEventListener('click', () => dlg.close());
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const body = {
        name: name.value.trim(),
        capacity: Number(cap.value),
        indoor: type.value === '1',
        lat: Number(lat.value),
        lon: Number(lon.value),
      };
      void attempt(
        () => (v ? put(`/api/admin/venues/${v.id}`, body) : post('/api/admin/venues', body)),
        v ? 'Venue updated.' : 'Venue added.',
      ).then((ok) => {
        if (ok) {
          dlg.close();
          void load();
        }
      });
    });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    name.focus();
  }
  void load().catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), 'error'));
  return host;
}
