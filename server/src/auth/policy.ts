import type { Role } from '../db/types.js';

/**
 * Central RBAC policy: which role may use which tool, resource and prompt.
 * Used twice: (1) by the list-filter middleware in createServer.ts, so `tools/list`,
 * `resources/list` and `prompts/list` only show what the caller's role may use, and
 * (2) re-checked inside every handler before input validation (defence in depth).
 * Row-level rules (students register only themselves, organizers see only their
 * own analytics) live in the individual tool handlers.
 */
export const POLICY = {
  tools: {
    search_events: ['student', 'organizer', 'admin'],
    get_event_details: ['student', 'organizer', 'admin'],
    register_for_event: ['student', 'organizer', 'admin'],
    cancel_registration: ['student', 'organizer', 'admin'],
    my_registrations: ['student', 'organizer', 'admin'],
    join_waitlist: ['student', 'organizer', 'admin'],
    leave_waitlist: ['student', 'organizer', 'admin'],
    create_event: ['organizer', 'admin'],
    update_event: ['organizer', 'admin'],
    cancel_event: ['organizer', 'admin'],
    check_in: ['organizer', 'admin'],
    suggest_best_slot: ['organizer', 'admin'],
    event_analytics: ['organizer', 'admin'],
  },
  resources: {
    venues: ['student', 'organizer', 'admin'],
    event: ['student', 'organizer', 'admin'],
    event_rules: ['student', 'organizer', 'admin'],
    audit_recent: ['admin'],
    ui_events: ['student', 'organizer', 'admin'],
    ui_schedule: ['organizer', 'admin'],
    ui_dashboard: ['organizer', 'admin'],
  },
  prompts: {
    plan_event: ['organizer', 'admin'],
    weekly_digest: ['student', 'organizer', 'admin'],
  },
} as const satisfies Record<'tools' | 'resources' | 'prompts', Record<string, readonly Role[]>>;

export type ToolName = keyof typeof POLICY.tools;
export type ResourceName = keyof typeof POLICY.resources;
export type PromptName = keyof typeof POLICY.prompts;

export function canUseTool(role: Role, tool: ToolName): boolean {
  return (POLICY.tools[tool] as readonly Role[]).includes(role);
}
export function canReadResource(role: Role, resource: ResourceName): boolean {
  return (POLICY.resources[resource] as readonly Role[]).includes(role);
}
export function canUsePrompt(role: Role, prompt: PromptName): boolean {
  return (POLICY.prompts[prompt] as readonly Role[]).includes(role);
}
/** Tool names visible to a role, in policy order. */
export function toolsForRole(role: Role): ToolName[] {
  return (Object.keys(POLICY.tools) as ToolName[]).filter((t) => canUseTool(role, t));
}
