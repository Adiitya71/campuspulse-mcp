import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { publishSeats } from '../services/waitlist.js';
import { registerTool } from './defineTool.js';
import { Id, IdempotencyKey } from './schemas.js';

const Input = z
  .object({
    event_id: Id,
    user_id: Id.optional().describe('Defaults to the caller. Only admins may register someone else.'),
    idempotency_key: IdempotencyKey,
  })
  .strict();

const Output = z.object({
  status: z.enum(['registered', 'already_registered']),
  event_id: z.number(),
  event_title: z.string(),
  user_id: z.number(),
  seats_left: z.number(),
});

export type RegistrationOutcome = z.infer<typeof Output>;

/**
 * Core registration logic, run inside one IMMEDIATE transaction so the capacity check
 * and the insert cannot interleave with another registration (no overbooking).
 * Idempotent: registering twice returns `already_registered` and creates no second row.
 */
export function registerUserForEvent(deps: AppDeps, eventId: number, userId: number): RegistrationOutcome {
  const { repos } = deps;
  const tx = repos.db.transaction((): RegistrationOutcome => {
    const ev = repos.getEvent(eventId);
    if (!ev) throw new NotFoundError(`Event #${eventId} does not exist.`);
    if (!repos.getUser(userId)) throw new NotFoundError(`User #${userId} does not exist.`);
    if (ev.cancelled_at) throw new ValidationError(`Event #${ev.id} was cancelled.`);
    const base = { event_id: ev.id, event_title: ev.title, user_id: userId };
    if (repos.isRegistered(ev.id, userId)) {
      return { status: 'already_registered', ...base, seats_left: Math.max(0, ev.capacity - ev.registered) };
    }
    if (ev.starts_at <= deps.now().toISOString()) {
      throw new ValidationError(
        `Registration for #${ev.id} is closed because the event has already started.`,
      );
    }
    if (ev.registered >= ev.capacity) {
      throw new ConflictError(
        `Event #${ev.id} is full (${ev.capacity}/${ev.capacity}). You can join the waitlist (join_waitlist) and will be registered automatically if a seat opens.`,
        { reason: 'EVENT_FULL' },
      );
    }
    repos.insertRegistration(ev.id, userId, deps.now().toISOString());
    repos.db.prepare('DELETE FROM waitlist WHERE event_id = ? AND user_id = ?').run(ev.id, userId);
    return { status: 'registered', ...base, seats_left: ev.capacity - ev.registered - 1 };
  });
  const out = tx.immediate();
  if (out.status === 'registered') publishSeats(deps, eventId);
  return out;
}

/**
 * register_for_event: registers the caller (or, for admins, `user_id`) for an event.
 * Enforces capacity, rejects started events, is idempotent for duplicates.
 * Errors: NOT_FOUND, FORBIDDEN (registering another user), CONFLICT (EVENT_FULL), VALIDATION (closed).
 * Called by the LLM and directly from the events board iframe (app.callServerTool).
 */
export function registerRegisterForEvent(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'register_for_event',
    title: 'Register for an event',
    description:
      'Register the current user for an event (by event_id). Safe to retry: a duplicate registration is reported, not repeated. Fails if the event is full or has started.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run({ event_id, user_id }, { deps, principal }) {
      const target = user_id ?? principal.userId;
      if (target !== principal.userId && principal.role !== 'admin') {
        throw new ForbiddenError('You can only register yourself.');
      }
      const r = registerUserForEvent(deps, event_id, target);
      const who = target === principal.userId ? 'You are' : `User #${target} is`;
      const text =
        r.status === 'registered'
          ? `${who} now registered for #${r.event_id} ${JSON.stringify(r.event_title)}. Seats left: ${r.seats_left}.`
          : `${who} already registered for #${r.event_id} ${JSON.stringify(r.event_title)} (no change).`;
      return { text, structured: r };
    },
  });
}
