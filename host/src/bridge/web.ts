/**
 * Browser side of the CampusPulse host (bundled to host/public/app.js).
 * - chat UI + role switcher talking to the host backend (/api/*)
 * - renders ui:// views in a double-iframe sandbox using the official ext-apps AppBridge
 * - protocol inspector: server-sent JSON-RPC log + the iframe bridge traffic
 * All dynamic text is set with textContent.
 */
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { CallToolResult, JSONRPCMessage, Transport } from '@modelcontextprotocol/client';

type Role = 'student' | 'organizer' | 'admin';
interface Step {
  tool: string;
  args: Record<string, unknown>;
  result: CallToolResult;
  uiResourceUri?: string;
  ms: number;
}
interface Config {
  roles: Array<{ role: Role; name: string; userId: number }>;
  llm: string;
  transport: string;
  sandboxOrigin: string;
}
interface LogEntry {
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

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};

const SUGGESTIONS: Record<Role, string[]> = {
  student: [
    'Find tech events',
    'Register me for the garba night',
    'Tell me about event #13',
    'Show registration analytics',
  ],
  organizer: [
    'Best slot for a 2h event at the Central Lawn',
    'Show registration analytics',
    'Find sports events',
  ],
  admin: [
    'Show registration analytics',
    'Find placement events',
    'Best slot for a 3h event at the Sports Ground',
  ],
};

const state = {
  sessionId: '',
  role: 'student' as Role,
  cfg: null as Config | null,
  theme:
    (localStorage.getItem('cp-theme') as 'light' | 'dark' | null) ??
    (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  bridges: new Set<AppBridge>(),
};

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(
    path,
    body === undefined
      ? {}
      : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

// ---------------- inspector ----------------
const log = $<HTMLOListElement>('log');
function logEntry(e: LogEntry): void {
  const isNotif = e.kind === 'notification';
  const li = el('li', `k-${e.kind}`);
  li.dataset.transport = e.transport;
  li.dataset.kind = e.kind;
  const det = el('details');
  const sum = el('summary');
  sum.append(
    el('span', e.dir === 'out' ? 'dir-out' : 'dir-in', e.dir === 'out' ? '→' : '←'),
    el('span', 'tag', e.transport === 'postMessage' ? 'bridge' : `${e.role}`),
    el(
      'span',
      'method',
      `${e.method ?? (e.kind === 'error' ? 'error' : 'result')}${e.id !== undefined ? ` #${e.id}` : ''}`,
    ),
    el('span', 'ms', e.ms !== undefined ? `${e.ms} ms` : ''),
  );
  det.append(sum);
  det.addEventListener('toggle', () => {
    if (det.open && det.childElementCount === 1)
      det.append(el('pre', '', JSON.stringify(e.message, null, 2)));
  });
  li.append(det);
  applyFilter(li, isNotif);
  log.append(li);
  if (log.childElementCount > 600) log.firstElementChild?.remove();
  log.scrollTop = log.scrollHeight;
}
function applyFilter(li: HTMLElement, isNotif = li.dataset.kind === 'notification'): void {
  const showBridge = $<HTMLInputElement>('show-bridge').checked;
  const showNotifs = $<HTMLInputElement>('show-notifs').checked;
  li.hidden = (!showBridge && li.dataset.transport === 'postMessage') || (!showNotifs && isNotif);
}
['show-bridge', 'show-notifs'].forEach((id) =>
  $(id).addEventListener('change', () =>
    log.querySelectorAll('li').forEach((li) => applyFilter(li as HTMLElement)),
  ),
);
$('clear-inspector').addEventListener('click', () => (log.textContent = ''));
$('toggle-inspector').addEventListener('click', (e) => {
  const layout = document.querySelector('.layout')!;
  const hidden = layout.classList.toggle('no-inspector');
  (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(!hidden));
});
new EventSource('/api/inspector').onmessage = (m) => logEntry(JSON.parse(m.data as string) as LogEntry);

/** Wraps the iframe PostMessageTransport so bridge traffic also shows in the inspector. */
class LoggedTransport implements Transport {
  onmessage?: Transport['onmessage'];
  onclose?: () => void;
  onerror?: (e: Error) => void;
  constructor(private readonly inner: PostMessageTransport) {
    inner.onmessage = (m, extra) => {
      logEntry(describe('in', m));
      this.onmessage?.(m, extra);
    };
    inner.onclose = () => this.onclose?.();
    inner.onerror = (e) => this.onerror?.(e);
  }
  start() {
    return this.inner.start();
  }
  close() {
    return this.inner.close();
  }
  send(m: JSONRPCMessage, opts?: Parameters<Transport['send']>[1]) {
    logEntry(describe('out', m));
    return this.inner.send(m, opts);
  }
}
function describe(dir: 'in' | 'out', m: JSONRPCMessage): LogEntry {
  const x = m as { id?: string | number; method?: string; error?: unknown };
  const kind = x.method ? (x.id !== undefined ? 'request' : 'notification') : x.error ? 'error' : 'response';
  return {
    dir,
    role: state.role,
    transport: 'postMessage',
    kind,
    ...(x.method ? { method: x.method } : {}),
    ...(x.id !== undefined ? { id: x.id } : {}),
    message: m,
  };
}

// ---------------- UI resources in the sandbox ----------------
async function mountView(container: HTMLElement, step: Step): Promise<void> {
  const label = el('div', 'view-label', `${step.uiResourceUri} · rendered in a sandboxed iframe`);
  const frame = el('iframe', 'view-frame') as HTMLIFrameElement;
  frame.title = `${step.tool} view`;
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  try {
    const { html, meta } = await api<{ html: string; meta?: { ui?: { csp?: Record<string, string[]> } } }>(
      '/api/ui',
      { sessionId: state.sessionId, uri: step.uiResourceUri },
    );
    const bridge = new AppBridge(
      null,
      { name: 'CampusPulse Host', version: '1.0.0' },
      { serverTools: {}, openLinks: {}, logging: {}, message: { text: {} } },
      {
        hostContext: {
          theme: state.theme,
          displayMode: 'inline',
          locale: navigator.language,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          platform: 'web',
        },
      },
    );
    state.bridges.add(bridge);
    // callServerTool from the view -> host backend -> MCP server (same role, same API key, same RBAC).
    bridge.oncalltool = (params) =>
      api<CallToolResult>('/api/tool-call', {
        sessionId: state.sessionId,
        name: params.name,
        arguments: params.arguments ?? {},
      });
    bridge.onsizechange = ({ height }) => {
      if (height) frame.style.height = `${Math.min(Math.max(height + 2, 160), 900)}px`;
    };
    bridge.onmessage = async ({ content }) => {
      const text = content.find((c) => c.type === 'text');
      if (text && 'text' in text) void send(text.text);
      return {};
    };
    bridge.onopenlink = async ({ url }) => {
      if (/^https:\/\//.test(url) && confirm(`Open external link?\n${url}`))
        window.open(url, '_blank', 'noopener,noreferrer');
      return {};
    };
    bridge.addEventListener('sandboxready', () => {
      void bridge.sendSandboxResourceReady({
        html,
        sandbox: 'allow-scripts',
        ...(meta?.ui?.csp ? { csp: meta.ui.csp } : {}),
      });
    });
    bridge.addEventListener('initialized', () => {
      void bridge.sendToolInput({ arguments: step.args });
      void bridge.sendToolResult(step.result);
    });
    container.append(frame, label);
    const sandbox = new URL('/sandbox.html', state.cfg!.sandboxOrigin);
    sandbox.searchParams.set('host', location.origin);
    await bridge.connect(
      new LoggedTransport(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!)),
    );
    frame.src = sandbox.toString();
  } catch (err) {
    container.append(el('div', 'view-label', `Could not render view: ${(err as Error).message}`));
  }
}

// ---------------- chat ----------------
const messages = $<HTMLOListElement>('messages');
const input = $<HTMLInputElement>('input');

function addUser(text: string): void {
  messages.append(el('li', 'msg user', text));
  messages.scrollTop = messages.scrollHeight;
}

function stepCard(s: Step): HTMLElement {
  const d = el('details', 'step');
  const sum = el('summary');
  const err = s.result.isError === true;
  sum.append(
    el('span', '', '🔧'),
    el('span', 'tool', s.tool),
    el('span', 'muted', JSON.stringify(s.args)),
    el('span', err ? 'err' : 'ok', err ? 'error' : 'ok'),
    el('span', 'muted', `${s.ms} ms`),
  );
  d.append(sum);
  d.addEventListener('toggle', () => {
    if (d.open && d.childElementCount === 1) d.append(el('pre', '', JSON.stringify(s.result, null, 2)));
  });
  return d;
}

async function send(text: string): Promise<void> {
  if (!text.trim()) return;
  addUser(text);
  const li = el('li', 'msg assistant');
  const typing = el('div', 'typing', 'Thinking…');
  li.append(typing);
  messages.append(li);
  messages.scrollTop = messages.scrollHeight;
  try {
    const out = await api<{ reply: string; steps: Step[]; error?: string }>('/api/chat', {
      sessionId: state.sessionId,
      message: text,
    });
    typing.remove();
    if (out.steps.length) {
      const steps = el('div', 'steps');
      out.steps.forEach((s) => steps.append(stepCard(s)));
      li.append(steps);
    }
    // Render the UI of the last tool that has one (search -> register flows show the board once).
    const withUi = [...out.steps].reverse().find((s) => s.uiResourceUri);
    if (withUi) await mountView(li, withUi);
    const bubble = el('div', 'bubble', out.reply);
    li.append(bubble);
    if (out.error) li.classList.add('error');
  } catch (err) {
    typing.remove();
    li.classList.add('error');
    li.append(el('div', 'bubble', `Error: ${(err as Error).message}`));
  }
  messages.scrollTop = messages.scrollHeight;
}

$<HTMLFormElement>('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = input.value;
  input.value = '';
  void send(t);
});

function renderSuggestions(): void {
  const box = $('suggestions');
  box.textContent = '';
  for (const s of SUGGESTIONS[state.role]) {
    const b = el('button', '', s) as HTMLButtonElement;
    b.type = 'button';
    b.addEventListener('click', () => void send(s));
    box.append(b);
  }
}

async function startSession(role: Role): Promise<void> {
  const s = await api<{ sessionId: string; role: Role; user: { name: string; id: number } }>('/api/session', {
    role,
  });
  state.sessionId = s.sessionId;
  state.role = s.role;
  localStorage.setItem('cp-role', role);
  $('who').textContent = `${s.user.name} (user #${s.user.id})`;
  messages.textContent = '';
  state.bridges.forEach((b) => void b.teardownResource({}).catch(() => undefined));
  state.bridges.clear();
  const hello = el('li', 'msg assistant');
  hello.append(
    el('div', 'bubble', `Hi ${s.user.name}! You are signed in as ${role}. Try one of the suggestions below.`),
  );
  messages.append(hello);
  renderSuggestions();
}

function applyTheme(): void {
  document.documentElement.dataset.theme = state.theme;
  state.bridges.forEach((b) => b.setHostContext({ theme: state.theme }));
}
$('theme').addEventListener('click', () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('cp-theme', state.theme);
  applyTheme();
});

async function main(): Promise<void> {
  applyTheme();
  state.cfg = await api<Config>('/api/config');
  $('meta').textContent = `LLM: ${state.cfg.llm} · MCP: ${state.cfg.transport}`;
  const sel = $<HTMLSelectElement>('role');
  for (const r of state.cfg.roles) {
    const o = el('option', '', `${r.role} (${r.name})`) as HTMLOptionElement;
    o.value = r.role;
    sel.append(o);
  }
  const saved = (localStorage.getItem('cp-role') as Role | null) ?? 'student';
  sel.value = saved;
  sel.addEventListener('change', () => void startSession(sel.value as Role));
  await startSession(saved);
  input.focus();
}
void main().catch((err: unknown) => {
  messages.append(el('li', 'msg assistant error', `Startup failed: ${(err as Error).message}`));
});
