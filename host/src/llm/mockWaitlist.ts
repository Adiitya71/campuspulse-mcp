import type { LlmResponse } from './types.js';
import type { Ctx } from './mockEvents.js';

/**
 * Offline "model" planning for the waitlist and check-in:
 *   "join the waitlist for #12" / "put me on the waitlist for event 12"  -> join_waitlist
 *   "leave the waitlist for #12"                                         -> leave_waitlist
 *   "check in user 7 to event 12" (organizers and admins)                -> check_in (manual entry)
 * The tools' own text is already a clear sentence, so after the call it is shown as the answer.
 */
export function planWaitlist(c: Ctx): LlmResponse | undefined {
  const last = c.results.at(-1);
  const answer = (): LlmResponse => ({
    text: last!.response.isError
      ? `That didn't work: ${String(last!.response.text ?? 'unknown error').replace(/^[A-Z_]+:\s*/, '')}`
      : String(last!.response.text ?? 'Done.'),
  });

  if (/\b(wait ?list|waiting list)\b/.test(c.msg)) {
    if (!c.eventId) return { text: 'Which event? Say e.g. "join the waitlist for #12".' };
    const leave = /\b(leave|quit|remove|exit|cancel|off)\b/.test(c.msg);
    if (!last) return c.call(leave ? 'leave_waitlist' : 'join_waitlist', { event_id: c.eventId });
    return answer();
  }

  if (/\bcheck[- ]?in\b/.test(c.msg)) {
    const user = /\buser\s*#?(\d+)/.exec(c.msg)?.[1];
    if (!c.eventId || !user)
      return { text: 'Say e.g. "check in user 7 to event 12" (or scan the ticket on the check-in page).' };
    if (!last) return c.call('check_in', { event_id: c.eventId, user_id: Number(user) });
    return answer();
  }
  return undefined;
}
