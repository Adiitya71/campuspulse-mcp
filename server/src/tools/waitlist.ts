import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { joinWaitlist, leaveWaitlist } from '../services/waitlist.js';
import { registerTool } from './defineTool.js';
import { Id, IdempotencyKey } from './schemas.js';

/**
 * join_waitlist / leave_waitlist: the queue for a full event. Joining is only possible while the event is
 * full; when a seat opens the first person in line is registered automatically (same transaction as the
 * cancellation) and notified. Both calls are safe to repeat.
 */
const Input = z.object({ event_id: Id, idempotency_key: IdempotencyKey }).strict();

export function registerJoinWaitlist(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'join_waitlist',
    title: 'Join the waitlist',
    description:
      'Join the waitlist of a FULL event (by event_id). If a seat opens you are registered automatically and notified. Fails if the event still has seats (register instead).',
    input: Input,
    output: z.object({
      event_id: z.number(),
      position: z.number().nullable(),
      size: z.number(),
      joined: z.boolean(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run({ event_id }, { deps, principal }) {
      const r = joinWaitlist(deps, event_id, principal.userId);
      return {
        text: r.joined
          ? `You are number ${r.position} of ${r.size} on the waitlist for event #${event_id}.`
          : `You were already on the waitlist for event #${event_id} (number ${r.position} of ${r.size}).`,
        structured: r,
      };
    },
  });
}

export function registerLeaveWaitlist(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'leave_waitlist',
    title: 'Leave the waitlist',
    description: 'Leave the waitlist of an event (by event_id). Safe to repeat.',
    input: Input,
    output: z.object({ event_id: z.number(), left: z.boolean() }),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run({ event_id }, { deps, principal }) {
      const r = leaveWaitlist(deps, event_id, principal.userId);
      return {
        text: r.left
          ? `You left the waitlist for event #${event_id}.`
          : `You were not on the waitlist for event #${event_id}.`,
        structured: { event_id, ...r },
      };
    },
  });
}
