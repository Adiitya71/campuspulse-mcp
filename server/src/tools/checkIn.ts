import * as z from 'zod/v4';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { checkIn } from '../services/tickets.js';
import { registerTool } from './defineTool.js';
import { Id, IdempotencyKey } from './schemas.js';

/**
 * check_in: the organizer (of that event) or an admin checks an attendee in, either by scanning the signed
 * ticket (`token`) or by manual entry (`event_id` + `user_id`). A second scan of the same person is rejected
 * with ALREADY_CHECKED_IN. Errors: VALIDATION (bad/expired ticket, not registered, too early/late),
 * FORBIDDEN (someone else's event), CONFLICT (already checked in).
 */
const Input = z
  .object({
    token: z.string().max(300).optional().describe('The ticket string from the QR code.'),
    event_id: Id.optional().describe('Manual entry: the event.'),
    user_id: Id.optional().describe('Manual entry: the attendee.'),
    idempotency_key: IdempotencyKey,
  })
  .strict();

export function registerCheckIn(server: McpServer, deps: AppDeps, principal: Principal): void {
  registerTool(server, deps, principal, {
    name: 'check_in',
    title: 'Check an attendee in',
    description:
      'Check an attendee in to an event you organize: pass the scanned ticket `token`, or `event_id` + `user_id` for manual entry. Each attendee can be checked in once.',
    input: Input,
    output: z.object({
      status: z.literal('checked_in'),
      event_id: z.number(),
      user_id: z.number(),
      attendee: z.string(),
      checked_in: z.number(),
      registered: z.number(),
    }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { deps, principal }) {
      const r = checkIn(deps, principal, args);
      return { text: `${r.attendee} is checked in (${r.checked_in} of ${r.registered}).`, structured: r };
    },
  });
}
