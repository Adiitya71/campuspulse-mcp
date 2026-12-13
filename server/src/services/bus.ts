/**
 * Tiny in-process event bus behind the live updates (Server-Sent Events). Services publish what changed
 * (seat counts, waitlist positions, notifications); the SSE route fans each message out to the sockets
 * that may see it. Only ids and counts travel on the bus, never personal data.
 */
export type LiveEvent =
  | { type: 'seats'; event_id: number; seats_left: number; waitlist: number }
  | { type: 'waitlist'; user_id: number; event_id: number; position: number | null; promoted?: boolean }
  | { type: 'notification'; user_id: number; unread: number }
  | { type: 'checkin'; event_id: number; checked_in: number };

type Listener = (e: LiveEvent) => void;

export class LiveBus {
  private readonly listeners = new Set<Listener>();
  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  publish(e: LiveEvent): void {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch {
        /* one broken listener must never stop the others */
      }
    }
  }
  get size(): number {
    return this.listeners.size;
  }
}
