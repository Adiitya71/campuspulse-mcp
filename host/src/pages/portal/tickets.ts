/**
 * Tickets page and the ticket dialog. A ticket is a signed string shown as a QR code (the server draws the
 * SVG); the organizer scans it at the door. Each ticket can also be added to a calendar (.ics download).
 * The QR image comes from our own API as SVG text and is parsed with DOMParser into an <svg> element, so it
 * is never assigned through innerHTML.
 */
import {
  actionButton,
  button,
  download,
  el,
  fmtDate,
  fmtTime,
  get,
  hydrateIcons,
  icon,
  pageStatus,
  skeleton,
  errorState,
} from '../kit.js';
import type { EventCard } from './events.js';

function svgFrom(text: string): Element {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = document.importNode(doc.documentElement, true);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Ticket QR code');
  svg.classList.add('qr');
  return svg;
}

export async function showTicket(e: Pick<EventCard, 'id' | 'title' | 'starts_at' | 'venue'>): Promise<void> {
  const t = await get<{ token: string; svg: string; expires_at: string }>(`/api/events/${e.id}/ticket`);
  const dlg = el('dialog', 'dialog ticket-dialog');
  const close = button('btn', '', 'Close');
  close.addEventListener('click', () => dlg.close());
  const code = el('code', 'ticket-code', t.token);
  const copy = actionButton('Copy code', async () => {
    await navigator.clipboard?.writeText(t.token);
  });
  dlg.setAttribute('aria-labelledby', 'tk-title');
  dlg.append(
    el(
      'div',
      'dialog-body',
      Object.assign(el('h2', '', e.title), { id: 'tk-title' }),
      el('p', 'event-meta', `${fmtDate(e.starts_at)} · ${fmtTime(e.starts_at)} · ${e.venue.name}`),
      el('div', 'qr-box', svgFrom(t.svg)),
      el('p', 'muted', 'Show this at the door. It stops working when the event ends.'),
      el('details', '', el('summary', '', 'Can’t scan? Show the code'), code, copy),
      el('div', 'dialog-actions', close),
    ),
  );
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  close.focus();
}

/** Tickets: one row per upcoming registration with Show ticket and Add to calendar. */
export function ticketsPage(): Node {
  const host = el('div', 'stack');
  host.append(skeleton(3));
  void (async () => {
    try {
      const r = await get<{ upcoming: EventCard[] }>('/api/me/registrations');
      if (!r.upcoming.length)
        return void host.replaceChildren(
          pageStatus('empty', 'No tickets yet', 'Register for an event and your ticket appears here.'),
        );
      const grid = el('div', 'event-grid');
      for (const e of r.upcoming)
        grid.append(
          el(
            'article',
            'event-card ticket',
            el('h3', '', e.title),
            el('p', 'event-meta', icon('calendar', 14), `${fmtDate(e.starts_at)} · ${fmtTime(e.starts_at)}`),
            el('p', 'event-meta', icon('pin', 14), e.venue.name),
            el(
              'div',
              'card-actions',
              actionButton('Show ticket', () => showTicket(e), 'btn sm primary', 'ticket'),
              actionButton(
                'Add to calendar',
                () => download(`/api/events/${e.id}/ics`, `event-${e.id}.ics`),
                'btn sm',
                'calendar',
              ),
            ),
          ),
        );
      host.replaceChildren(grid);
      hydrateIcons(host);
    } catch (e) {
      host.replaceChildren(errorState(e));
    }
  })();
  return host;
}
