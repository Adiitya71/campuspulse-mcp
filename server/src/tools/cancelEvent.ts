import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { NotFoundError } from '../lib/errors.js';
import { cancelEventCore } from '../portal/eventsService.js';
import { registerTool } from './defineTool.js';
import { Id, IdempotencyKey } from './schemas.js';

/**
 * cancel_event: cancels an event the caller organizes (admins: any) and notifies everyone registered.
 * Two steps on purpose, so a chat model cannot do it by accident: without `confirm: true` the tool only
 * reports how many people would be told and changes nothing; the assistant must ask the user and call again.
 * Errors: NOT_FOUND, FORBIDDEN (someone else's event), CONFLICT (already cancelled), VALIDATION (past).
 */
const Input = z
  .object({
    event_id: Id,
    reason: z.string().trim().max(300).default('').describe('Shown to the people who registered'),
    idempotency_key: IdempotencyKey,
    confirm: z.boolean().default(false).describe('Must be true to actually cancel. Ask the user first.'),
  })
  .strict();
const Output = z.object({
  status: z.enum(['confirmation_required', 'cancelled']),
  event_id: z.number(),
  event_title: z.string(),
  registered: z.number(),
  notified: z.number(),
});

export function registerCancelEvent(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'cancel_event',
    title: 'Cancel an event',
    description:
      'Cancel an event you organize (organizers and admins) and notify everyone registered. IMPORTANT: first call without confirm to see how many people are affected, ask the user to confirm, then call again with confirm=true.',
    input: Input,
    output: Output,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run({ event_id, reason, confirm }, { deps, principal }) {
      const ev = deps.repos.getEvent(event_id);
      if (!ev) throw new NotFoundError(`Event #${event_id} does not exist.`);
      const base = { event_id, event_title: ev.title, registered: ev.registered };
      if (!confirm) {
        return {
          text: `Cancelling #${event_id} ${JSON.stringify(ev.title)} would notify ${ev.registered} registered people. Nothing was changed. Ask the user to confirm, then call cancel_event again with confirm=true.`,
          structured: { status: 'confirmation_required' as const, ...base, notified: 0 },
        };
      }
      const notified = await cancelEventCore(
        deps,
        { userId: principal.userId, role: principal.role },
        event_id,
        reason,
      );
      return {
        text: `Event #${event_id} ${JSON.stringify(ev.title)} is cancelled. ${notified} registered people were notified.`,
        structured: { status: 'cancelled' as const, ...base, notified },
      };
    },
  });
}
