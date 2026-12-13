import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { promoteWaitlist, publishSeats } from '../services/waitlist.js';
import { registerTool } from './defineTool.js';
import { Id, IdempotencyKey } from './schemas.js';

const Input = z
  .object({
    event_id: Id.describe('Event id, e.g. from search_events'),
    user_id: Id.optional().describe('Admins only: cancel for another user'),
    idempotency_key: IdempotencyKey,
  })
  .strict();
const Output = z.object({
  status: z.enum(['cancelled', 'not_registered']),
  event_id: z.number(),
  event_title: z.string(),
  user_id: z.number(),
  seats_left: z.number(),
  promoted: z.number().optional().describe('Students moved up from the waitlist into the freed seat.'),
});

export type CancellationOutcome = z.infer<typeof Output>;

/**
 * Core cancellation logic, in one IMMEDIATE transaction (mirrors registerUserForEvent).
 * Idempotent: cancelling when not registered returns `not_registered` and changes nothing.
 * Closed once the event has started.
 */
export function cancelUserRegistration(deps: AppDeps, eventId: number, userId: number): CancellationOutcome {
  const { repos } = deps;
  const tx = repos.db.transaction((): CancellationOutcome => {
    const ev = repos.getEvent(eventId);
    if (!ev) throw new NotFoundError(`Event #${eventId} does not exist.`);
    const base = { event_id: ev.id, event_title: ev.title, user_id: userId };
    if (!repos.isRegistered(ev.id, userId)) {
      return { status: 'not_registered', ...base, seats_left: Math.max(0, ev.capacity - ev.registered) };
    }
    if (ev.starts_at <= deps.now().toISOString()) {
      throw new ValidationError(
        `Cancellation for #${ev.id} is closed because the event has already started.`,
      );
    }
    repos.deleteRegistration(ev.id, userId);
    const promoted = promoteWaitlist(deps, ev.id).length;
    return {
      status: 'cancelled',
      ...base,
      seats_left: ev.capacity - ev.registered + 1 - promoted,
      ...(promoted ? { promoted } : {}),
    };
  });
  const out = tx.immediate();
  if (out.status === 'cancelled') publishSeats(deps, eventId);
  return out;
}

/**
 * cancel_registration: cancels the caller's (or, for admins, `user_id`'s) registration.
 * Errors: NOT_FOUND, FORBIDDEN (cancelling for another user), VALIDATION (event started).
 * Called by the LLM and from the event detail view (app.callServerTool).
 */
export function registerCancelRegistration(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'cancel_registration',
    title: 'Cancel a registration',
    description:
      'Cancel the current user’s registration for an event (by event_id), freeing the seat. Safe to retry: cancelling when not registered changes nothing. Not possible once the event has started.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run({ event_id, user_id }, { deps, principal }) {
      const target = user_id ?? principal.userId;
      if (target !== principal.userId && principal.role !== 'admin') {
        throw new ForbiddenError('You can only cancel your own registration.');
      }
      const r = cancelUserRegistration(deps, event_id, target);
      const who = target === principal.userId ? 'Your' : `User #${target}'s`;
      const text =
        r.status === 'cancelled'
          ? `${who} registration for #${r.event_id} ${JSON.stringify(r.event_title)} is cancelled. Seats left: ${r.seats_left}.`
          : `${target === principal.userId ? 'You were' : `User #${target} was`} not registered for #${r.event_id} ${JSON.stringify(r.event_title)} (no change).`;
      return { text, structured: r };
    },
  });
}
