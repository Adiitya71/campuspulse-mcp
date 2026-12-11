/**
 * Browser side of the CampusPulse host (bundled to host/public/app.js).
 * - chat UI + user switcher talking to the host backend (/api/*); each user's MCP connection uses that user's key
 * - renders ui:// views inline as cards, in a double-iframe sandbox, using the official ext-apps AppBridge
 * - protocol inspector: server-sent JSON-RPC log + the iframe bridge traffic
 * All dynamic text is set with textContent (no innerHTML).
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
interface User {
  id: number;
  name: string;
  role: Role;
}
interface Config {
  users: User[];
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
const SVG_NS = 'http://www.w3.org/2000/svg';
/** Small stroke icon from a path string (static, trusted markup only). */
function icon(d: string, size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', d);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '2');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.append(p);
  return svg;
}
const ICONS = {
  pulse: 'M3 12h4l2-5 4 10 2-5h6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3',
};

/** Suggestions per role: [prompt, short description]. The first ones also fill the welcome cards. */
const SUGGESTIONS: Record<Role, Array<[string, string]>> = {
  student: [
    ['Show tech events this week', 'Search with a date range, shown as an events board'],
    ['Find tech events', 'Browse upcoming tech events'],
    ['Register me for the garba night', 'Search, then register you, in one turn'],
    ['Tell me about event #13', 'Details with the live weather forecast'],
    ['Show registration analytics', 'Organizer-only: see how RBAC answers'],
  ],
  organizer: [
    ['Best slot for a 2h event at the Central Lawn', 'Weather-aware slot ranking'],
    ['Show registration analytics', 'Dashboard for your own events'],
    ['Find sports events', 'Search the events board'],
    ['Show tech events this week', 'Search with a date range'],
  ],
  admin: [
    ['Show registration analytics', 'Dashboard across all events'],
    ['Find placement events', 'Search the events board'],
    ['Best slot for a 3h event at the Sports Ground', 'Weather-aware slot ranking'],
    ['Show tech events this week', 'Search with a date range'],
  ],
};
const VIEW_TITLES: Record<string, string> = {
  'ui://campuspulse/events.html': 'Events board',
  'ui://campuspulse/schedule.html': 'Schedule',
  'ui://campuspulse/dashboard.html': 'Registration dashboard',
};

const state = {
  sessionId: '',
  role: 'student' as Role,
  user: null as User | null,
  cfg: null as Config | null,
  busy: false,
  started: false,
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
  let data: T & { error?: string };
  try {
    data = (await res.json()) as T & { error?: string };
  } catch {
    throw new Error(`Unexpected response from the host (HTTP ${res.status})`);
  }
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

const initials = (name: string) =>
  name
    .replace(/^(Dr|Prof)\.?\s+/i, '')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

function setStatus(kind: 'connecting' | 'ok' | 'error', text: string): void {
  const pill = $('meta');
  pill.dataset.state = kind;
  pill.querySelector('.status-text')!.textContent = text;
}

// ---------------- inspector ----------------
const log = $<HTMLOListElement>('log');
const logCount = $('log-count');
let logTotal = 0;
function logEntry(e: LogEntry): void {
  const isNotif = e.kind === 'notification';
  const li = el('li', `k-${e.kind}`);
  li.dataset.transport = e.transport;
  li.dataset.kind = e.kind;
  const det = el('details');
  const sum = el('summary');
  const label = e.method ?? (e.kind === 'error' ? 'error' : 'result');
  sum.append(
    el('span', e.dir === 'out' ? 'dir-out' : 'dir-in', e.dir === 'out' ? '→' : '←'),
    el('span', 'tag', e.transport === 'postMessage' ? 'bridge' : e.role),
    el('span', 'method', `${label}${e.id !== undefined ? ` #${e.id}` : ''}`),
    el('span', 'ms', e.ms !== undefined ? `${e.ms} ms` : ''),
  );
  sum.title = `${e.dir === 'out' ? 'Sent' : 'Received'} ${e.kind} via ${e.transport}`;
  det.append(sum);
  det.addEventListener('toggle', () => {
    if (det.open && det.childElementCount === 1)
      det.append(el('pre', '', JSON.stringify(e.message, null, 2)));
  });
  li.append(det);
  applyFilter(li, isNotif);
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.append(li);
  if (log.childElementCount > 600) log.firstElementChild?.remove();
  logCount.textContent = String(++logTotal);
  if (atBottom) log.scrollTop = log.scrollHeight;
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
$('clear-inspector').addEventListener('click', () => {
  log.textContent = '';
  logTotal = 0;
  logCount.textContent = '0';
});
function setInspector(open: boolean): void {
  document.querySelector('.layout')!.classList.toggle('no-inspector', !open);
  $('toggle-inspector').setAttribute('aria-pressed', String(open));
  localStorage.setItem('cp-inspector', open ? '1' : '0');
}
$('toggle-inspector').addEventListener('click', () =>
  setInspector($('toggle-inspector').getAttribute('aria-pressed') !== 'true'),
);
$('close-inspector').addEventListener('click', () => setInspector(false));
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
/** Renders a ui:// view as a card: header (title, URI, sandbox badge) + iframe with a loading skeleton. */
async function mountView(container: HTMLElement, step: Step): Promise<void> {
  const uri = step.uiResourceUri!;
  const card = el('section', 'view-card');
  card.setAttribute('aria-label', VIEW_TITLES[uri] ?? 'App view');
  const head = el('header', 'view-head');
  const badge = el('span', 'badge secure');
  badge.append(icon(ICONS.lock, 11), document.createTextNode(' sandboxed'));
  badge.title = 'Rendered in a cross-origin sandbox proxy, inner frame has an opaque origin';
  head.append(
    icon(ICONS.grid, 14),
    el('span', 'title', VIEW_TITLES[uri] ?? 'App view'),
    el('span', 'uri', uri),
    badge,
  );
  const body = el('div', 'view-body loading');
  const skel = el('div', 'skeleton');
  skel.setAttribute('aria-label', 'Loading view');
  for (let i = 0; i < 4; i++) skel.append(el('i'));
  const frame = el('iframe', 'view-frame') as HTMLIFrameElement;
  frame.title = `${VIEW_TITLES[uri] ?? step.tool} (MCP App view)`;
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  body.append(skel, frame);
  card.append(head, body);
  container.append(card);
  const fail = (msg: string) => {
    body.classList.remove('loading');
    frame.remove();
    skel.remove();
    body.append(el('div', 'view-error', `Could not render this view: ${msg}`));
  };
  try {
    const { html, meta } = await api<{ html: string; meta?: { ui?: { csp?: Record<string, string[]> } } }>(
      '/api/ui',
      { sessionId: state.sessionId, uri },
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
    // callServerTool from the view -> host backend -> MCP server (same user, same API key, same RBAC).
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
      body.classList.remove('loading');
      void bridge.sendToolInput({ arguments: step.args });
      void bridge.sendToolResult(step.result);
    });
    const sandbox = new URL('/sandbox.html', state.cfg!.sandboxOrigin);
    sandbox.searchParams.set('host', location.origin);
    await bridge.connect(
      new LoggedTransport(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!)),
    );
    frame.src = sandbox.toString();
    setTimeout(() => {
      if (body.classList.contains('loading')) fail('the view did not start within 15 seconds.');
    }, 15_000);
  } catch (err) {
    fail((err as Error).message);
  }
}

// ---------------- chat ----------------
const messages = $<HTMLOListElement>('messages');
const input = $<HTMLInputElement>('input');
const sendBtn = $<HTMLButtonElement>('send');

function scrollChat(): void {
  messages.scrollTop = messages.scrollHeight;
}

function assistantShell(): { li: HTMLElement; body: HTMLElement } {
  const li = el('li', 'msg assistant');
  const av = el('span', 'ai-avatar');
  av.append(icon(ICONS.pulse, 16));
  const body = el('div', 'body');
  li.append(av, body);
  return { li, body };
}

function addUser(text: string): void {
  messages.querySelector('.welcome')?.remove();
  const li = el('li', 'msg user');
  li.append(el('div', 'bubble', text));
  messages.append(li);
  scrollChat();
}

/** Tool call chip ("search_events ✓ 120ms"); click toggles the arguments + result. */
function toolChips(steps: Step[]): HTMLElement {
  const wrap = el('div', 'chips');
  const details: HTMLElement[] = [];
  for (const s of steps) {
    const err = s.result.isError === true;
    const chip = el('button', `chip ${err ? 'err' : 'ok'}`) as HTMLButtonElement;
    chip.type = 'button';
    chip.setAttribute('aria-expanded', 'false');
    chip.title = err ? 'Tool returned an error. Click for details' : 'Click for arguments and result';
    chip.append(el('span', 'name', s.tool), el('span', 'st', err ? '✕' : '✓'), el('span', 'ms', `${s.ms}ms`));
    const detail = el('div', 'chip-detail');
    detail.hidden = true;
    chip.addEventListener('click', () => {
      const open = detail.hidden;
      details.forEach((d) => (d.hidden = true));
      wrap.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-expanded', 'false'));
      if (open) {
        if (!detail.childElementCount) {
          detail.append(
            el('h4', '', 'Arguments'),
            el('pre', '', JSON.stringify(s.args, null, 2)),
            el('h4', '', err ? 'Error result' : 'Result'),
            el('pre', '', JSON.stringify(s.result.structuredContent ?? s.result.content, null, 2)),
          );
        }
        detail.hidden = false;
        chip.setAttribute('aria-expanded', 'true');
      }
    });
    details.push(detail);
    wrap.append(chip);
  }
  const box = el('div');
  box.append(wrap, ...details);
  return box;
}

function setBusy(busy: boolean): void {
  state.busy = busy;
  sendBtn.disabled = busy;
  $<HTMLSelectElement>('role').disabled = busy;
  $('suggestions')
    .querySelectorAll('button')
    .forEach((b) => ((b as HTMLButtonElement).disabled = busy));
}

async function send(text: string): Promise<void> {
  if (!text.trim() || state.busy || !state.sessionId) return;
  addUser(text);
  const { li, body } = assistantShell();
  const typing = el('div', 'typing');
  const dots = el('span', 'dots');
  dots.append(el('i'), el('i'), el('i'));
  typing.append(dots, document.createTextNode('Thinking and calling tools…'));
  body.append(typing);
  messages.append(li);
  scrollChat();
  setBusy(true);
  try {
    const out = await api<{ reply: string; steps: Step[]; error?: string }>('/api/chat', {
      sessionId: state.sessionId,
      message: text,
    });
    typing.remove();
    if (out.steps.length) body.append(toolChips(out.steps));
    body.append(el('div', 'bubble', out.reply));
    if (out.error) li.classList.add('error');
    // Render the UI of the last tool that has one (search -> register flows show the board once).
    const withUi = [...out.steps].reverse().find((s) => s.uiResourceUri);
    if (withUi) await mountView(body, withUi);
  } catch (err) {
    typing.remove();
    li.classList.add('error');
    body.append(el('div', 'bubble', `Something went wrong: ${(err as Error).message}`));
  } finally {
    setBusy(false);
    scrollChat();
    input.focus();
  }
}

$<HTMLFormElement>('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = input.value;
  if (!t.trim() || state.busy) return;
  input.value = '';
  void send(t);
});

function renderSuggestions(): void {
  const box = $('suggestions');
  box.textContent = '';
  for (const [s] of SUGGESTIONS[state.role]) {
    const b = el('button', '', s) as HTMLButtonElement;
    b.type = 'button';
    b.addEventListener('click', () => void send(s));
    box.append(b);
  }
}

/** Empty state: greeting + example cards for the current role. */
function renderWelcome(user: User): void {
  const li = el('li', 'welcome');
  const mark = el('div', 'mark');
  mark.append(icon(ICONS.pulse, 28));
  const tools =
    user.role === 'student'
      ? 'search, event details and registration'
      : 'search, registration, event creation, weather-aware scheduling and analytics';
  li.append(
    mark,
    el(
      'h1',
      '',
      `Hi ${user.name.replace(/^(Dr|Prof)\.?\s+/i, '').split(' ')[0]}, what's happening on campus?`,
    ),
    el(
      'p',
      '',
      `You are signed in as ${user.role}, so you can use ${tools}. Pick an example or ask anything.`,
    ),
  );
  const cards = el('div', 'cards');
  for (const [prompt, hint] of SUGGESTIONS[user.role].slice(0, 4)) {
    const b = el('button') as HTMLButtonElement;
    b.type = 'button';
    b.append(el('strong', '', prompt), el('span', '', hint));
    b.addEventListener('click', () => void send(prompt));
    cards.append(b);
  }
  li.append(cards);
  messages.append(li);
}

async function startSession(userId: number): Promise<void> {
  const user = state.cfg!.users.find((u) => u.id === userId) ?? state.cfg!.users[0]!;
  setStatus('connecting', 'Connecting…');
  const s = await api<{ sessionId: string; role: Role; user: { name: string; id: number } }>('/api/session', {
    userId: user.id,
  });
  state.sessionId = s.sessionId;
  state.role = s.role;
  state.user = user;
  localStorage.setItem('cp-user', String(user.id));
  $<HTMLSelectElement>('role').value = String(user.id);
  const who = $('who');
  who.textContent = s.role;
  who.dataset.role = s.role;
  who.title = `${s.user.name} (user #${s.user.id})`;
  const av = $('avatar');
  av.textContent = initials(user.name);
  av.dataset.role = s.role;
  state.bridges.forEach((b) => void b.teardownResource({}).catch(() => undefined));
  state.bridges.clear();
  messages.textContent = '';
  if (state.started) {
    const note = el('li', 'msg system');
    note.append(
      el('span', 'divider', `Switched to ${user.name} · new MCP connection with their own API key`),
    );
    messages.append(note);
  }
  state.started = true;
  renderWelcome(user);
  renderSuggestions();
  setStatus('ok', `LLM: ${state.cfg!.llm} · MCP: ${state.cfg!.transport}`);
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

function fillUsers(users: User[]): void {
  const sel = $<HTMLSelectElement>('role');
  sel.textContent = '';
  const groups: Array<[Role, string]> = [
    ['admin', 'Admin'],
    ['organizer', 'Organizers'],
    ['student', 'Students'],
  ];
  for (const [role, label] of groups) {
    const g = el('optgroup') as HTMLOptGroupElement;
    g.label = label;
    for (const u of users.filter((x) => x.role === role)) {
      const o = el('option', '', u.name) as HTMLOptionElement;
      o.value = String(u.id);
      o.dataset.role = u.role;
      g.append(o);
    }
    if (g.childElementCount) sel.append(g);
  }
  sel.disabled = false;
}

function showStartupError(err: Error): void {
  setStatus('error', 'Host unavailable');
  messages.textContent = '';
  const li = el('li', 'startup-error');
  const retry = el('button', 'btn', 'Retry') as HTMLButtonElement;
  retry.type = 'button';
  retry.addEventListener('click', () => location.reload());
  li.append(
    el('h2', '', 'Could not connect to the CampusPulse host'),
    el(
      'p',
      '',
      `${err.message}. Check that \`npm run start:host\` is running and the database is seeded (\`npm run seed\`).`,
    ),
    retry,
  );
  messages.append(li);
}

async function main(): Promise<void> {
  applyTheme();
  setInspector(localStorage.getItem('cp-inspector') !== '0');
  state.cfg = await api<Config>('/api/config');
  if (!state.cfg.users.length) throw new Error('No seeded users');
  fillUsers(state.cfg.users);
  const sel = $<HTMLSelectElement>('role');
  sel.addEventListener('change', () => {
    void startSession(Number(sel.value)).catch((e: unknown) => showStartupError(e as Error));
  });
  const saved = Number(localStorage.getItem('cp-user'));
  const first = state.cfg.users.find((u) => u.role === 'student') ?? state.cfg.users[0]!;
  await startSession(state.cfg.users.some((u) => u.id === saved) ? saved : first.id);
  input.focus();
}
void main().catch((err: unknown) => showStartupError(err as Error));
