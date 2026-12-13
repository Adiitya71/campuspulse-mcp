/**
 * Live updates in the portal: one Server-Sent Events connection to /api/stream (seat counts, my waitlist
 * position, new notifications, check-in counts). EventSource cannot send an Authorization header, so this
 * reads the stream with fetch and the in-memory access token. It reconnects with a growing delay, uses the
 * newest token each time (the token is refreshed in the background), and stops when the page is left.
 * Pages subscribe with `onLive` and only touch the numbers they show; nothing here changes server data.
 */
import { getToken } from '../bridge/token.js';
import { apiOrigin } from './kit.js';

export type LiveEvent =
  | { type: 'hello'; unread: number }
  | { type: 'seats'; event_id: number; seats_left: number; waitlist: number }
  | { type: 'waitlist'; event_id: number; position: number | null; promoted?: boolean }
  | { type: 'notification'; unread: number }
  | { type: 'checkin'; event_id: number; checked_in: number };

const handlers = new Set<(e: LiveEvent) => void>();
let running = false;
let controller: AbortController | undefined;

export function onLive(fn: (e: LiveEvent) => void): () => void {
  handlers.add(fn);
  return () => handlers.delete(fn);
}

async function connectOnce(): Promise<void> {
  controller = new AbortController();
  const res = await fetch(`${apiOrigin()}/api/stream`, {
    headers: { Authorization: `Bearer ${getToken() ?? ''}`, Accept: 'text/event-stream' },
    signal: controller.signal,
  });
  if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const frame = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const data = frame
        .split('\n')
        .find((l) => l.startsWith('data: '))
        ?.slice(6);
      if (!data) continue;
      try {
        const ev = JSON.parse(data) as LiveEvent;
        for (const h of handlers) h(ev);
      } catch {
        /* ignore a malformed frame */
      }
    }
  }
}

export function startLive(): void {
  if (running) return;
  running = true;
  let delay = 1000;
  void (async () => {
    while (running) {
      try {
        await connectOnce();
        delay = 1000;
      } catch {
        delay = Math.min(delay * 2, 30_000);
      }
      await new Promise((r) => setTimeout(r, delay));
    }
  })();
  addEventListener('pagehide', stopLive);
}

export function stopLive(): void {
  running = false;
  controller?.abort();
}
