/**
 * Organizer check-in screen for one event. Three ways to check someone in: scan their ticket QR with the
 * camera (uses the browser's BarcodeDetector where it exists; Safari and Firefox do not have it yet), paste
 * the ticket code, or press Check in next to a name in the list. All three call the same server route, which
 * verifies the signature, the event owner and the time window, and rejects a second scan. The counter
 * updates live over the event stream.
 */
import {
  actionButton,
  button,
  el,
  errorState,
  get,
  hydrateIcons,
  input,
  post,
  skeleton,
  toast,
  type Json,
} from '../kit.js';
import { onLive } from '../live.js';

interface Row {
  id: number;
  name: string;
  checked_in: boolean;
}

interface Detector {
  detect(v: CanvasImageSource): Promise<Array<{ rawValue: string }>>;
}
declare const BarcodeDetector: (new (o: { formats: string[] }) => Detector) | undefined;

export function checkinPage(id: string, setTitle: (t: string) => void): Node {
  const host = el('div', 'stack');
  host.append(skeleton(4));
  const result = el('p', 'scan-result');
  result.setAttribute('role', 'status');
  result.setAttribute('aria-live', 'polite');
  const counter = el('p', 'scan-count');
  const list = el('ul', 'checklist');
  let stream: MediaStream | undefined;
  let stopped = false;

  const say = (text: string, ok: boolean) => {
    result.textContent = text;
    result.className = `scan-result ${ok ? 'ok' : 'bad'}`;
  };
  const paint = (rows: Row[], done: number) => {
    counter.textContent = `${done} of ${rows.length} checked in`;
    list.replaceChildren(
      ...rows.map((r) => {
        const li = el('li', 'check-row', el('span', '', r.name));
        if (r.checked_in) li.append(el('span', 'badge ok', 'Checked in'));
        else li.append(actionButton('Check in', async () => submit({ user_id: r.id }), 'btn sm', 'check'));
        return li;
      }),
    );
    hydrateIcons(list);
  };
  async function reload(): Promise<void> {
    const r = await get<Json>(`/api/events/${id}/check-in`);
    setTitle(`Check-in: ${r.event.title}`);
    paint(r.attendees as Row[], r.checked_in as number);
  }
  async function submit(body: { token?: string; user_id?: number }): Promise<void> {
    try {
      const r = await post<Json>(`/api/events/${id}/check-in`, body);
      say(`${r.attendee} is checked in (${r.checked_in} of ${r.registered}).`, true);
      await reload();
    } catch (e) {
      say(e instanceof Error ? e.message : String(e), false);
    }
  }

  const code = input('text', '', { placeholder: 'Paste ticket code', 'aria-label': 'Ticket code' });
  const manual = button('btn primary', '', 'Check in');
  manual.addEventListener('click', () => {
    const t = code.value.trim();
    if (t) void submit({ token: t }).then(() => (code.value = ''));
  });
  const video = el('video', 'scan-video');
  video.setAttribute('playsinline', '');
  video.muted = true;
  video.hidden = true;
  const cam = actionButton(
    'Scan with camera',
    async () => {
      if (typeof BarcodeDetector === 'undefined')
        return void toast(
          'This browser cannot scan QR codes. Paste the code or use the list.',
          'error',
          7000,
        );
      const det = new BarcodeDetector({ formats: ['qr_code'] });
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      let last = '';
      while (!stopped && stream.active) {
        const hit = (await det.detect(video).catch(() => []))[0]?.rawValue;
        if (hit && hit !== last) {
          last = hit;
          await submit({ token: hit });
          setTimeout(() => (last = ''), 4000); // the same code may be tried again after 4 s
        }
        await new Promise((r) => setTimeout(r, 300));
      }
    },
    'btn',
    'camera',
  );
  const off = onLive((e) => {
    if (e.type === 'checkin' && String(e.event_id) === id) void reload();
  });
  const stop = () => {
    stopped = true;
    stream?.getTracks().forEach((t) => t.stop());
    off();
  };
  addEventListener('pagehide', stop);

  reload()
    .then(() =>
      host.replaceChildren(
        el('section', 'panel', counter, el('div', 'row', cam), video, el('div', 'row', code, manual), result),
        el('section', 'panel', el('h2', '', 'Attendees'), list),
      ),
    )
    .catch((e: unknown) => host.replaceChildren(errorState(e)));
  return host;
}
