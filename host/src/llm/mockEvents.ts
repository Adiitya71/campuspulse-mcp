import type { LlmResponse, Turn } from './types.js';
import { offsetFor, timeFrom, venueFrom } from './mock.js';

/**
 * Offline "model" planning for managing events by chat (organizers and admins):
 *   "change event #12 capacity to 80" / "rename event #12 to \"Hack Night\"" / "move event #12 to 5pm"
 *       -> update_event (a time change first reads the event, to keep its date)
 *   "cancel event #12"  -> cancel_event without confirm; the assistant asks, "yes" then confirms.
 * Students have neither tool, so for them these sentences fall through to the older intents
 * (e.g. "cancel #12" still cancels their own registration).
 */
type Result = { name: string; response: Record<string, unknown> };
export interface Ctx {
  msg: string;
  eventId: number | undefined;
  history: Turn[];
  results: Result[];
  has: (tool: string) => boolean;
  call: (name: string, args: Record<string, unknown>) => LlmResponse;
  tz: string;
}
const CONFIRM_MARKER = /cancelling event #(\d+)/i;

const structured = (r: Result | undefined) =>
  (r?.response.structuredContent ?? {}) as Record<string, unknown>;
const failedText = (r: Result) =>
  `That didn't work: ${(structured(r).error as { message?: string } | undefined)?.message ?? String(r.response.text ?? 'unknown error')}`;

export function planManageEvent(c: Ctx): LlmResponse | undefined {
  const last = c.results.at(-1);
  const prevModel = [...c.history]
    .slice(
      0,
      c.history.findLastIndex((t) => t.role === 'user'),
    )
    .reverse()
    .find((t) => t.role === 'model' && t.text);
  const pending = prevModel?.role === 'model' ? CONFIRM_MARKER.exec(prevModel.text ?? '') : null;

  // ---- "yes" after "Cancelling event #12 will notify N people. Reply yes to confirm." ----
  if (pending && /^\s*(yes|yep|yeah|confirm|go ahead|do it|sure)\b/i.test(c.msg) && c.has('cancel_event')) {
    if (!last) return c.call('cancel_event', { event_id: Number(pending[1]), confirm: true });
    return { text: last.response.isError ? failedText(last) : cancelledText(last) };
  }

  // ---- cancel an event (not a registration) ----
  if (
    c.has('cancel_event') &&
    /\bcancel\b[^.?!]*\bevent\b/.test(c.msg) &&
    !/registration|booking|\bmy\b/.test(c.msg)
  ) {
    if (!c.eventId) return { text: 'Which event? Say e.g. "cancel event #12".' };
    if (!last) return c.call('cancel_event', { event_id: c.eventId, confirm: false });
    if (last.response.isError) return { text: failedText(last) };
    const s = structured(last);
    if (s.status === 'confirmation_required')
      return {
        text: `Cancelling event #${s.event_id} "${s.event_title}" will notify ${s.registered} registered people. Reply "yes" to confirm, or ignore this to keep the event.`,
      };
    return { text: cancelledText(last) };
  }

  // ---- edit an event ----
  if (
    c.has('update_event') &&
    c.eventId &&
    /\b(edit|update|change|rename|move|reschedule|set)\b/.test(c.msg)
  ) {
    const patch: Record<string, unknown> = {};
    const cap =
      /\b(?:capacity|seats|limit)\s*(?:to|of|is|=|:)?\s*(\d{1,5})\b/.exec(c.msg) ??
      /\b(\d{1,5})\s*(?:seats|people|capacity)\b/.exec(c.msg);
    if (cap) patch.capacity = Number(cap[1]);
    const title =
      /["“]([^"”]{3,120})["”]/.exec(c.msg)?.[1] ??
      /\brename\b.*?\bto\s+([^,.;]{3,120})/.exec(c.msg)?.[1]?.trim();
    if (title) patch.title = title;
    const venue = /\b(?:venue|to the|at the|at)\b/.test(c.msg) ? venueFrom(c.msg) : undefined;
    if (venue) patch.venue_id = venue;
    const time = /\b(?:to|at)\b/.test(c.msg) ? timeFrom(c.msg) : undefined;

    if (last?.name === 'update_event')
      return { text: last.response.isError ? failedText(last) : updatedText(last) };
    if (time && last?.name !== 'get_event_details')
      return c.call('get_event_details', { event_id: c.eventId });
    if (time && last?.name === 'get_event_details') {
      if (last.response.isError) return { text: failedText(last) };
      const ev = structured(last).event as { starts_at: string };
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: c.tz }).format(new Date(ev.starts_at));
      patch.starts_at = `${date}T${time}:00${offsetFor(c.tz, date)}`;
    }
    if (!Object.keys(patch).length)
      return {
        text: `What should I change for event #${c.eventId}? I can change the title, capacity, venue or start time.`,
      };
    return c.call('update_event', { event_id: c.eventId, ...patch });
  }
  return undefined;
}

function cancelledText(r: Result): string {
  const s = structured(r);
  return `Event #${s.event_id} "${s.event_title}" is cancelled. ${s.notified} registered people were notified.`;
}
function updatedText(r: Result): string {
  const e = structured(r).event as {
    id: number;
    title: string;
    local_time: string;
    venue: { name: string };
    capacity: number;
  };
  return `Updated #${e.id} "${e.title}": ${e.local_time} at ${e.venue.name}, capacity ${e.capacity}.`;
}
