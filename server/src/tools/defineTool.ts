import { randomUUID } from 'node:crypto';
import type {
  CallToolResult,
  McpServer,
  StandardSchemaWithJSON,
  ToolAnnotations,
  ToolCallback,
} from '@modelcontextprotocol/server';
import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import type * as z from 'zod/v4';
import { canUseTool, type ToolName } from '../auth/policy.js';
import type { Principal } from '../auth/principal.js';
import type { AppDeps } from '../context.js';
import { createHash } from 'node:crypto';
import { writeAudit } from '../lib/audit.js';
import { AppError, ConflictError, ForbiddenError, toToolError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { metrics } from '../lib/metrics.js';

/** Hash of the call's arguments without the key itself (same key + same arguments = same request). */
function hashArgs(args: unknown): string {
  const { idempotency_key: _k, ...rest } = args as Record<string, unknown>;
  return createHash('sha256')
    .update(JSON.stringify(rest, Object.keys(rest).sort()))
    .digest('hex');
}

/** Per-call context handed to every tool implementation. */
export interface ToolContext {
  deps: AppDeps;
  principal: Principal;
  requestId: string;
}

/** What a tool implementation returns: text for the model/user, structured data for UIs and clients. */
export interface ToolOutput<O extends Record<string, unknown> = Record<string, unknown>> {
  text: string;
  structured: O;
}

export interface ToolDefinition<I extends z.ZodObject, O extends z.ZodObject> {
  name: ToolName;
  title: string;
  description: string;
  input: I;
  output: O;
  annotations?: ToolAnnotations;
  /** When set, the tool is linked to this `ui://` resource (MCP Apps). */
  uiResourceUri?: string;
  run(args: z.output<I>, ctx: ToolContext): Promise<ToolOutput<z.input<O>>>;
}

/**
 * Wraps a zod schema so that a failed validation is also written to the audit log.
 * Validation itself is still done by the SDK through the Standard Schema interface,
 * and the JSON Schema shown in `tools/list` is the unchanged zod-generated one.
 */
function withAuditOnInvalid<I extends z.ZodObject>(
  schema: I,
  allowed: boolean,
  onInvalid: (value: unknown, msg: string) => void,
): I {
  const std = schema['~standard'];
  const wrapped: StandardSchemaWithJSON = {
    '~standard': {
      ...std,
      validate: (value: unknown) => {
        // Authorization before validation: a caller who may not use the tool gets FORBIDDEN
        // from the handler, never schema details of a tool hidden from them.
        if (!allowed) return { value: {} };
        const result = std.validate(value);
        const check = (r: Awaited<typeof result>) => {
          if (r.issues?.length) onInvalid(value, r.issues.map((i) => i.message).join('; '));
          return r;
        };
        return result instanceof Promise ? result.then(check) : check(result);
      },
    },
  };
  return wrapped as unknown as I;
}

/**
 * Registers a tool with RBAC re-check, audit logging, request ids and safe error handling.
 * Every tool is registered for every caller; `tools/list` is filtered per role by
 * middleware in createServer, and calling a hidden tool returns FORBIDDEN (and is audited).
 */
export function registerTool<I extends z.ZodObject, O extends z.ZodObject>(
  server: McpServer,
  deps: AppDeps,
  principal: Principal,
  def: ToolDefinition<I, O>,
): void {
  const audit = (args: unknown, outcome: string, requestId: string) =>
    writeAudit(deps.repos, {
      userId: principal.userId,
      tool: def.name,
      args,
      outcome,
      requestId,
      ts: deps.now(),
    });

  const inputSchema = withAuditOnInvalid(def.input, canUseTool(principal.role, def.name), (value, msg) => {
    const requestId = randomUUID();
    audit(value, 'error:VALIDATION', requestId);
    logger.info('tool input rejected', { requestId, tool: def.name, userId: principal.userId, issues: msg });
  });

  const callback = async (args: z.output<I>): Promise<CallToolResult> => {
    const requestId = randomUUID();
    const started = Date.now();
    try {
      if (!canUseTool(principal.role, def.name)) {
        throw new ForbiddenError(`Your role (${principal.role}) cannot use ${def.name}.`);
      }
      // Idempotency: a repeated call with the same key replays the first result instead of acting twice.
      const idemKey = (args as { idempotency_key?: string }).idempotency_key;
      const argsHash = idemKey ? hashArgs(args) : '';
      if (idemKey) {
        const prev = deps.repos.db
          .prepare(
            'SELECT args_hash, result_json FROM idempotency WHERE user_id = ? AND tool = ? AND key = ?',
          )
          .get(principal.userId, def.name, idemKey) as { args_hash: string; result_json: string } | undefined;
        if (prev) {
          if (prev.args_hash !== argsHash)
            throw new ConflictError('That idempotency_key was already used with different arguments.', {
              reason: 'IDEMPOTENCY_KEY_REUSED',
            });
          audit(args, 'ok:replayed', requestId);
          return JSON.parse(prev.result_json) as CallToolResult;
        }
      }
      const out = await def.run(args, { deps, principal, requestId });
      audit(args, 'ok', requestId);
      metrics.inc('mcp_tool_calls_total', 'MCP tool calls', { tool: def.name, outcome: 'ok' });
      const result: CallToolResult = {
        content: [{ type: 'text', text: out.text }],
        structuredContent: out.structured,
      };
      if (idemKey)
        deps.repos.db
          .prepare(
            'INSERT OR IGNORE INTO idempotency (user_id, tool, key, args_hash, result_json, created_at) VALUES (?,?,?,?,?,?)',
          )
          .run(
            principal.userId,
            def.name,
            idemKey,
            argsHash,
            JSON.stringify(result),
            deps.now().toISOString(),
          );
      logger.info('tool ok', {
        requestId,
        tool: def.name,
        userId: principal.userId,
        ms: Date.now() - started,
      });
      return result;
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'INTERNAL';
      audit(args, `error:${code}`, requestId);
      metrics.inc('mcp_tool_calls_total', 'MCP tool calls', { tool: def.name, outcome: code });
      logger.info('tool error', { requestId, tool: def.name, userId: principal.userId, code });
      return toToolError(err, requestId);
    }
  };

  // The definition is fully typed above; erase the generics at the SDK boundary.
  const config = {
    title: def.title,
    description: def.description,
    inputSchema: inputSchema as unknown as StandardSchemaWithJSON,
    outputSchema: def.output as unknown as StandardSchemaWithJSON,
    annotations: def.annotations ?? {},
  };
  const cb = callback as unknown as ToolCallback<StandardSchemaWithJSON>;
  if (def.uiResourceUri) {
    // registerAppTool sets both _meta.ui.resourceUri and the legacy _meta["ui/resourceUri"].
    registerAppTool(server, def.name, { ...config, _meta: { ui: { resourceUri: def.uiResourceUri } } }, cb);
  } else {
    server.registerTool(def.name, config, cb);
  }
}
