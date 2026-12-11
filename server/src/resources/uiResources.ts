import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/server';
import { RESOURCE_MIME_TYPE, registerAppResource } from '@modelcontextprotocol/ext-apps/server';
import type { ResourceName } from '../auth/policy.js';
import { canReadResource } from '../auth/policy.js';
import type { Principal } from '../auth/principal.js';
import { ForbiddenError, toProtocolError } from '../lib/errors.js';
import { UI_URIS } from './uiUris.js';

const UI_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../ui/dist');

/**
 * Strictest UI metadata: the views are self-contained single files, so they need
 * no network (connect), external resources, nested frames or device permissions.
 */
export const UI_META = {
  ui: {
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
    permissions: {},
    prefersBorder: true,
  },
};

const cache = new Map<string, string>();

/** Loads a built view. If the UI was not built yet, returns a small explanatory page. */
export function loadViewHtml(file: string): string {
  const hit = cache.get(file);
  if (hit) return hit;
  const full = path.join(UI_DIST, file);
  if (!fs.existsSync(full)) {
    return `<!doctype html><meta charset="utf-8"><title>CampusPulse</title><p>View not built. Run <code>npm run build:ui</code>.</p>`;
  }
  const html = fs.readFileSync(full, 'utf8');
  if (process.env.NODE_ENV === 'production') cache.set(file, html);
  return html;
}

const VIEWS: Array<{ name: ResourceName; uri: string; file: string; title: string }> = [
  { name: 'ui_events', uri: UI_URIS.events, file: 'events.html', title: 'Events board' },
  { name: 'ui_schedule', uri: UI_URIS.schedule, file: 'schedule.html', title: 'Schedule view' },
  { name: 'ui_dashboard', uri: UI_URIS.dashboard, file: 'dashboard.html', title: 'Analytics dashboard' },
];

/** Registers the three `ui://` MCP App views, served as `text/html;profile=mcp-app`. */
export function registerUiResources(server: McpServer, _deps: unknown, principal: Principal): void {
  for (const v of VIEWS) {
    registerAppResource(
      server,
      v.name,
      v.uri,
      {
        title: v.title,
        description: `CampusPulse ${v.title} (MCP App)`,
        mimeType: RESOURCE_MIME_TYPE,
        _meta: UI_META,
      },
      async () => {
        if (!canReadResource(principal.role, v.name)) throw toProtocolError(new ForbiddenError(), 'ui');
        return {
          contents: [
            { uri: v.uri, mimeType: RESOURCE_MIME_TYPE, text: loadViewHtml(v.file), _meta: UI_META },
          ],
        };
      },
    );
  }
}
