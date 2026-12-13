/** Shared types, page state and the JSON client for the host backend (/api/*). */
import type { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { authHeader } from './token.js';

export type Role = 'student' | 'organizer' | 'admin';
export interface User {
  id: number;
  name: string;
  role: Role;
}
export interface ToolInfo {
  name: string;
  title?: string;
  description?: string;
}
export interface Step {
  tool: string;
  args: Record<string, unknown>;
  result: CallToolResult;
  uiResourceUri?: string;
  ms: number;
}
export interface Config {
  demoMode: boolean;
  demoDefault: boolean;
  /** Origin of the account API, or null when the MCP transport is stdio (no accounts). */
  authUrl: string | null;
  users: User[];
  llm: string;
  transport: string;
  mcpTarget: string;
  sandboxOrigin: string;
  build: string;
}
export interface LogEntry {
  seq?: number;
  dir: 'in' | 'out';
  role: string;
  transport: string;
  kind: string;
  method?: string;
  id?: string | number;
  ms?: number;
  message: unknown;
}

export const state = {
  sessionId: '',
  /** Inspector label of this page's MCP connection, e.g. "student #4" (matches mcpClient.ts). */
  label: '',
  role: 'student' as Role,
  user: null as User | null,
  cfg: null as Config | null,
  tools: [] as ToolInfo[],
  busy: false,
  started: false,
  bridges: new Set<AppBridge>(),
};

/** JSON call to the host backend, with a timeout so nothing can hang forever. */
export async function api<T>(path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(path, {
      signal: ctl.signal,
      headers: { ...authHeader(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  } catch (err) {
    throw new Error(
      ctl.signal.aborted
        ? `The host did not answer ${path} within ${timeoutMs / 1000}s`
        : `Cannot reach the host (${(err as Error).message})`,
      { cause: err },
    );
  } finally {
    clearTimeout(timer);
  }
  let data: T & { error?: string };
  try {
    data = (await res.json()) as T & { error?: string };
  } catch {
    throw new Error(`Unexpected response from the host (HTTP ${res.status})`);
  }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

/** Prompts per role: [prompt, description, icon]. The first four fill the welcome cards. */
export const SUGGESTIONS: Record<Role, Array<[string, string, string]>> = {
  student: [
    ['Show tech events this week', 'Search with a date range, shown as an events board', 'calendar'],
    ['Tell me about event #13', 'Details, seats and the live weather forecast', 'info'],
    ['Register me for the garba night', 'Search, then register you, in one turn', 'ticket'],
    ['Show registration analytics', 'Organizer-only: see how RBAC answers', 'chart'],
    ['Find tech events', 'Browse upcoming tech events', 'search'],
  ],
  organizer: [
    ['Show registration analytics', 'KPIs, trends and top events for your events', 'chart'],
    ['Best slot for a 2h event at the Central Lawn', 'Weather-aware slot ranking', 'calendar-clock'],
    ['Find sports events', 'Search the events board', 'search'],
    ['Show tech events this week', 'Search with a date range', 'calendar'],
  ],
  admin: [
    ['Show registration analytics', 'KPIs, trends and top events across campus', 'chart'],
    ['Find placement events', 'Search the events board', 'search'],
    ['Best slot for a 3h event at the Sports Ground', 'Weather-aware slot ranking', 'calendar-clock'],
    ['Tell me about event #13', 'Details with attendees and the forecast', 'info'],
  ],
};

/** A ready-to-edit example prompt per tool (command palette "Use tool"). */
export const TOOL_PROMPTS: Record<string, string> = {
  search_events: 'Show tech events this week',
  get_event_details: 'Tell me about event #13',
  register_for_event: 'Register me for event #13',
  cancel_registration: 'Cancel my registration for event #13',
  my_registrations: 'Show my registered events',
  update_event: 'Change event #5 capacity to 80',
  cancel_event: 'Cancel event #5',
  join_waitlist: 'Join the waitlist for event #13',
  leave_waitlist: 'Leave the waitlist for event #13',
  check_in: 'Check in user 7 to event #5',
  create_event: 'Create "Design Jam" at the Seminar Hall A tomorrow 15:00-17:00, 40 seats',
  suggest_best_slot: 'Best slot for a 2h event at the Central Lawn',
  event_analytics: 'Show registration analytics',
};

/** What the card calls itself: the events view doubles as the event detail, so name it after the tool. */
export function viewTitle(uri: string, tool: string): string {
  if (tool === 'get_event_details') return 'Event details';
  if (tool === 'my_registrations') return 'My events';
  return VIEW_TITLES[uri] ?? 'App view';
}

export const VIEW_TITLES: Record<string, string> = {
  'ui://campuspulse/events.html': 'Events board',
  'ui://campuspulse/schedule.html': 'Schedule',
  'ui://campuspulse/dashboard.html': 'Analytics',
};
