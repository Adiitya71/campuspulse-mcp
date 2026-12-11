/**
 * Protocol inspector (right dock): live JSON-RPC between the host's MCP client and the server
 * (server-sent events from /api/inspector), plus the postMessage bridge to the views.
 * Tabs: Requests (MCP requests/responses), Bridge (view traffic), Notifications (both transports).
 * The dock is collapsible and resizable (drag or arrow keys); on small screens it is a bottom sheet.
 */
import type { JSONRPCMessage, Transport } from '@modelcontextprotocol/client';
import type { PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import { $, el, jsonView, transition } from './dom.js';
import { state, type LogEntry } from './state.js';

type Tab = 'requests' | 'bridge' | 'notifications';
const TABS: Tab[] = ['requests', 'bridge', 'notifications'];
const MAX = 600;
const MIN_W = 300;
const MAX_W = 680;

const log = $<HTMLOListElement>('log');
const empty = $('log-empty');
const entries: Array<{ e: LogEntry; tab: Tab }> = [];
let active: Tab = (localStorage.getItem('cp-tab') as Tab | null) ?? 'requests';
if (!TABS.includes(active)) active = 'requests';
const listeners = new Set<(open: boolean) => void>();

const tabOf = (e: LogEntry): Tab =>
  e.kind === 'notification' ? 'notifications' : e.transport === 'postMessage' ? 'bridge' : 'requests';

function row(e: LogEntry): HTMLLIElement {
  const li = el('li', `entry k-${e.kind}`);
  li.setAttribute('role', 'article'); // parent is a tabpanel, not a list: a bare li would be invalid
  li.dataset.transport = e.transport;
  li.dataset.kind = e.kind;
  const det = el('details');
  const label = e.method ?? (e.kind === 'error' ? 'error' : 'result');
  const sum = el(
    'summary',
    '',
    el('span', `dir dir-${e.dir}`, e.dir === 'out' ? '→' : '←'),
    el('span', 'method', `${label}${e.id !== undefined ? ` #${e.id}` : ''}`),
    el('span', 'tag', e.transport === 'postMessage' ? 'bridge' : e.role),
    el('span', 'ms', e.ms !== undefined ? `${e.ms} ms` : ''),
  );
  sum.title = `${e.dir === 'out' ? 'Sent' : 'Received'} ${e.kind} via ${e.transport}`;
  det.append(sum);
  det.addEventListener('toggle', () => {
    if (det.open && det.childElementCount === 1) det.append(jsonView(e.message));
  });
  li.append(det);
  return li;
}

/** Set a count badge; a rise plays a short bump so new traffic is noticed without stealing focus. */
function setCount(node: HTMLElement, n: number): void {
  const prev = Number(node.textContent) || 0;
  node.textContent = String(n);
  if (n > prev) {
    node.classList.remove('bump');
    void node.offsetWidth; // restart the animation
    node.classList.add('bump');
  }
}

function counts(): void {
  for (const t of TABS) {
    setCount(
      $(`tab-${t}`).querySelector<HTMLElement>('.tab-count')!,
      entries.filter((x) => x.tab === t).length,
    );
  }
  setCount($('log-count'), entries.length);
}

function updateEmpty(): void {
  const visible = log.childElementCount;
  empty.hidden = visible > 0;
  const total = entries.length;
  empty.querySelector('strong')!.textContent = total ? `No ${active} yet` : 'No messages yet';
  empty.querySelector('span')!.textContent = total
    ? `${total} message(s) are in the other tabs.`
    : 'Send a message and every MCP request and response will appear here.';
}

function render(): void {
  log.textContent = '';
  for (const x of entries) if (x.tab === active) log.append(row(x.e));
  updateEmpty();
  log.scrollTop = log.scrollHeight;
}

export function logEntry(e: LogEntry): void {
  // The SSE stream carries every connection on the host; show only this page's user and its own bridge.
  if (e.transport !== 'postMessage' && e.role !== state.label) return;
  const tab = tabOf(e);
  entries.push({ e, tab });
  if (entries.length > MAX) entries.shift();
  if (tab === active) {
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.append(row(e));
    if (log.childElementCount > MAX) log.firstElementChild?.remove();
    if (atBottom) log.scrollTop = log.scrollHeight;
  }
  counts();
  updateEmpty();
}

export function clearInspector(): void {
  entries.length = 0;
  counts();
  render();
}

function selectTab(t: Tab, focus = false): void {
  active = t;
  localStorage.setItem('cp-tab', t);
  for (const x of TABS) {
    const b = $(`tab-${x}`);
    b.setAttribute('aria-selected', String(x === t));
    b.tabIndex = x === t ? 0 : -1;
  }
  log.setAttribute('aria-labelledby', `tab-${t}`);
  if (focus) $(`tab-${t}`).focus();
  render();
}

// ---- open / close / resize ----
export const isDockOpen = (): boolean => !document.body.classList.contains('dock-closed');
export function setDock(open: boolean): void {
  transition(() => {
    document.body.classList.toggle('dock-closed', !open);
    document
      .querySelectorAll('[aria-controls="inspector"]')
      .forEach((b) => b.setAttribute('aria-pressed', String(open)));
  });
  localStorage.setItem('cp-inspector', open ? '1' : '0');
  listeners.forEach((l) => l(open));
}
export const onDockChange = (l: (open: boolean) => void): void => void listeners.add(l);
export const toggleDock = (): void => setDock(!isDockOpen());

function setWidth(w: number): void {
  const width = Math.round(Math.min(MAX_W, Math.max(MIN_W, w)));
  document.body.style.setProperty('--dock-w', `${width}px`);
  $('dock-resize').setAttribute('aria-valuenow', String(width));
  localStorage.setItem('cp-dock-w', String(width));
}

export function initInspector(): Promise<void> {
  TABS.forEach((t, i) => {
    const b = $(`tab-${t}`);
    b.addEventListener('click', () => selectTab(t));
    b.addEventListener('keydown', (e) => {
      const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (d) selectTab(TABS[(i + d + TABS.length) % TABS.length]!, true);
      if (e.key === 'Home') selectTab(TABS[0]!, true);
      if (e.key === 'End') selectTab(TABS[TABS.length - 1]!, true);
    });
  });
  selectTab(active);
  $('clear-inspector').addEventListener('click', clearInspector);
  $('close-inspector').addEventListener('click', () => setDock(false));
  $('dock-scrim').addEventListener('click', () => setDock(false));

  const handle = $('dock-resize');
  setWidth(Number(localStorage.getItem('cp-dock-w')) || 380);
  handle.addEventListener('pointerdown', (down) => {
    down.preventDefault();
    handle.setPointerCapture(down.pointerId);
    document.body.classList.add('resizing');
    const move = (m: PointerEvent) => setWidth(window.innerWidth - m.clientX);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      document.body.classList.remove('resizing');
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up, { once: true });
    handle.addEventListener('pointercancel', up, { once: true });
  });
  handle.addEventListener('keydown', (e) => {
    const w = Number(handle.getAttribute('aria-valuenow'));
    if (e.key === 'ArrowLeft') setWidth(w + 24);
    else if (e.key === 'ArrowRight') setWidth(w - 24);
    else return;
    e.preventDefault();
  });
  // Open by default on wide screens; a closed sheet on phones.
  const saved = localStorage.getItem('cp-inspector');
  setDock(saved ? saved === '1' : window.innerWidth >= 1200);

  const events = new EventSource('/api/inspector');
  events.onmessage = (m) => logEntry(JSON.parse(m.data as string) as LogEntry);
  // Resolves once the stream is open (max 2 s), so the first `initialize` is not missed.
  return new Promise<void>((resolve) => {
    events.addEventListener('open', () => resolve(), { once: true });
    setTimeout(resolve, 2000);
  });
}

/** Wraps the iframe PostMessageTransport so bridge traffic also shows in the inspector. */
export class LoggedTransport implements Transport {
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
