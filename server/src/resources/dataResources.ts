import { randomUUID } from 'node:crypto';
import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/server';
import { canReadResource, type ResourceName } from '../auth/policy.js';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { ForbiddenError, NotFoundError, toProtocolError } from '../lib/errors.js';
import { rulesMarkdown } from '../rules.js';
import { presentEvent } from '../tools/present.js';

/** Runs a resource read with a policy re-check; errors become JSON-RPC errors (no stack traces). */
function guarded<T>(principal: Principal, name: ResourceName, fn: () => T): T {
  const requestId = randomUUID();
  try {
    if (!canReadResource(principal.role, name))
      throw new ForbiddenError(`Your role cannot read this resource.`);
    return fn();
  } catch (err) {
    throw toProtocolError(err, requestId);
  }
}

const json = (uri: string, data: unknown) => ({
  contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
});

/**
 * Data resources:
 * - campus://venues               all venues (JSON)
 * - campus://events/{id}          one event (resource template; lists upcoming events)
 * - campus://policies/event-rules the booking rules (markdown) for the LLM to read
 * - campus://audit/recent         last 50 audit entries (admin only)
 */
export function registerDataResources(server: McpServer, deps: AppDeps, principal: Principal): void {
  server.registerResource(
    'venues',
    'campus://venues',
    {
      title: 'Campus venues',
      description: 'All bookable venues with capacity and indoor/outdoor flag',
      mimeType: 'application/json',
    },
    (uri) =>
      guarded(principal, 'venues', () =>
        json(
          uri.href,
          deps.repos.listVenues().map((v) => ({
            id: v.id,
            name: v.name,
            outdoor: v.indoor === 0,
            capacity: v.capacity,
            lat: v.lat,
            lon: v.lon,
          })),
        ),
      ),
  );

  server.registerResource(
    'event',
    new ResourceTemplate('campus://events/{id}', {
      list: () => ({
        resources: deps.repos
          .searchEvents({ from: deps.now().toISOString(), limit: 50, offset: 0 })
          .rows.map((e) => ({
            uri: `campus://events/${e.id}`,
            name: `event-${e.id}`,
            title: e.title,
            mimeType: 'application/json',
          })),
      }),
    }),
    { title: 'Campus event', description: 'One event by id (JSON)', mimeType: 'application/json' },
    (uri, variables) =>
      guarded(principal, 'event', () => {
        const raw = Array.isArray(variables.id) ? variables.id[0] : variables.id;
        const id = Number(raw);
        if (!Number.isInteger(id) || id < 1) throw new NotFoundError(`No event at ${uri.href}.`);
        const e = deps.repos.getEvent(id);
        if (!e) throw new NotFoundError(`Event #${id} does not exist.`);
        return json(uri.href, presentEvent(e, deps));
      }),
  );

  server.registerResource(
    'event_rules',
    'campus://policies/event-rules',
    {
      title: 'Event rules',
      description: 'Booking rules: capacity, booking window, hours, conflicts',
      mimeType: 'text/markdown',
    },
    (uri) =>
      guarded(principal, 'event_rules', () => ({
        contents: [
          { uri: uri.href, mimeType: 'text/markdown', text: rulesMarkdown(deps.config.campus.timezone) },
        ],
      })),
  );

  server.registerResource(
    'audit_recent',
    'campus://audit/recent',
    {
      title: 'Recent audit log',
      description: 'Last 50 tool calls (admin only)',
      mimeType: 'application/json',
    },
    (uri) =>
      guarded(principal, 'audit_recent', () =>
        json(
          uri.href,
          deps.repos
            .recentAudit(50)
            .map((a) => ({ ...a, args: JSON.parse(a.args_json) as unknown, args_json: undefined })),
        ),
      ),
  );
}
