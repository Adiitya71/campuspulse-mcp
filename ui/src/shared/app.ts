import './zodJitless.js'; // must stay first
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import type { CallToolResult } from '@modelcontextprotocol/client';

export type { CallToolResult };

export interface ViewHandlers {
  /** Called with the tool result the host pushes (ui/notifications/tool-result). */
  onResult(result: CallToolResult): void;
  /** Called when the host sends the tool arguments (before the result arrives). */
  onInput?(args: Record<string, unknown>): void;
  onConnectError?(err: unknown): void;
}

function applyContext(ctx: McpUiHostContext | undefined): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

/**
 * Creates the ext-apps `App`, follows the host theme and wires tool input/result handlers.
 * Handlers are registered before connect() so no early notification is missed.
 */
export function startView(name: string, handlers: ViewHandlers): App {
  const app = new App({ name: `campuspulse-${name}`, version: '1.0.0' });
  app.ontoolinput = (p) => handlers.onInput?.((p.arguments ?? {}) as Record<string, unknown>);
  app.ontoolresult = (result) => handlers.onResult(result);
  app.onhostcontextchanged = (ctx) => applyContext(ctx);
  app.onteardown = async () => ({});
  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches)
    document.documentElement.dataset.theme = 'dark';
  app
    .connect()
    .then(() => applyContext(app.getHostContext()))
    .catch((err: unknown) => handlers.onConnectError?.(err));
  return app;
}

/** Extracts `{code, message}` from an isError tool result. */
export function toolError(
  r: CallToolResult,
): { code: string; message: string; details: Record<string, unknown> } | null {
  if (!r.isError) return null;
  const err = (r.structuredContent as { error?: Record<string, unknown> } | undefined)?.error;
  const text = r.content?.find((c) => c.type === 'text');
  const message =
    (err?.message as string | undefined) ?? (text && 'text' in text ? text.text : 'Unknown error');
  return { code: (err?.code as string | undefined) ?? 'ERROR', message, details: err ?? {} };
}
