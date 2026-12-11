/**
 * The conversation: welcome state, user bubbles, assistant text (revealed progressively with a
 * soft caret), tool-call "steps" (spinner -> check, expandable arguments/result as highlighted
 * JSON) and ui:// views inline as cards.
 *
 * Note: /api/chat answers once the whole turn (LLM + tool calls) is done; the progressive reveal is
 * client-side, and the step rows show the real tool durations measured by the host.
 */
import { $, button, el, firstName, icon, jsonView, reducedMotion } from './dom.js';
import { TOOL_ICONS, type IconName } from './icons.js';
import { api, state, SUGGESTIONS, type Step, type User } from './state.js';
import { toast } from './toast.js';
import { mountView } from './views.js';

const messages = $<HTMLOListElement>('messages');
const scroller = $('chat-scroll');
let busyListener: (busy: boolean) => void = () => undefined;
export const onBusy = (l: (busy: boolean) => void): void => void (busyListener = l);

function scrollToEnd(smooth = true): void {
  scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
}

const greeting = (): string => {
  const h = new Date().getHours();
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

/** Empty state: greeting with the user's name and four suggestion cards. */
export function renderWelcome(user: User, switched: boolean): void {
  messages.textContent = '';
  const li = el('li', 'welcome');
  const can =
    user.role === 'student'
      ? 'search events, see details with the weather forecast, and register'
      : user.role === 'organizer'
        ? 'search, schedule weather-aware slots, create events and see analytics for your events'
        : 'do everything: search, scheduling, events and campus-wide analytics';
  li.append(
    el('div', 'welcome-mark', icon('activity', 22)),
    el('h1', 'welcome-title', `${greeting()}, ${firstName(user.name)}.`),
    el(
      'p',
      'welcome-sub',
      `You're signed in as ${user.role === 'admin' ? 'an' : 'a'} ${user.role}, so you can ${can}.`,
    ),
  );
  if (switched)
    li.append(el('p', 'welcome-note', icon('plug', 14), 'New MCP connection with this user’s own API key'));
  const grid = el('div', 'suggest-grid');
  for (const [prompt, hint, ic] of SUGGESTIONS[user.role].slice(0, 4)) {
    const b = button(
      'suggest-card',
      '',
      el('span', 'suggest-icon', icon(ic as IconName, 18)),
      el('span', 'suggest-text', el('strong', '', prompt), el('span', '', hint)),
      el('span', 'suggest-go', icon('arrow-up', 16)),
    );
    b.addEventListener('click', () => void send(prompt));
    grid.append(b);
  }
  li.append(grid);
  messages.append(li);
}

function addUser(text: string): void {
  messages.querySelector('.welcome')?.remove();
  messages.append(el('li', 'msg user', el('div', 'bubble', text)));
  scrollToEnd();
}

function argSummary(args: Record<string, unknown>): string {
  return Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== '')
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ');
}

/** One tool call as a collapsible step row. Starts as "running" and settles to ok/error. */
function stepRow(s: Step): { row: HTMLElement; settle: () => void } {
  const err = s.result.isError === true;
  const row = el('div', 'step');
  row.dataset.status = 'running';
  row.dataset.tool = s.tool;
  const status = el('span', 'step-status', icon('spinner', 16));
  const head = button(
    'step-head',
    '',
    status,
    el('span', 'step-icon', icon(TOOL_ICONS[s.tool] ?? 'wrench', 15)),
    el('code', 'step-name', s.tool),
    el('span', 'step-args', argSummary(s.args)),
    el('span', 'step-ms', `${s.ms}ms`),
    el('span', 'step-chevron', icon('chevron-right', 14)),
  );
  head.setAttribute('aria-expanded', 'false');
  const detail = el('div', 'step-detail');
  detail.hidden = true;
  head.addEventListener('click', () => {
    const open = detail.hidden;
    if (open && !detail.childElementCount) {
      detail.append(
        el('div', 'step-label', 'Arguments'),
        jsonView(s.args),
        el('div', 'step-label', err ? 'Error result' : 'Result'),
        jsonView(s.result.structuredContent ?? s.result.content),
      );
    }
    detail.hidden = !open;
    head.setAttribute('aria-expanded', String(open));
  });
  row.append(head, detail);
  return {
    row,
    settle: () => {
      row.dataset.status = err ? 'error' : 'ok';
      status.replaceChildren(icon(err ? 'circle-x' : 'circle-check', 16));
      head.title = err ? `${s.tool} returned an error` : `${s.tool} succeeded in ${s.ms}ms`;
      head.setAttribute(
        'aria-label',
        `${s.tool} ${err ? 'failed' : 'succeeded'} in ${s.ms} milliseconds. Show arguments and result`,
      );
    },
  };
}

/** Reveals text word by word with a soft caret; instant when reduced motion is on. */
function reveal(target: HTMLElement, text: string): Promise<void> {
  if (reducedMotion() || text.length < 24) {
    target.textContent = text;
    return Promise.resolve();
  }
  const words = text.split(/(\s+)/);
  const node = document.createTextNode('');
  const caret = el('span', 'caret');
  caret.setAttribute('aria-hidden', 'true');
  target.append(node, caret);
  const perFrame = Math.max(2, Math.ceil(words.length / 45));
  let i = 0;
  return new Promise((resolve) => {
    const tick = () => {
      node.data += words.slice(i, i + perFrame).join('');
      i += perFrame;
      if (i < words.length) requestAnimationFrame(tick);
      else {
        caret.classList.add('done');
        setTimeout(() => caret.remove(), 500);
        resolve();
      }
    };
    requestAnimationFrame(tick);
  });
}

export async function send(text: string): Promise<void> {
  text = text.trim();
  if (!text || state.busy || !state.sessionId) return;
  addUser(text);
  const li = el('li', 'msg assistant');
  const body = el('div', 'msg-body');
  li.append(el('span', 'msg-mark', icon('activity', 16)), body);
  const steps = el('div', 'steps');
  const thinking = el(
    'div',
    'step thinking',
    el('span', 'step-status', icon('spinner', 16)),
    el('span', '', 'Thinking'),
  );
  thinking.setAttribute('role', 'status');
  steps.append(thinking);
  body.append(steps);
  messages.append(li);
  scrollToEnd();
  state.busy = true;
  busyListener(true);
  li.setAttribute('aria-busy', 'true');
  try {
    const out = await api<{ reply: string; steps: Step[]; error?: string }>('/api/chat', {
      sessionId: state.sessionId,
      message: text,
    });
    thinking.remove();
    const rows = out.steps.map(stepRow);
    rows.forEach((r) => steps.append(r.row));
    if (!rows.length) steps.remove();
    // Settle the steps one after another so the flow of calls is visible.
    for (const r of rows) {
      await new Promise((res) => setTimeout(res, reducedMotion() ? 0 : 140));
      r.settle();
    }
    const textEl = el('div', 'msg-text');
    if (out.error) li.classList.add('error');
    body.append(textEl);
    await reveal(textEl, out.reply);
    // Render the UI of the last tool that has one (search -> register flows show the board once).
    // A call that failed has nothing to show: the error is already in the step row and the reply.
    const withUi = [...out.steps].reverse().find((s) => s.uiResourceUri && s.result.isError !== true);
    if (withUi) mountView(body, withUi, { send: (t) => void send(t) });
  } catch (err) {
    thinking.remove();
    if (!steps.childElementCount) steps.remove();
    li.classList.add('error');
    const msg = (err as Error).message;
    body.append(
      el(
        'div',
        'msg-text',
        el('span', 'msg-error', icon('circle-alert', 16), `Something went wrong: ${msg}`),
      ),
    );
    toast(msg, 'error');
  } finally {
    li.removeAttribute('aria-busy');
    state.busy = false;
    busyListener(false);
    scrollToEnd();
  }
}
