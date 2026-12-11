/**
 * ui:// views rendered inline as cards, in the double-iframe sandbox (host -> sandbox proxy on
 * another origin -> inner srcdoc frame with an opaque origin), driven by the official AppBridge.
 * Card: header (title, URI chip, "sandboxed" badge, full-screen toggle), skeleton while loading,
 * auto-height from the view's size reports, and an error state with Retry.
 */
import type { CallToolResult } from '@modelcontextprotocol/client';
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
import { button, el, icon, transition } from './dom.js';
import { LoggedTransport } from './inspector.js';
import { api, state, VIEW_TITLES, type Step } from './state.js';
import { effectiveTheme, hostStyles } from './theme.js';

const START_TIMEOUT_MS = 15_000;
let fullscreen: { card: HTMLElement; bridge: AppBridge | null; exit: () => void } | null = null;

/** Hooks for the chat: send a message (view -> ui/message) and report a fatal error. */
export interface ViewHooks {
  send(text: string): void;
}

export function exitFullscreen(): boolean {
  if (!fullscreen) return false;
  fullscreen.exit();
  return true;
}

export function mountView(container: HTMLElement, step: Step, hooks: ViewHooks): HTMLElement {
  const uri = step.uiResourceUri!;
  const title = VIEW_TITLES[uri] ?? 'App view';
  const card = el('section', 'view-card');
  card.setAttribute('aria-label', title);
  const full = button('icon-btn sm view-full', `Open ${title} full screen`, icon('maximize', 16));
  full.title = 'Full screen';
  const badge = el('span', 'badge badge-secure', icon('lock', 12), 'sandboxed');
  badge.title = 'Rendered in a cross-origin sandbox proxy; the view itself has an opaque origin';
  const head = el(
    'header',
    'view-head',
    el(
      'span',
      'view-icon',
      icon(
        uri.includes('dashboard') ? 'chart' : uri.includes('schedule') ? 'calendar-clock' : 'calendar',
        16,
      ),
    ),
    el('span', 'view-title', title),
    el('code', 'uri-chip', uri),
    badge,
    el('span', 'spacer'),
    full,
  );
  const body = el('div', 'view-body');
  card.append(head, body);
  container.append(card);

  let bridge: AppBridge | null = null;
  const start = () => {
    if (bridge) {
      state.bridges.delete(bridge);
      void bridge.teardownResource({}).catch(() => undefined);
    }
    body.textContent = '';
    bridge = null;
    void load(body, step, hooks, (b) => (bridge = b), start);
  };

  full.addEventListener('click', () => {
    if (fullscreen?.card === card) return fullscreen.exit();
    exitFullscreen();
    const exit = () => {
      transition(() => {
        card.classList.remove('is-fullscreen');
        document.body.classList.remove('has-fullscreen');
      });
      full.replaceChildren(icon('maximize', 16));
      full.setAttribute('aria-label', `Open ${title} full screen`);
      void bridge?.setHostContext({ displayMode: 'inline' });
      fullscreen = null;
      full.focus();
    };
    transition(() => {
      card.classList.add('is-fullscreen');
      document.body.classList.add('has-fullscreen');
    });
    full.replaceChildren(icon('minimize', 16));
    full.setAttribute('aria-label', `Exit full screen`);
    void bridge?.setHostContext({ displayMode: 'fullscreen' });
    fullscreen = { card, bridge, exit };
  });

  start();
  return card;
}

function skeleton(): HTMLElement {
  const s = el('div', 'skeleton');
  s.setAttribute('role', 'status');
  s.setAttribute('aria-label', 'Loading view');
  s.append(el('i', 'sk-title'), el('i', 'sk-row'));
  const grid = el('div', 'sk-grid');
  for (let i = 0; i < 3; i++) grid.append(el('i', 'sk-card'));
  s.append(grid);
  return s;
}

async function load(
  body: HTMLElement,
  step: Step,
  hooks: ViewHooks,
  setBridge: (b: AppBridge) => void,
  retry: () => void,
): Promise<void> {
  const uri = step.uiResourceUri!;
  const skel = skeleton();
  const frame = el('iframe', 'view-frame');
  frame.title = `${VIEW_TITLES[uri] ?? step.tool} (MCP App view)`;
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  body.classList.add('loading');
  body.append(skel, frame);
  let done = false;
  const fail = (msg: string) => {
    if (done) return;
    done = true;
    body.classList.remove('loading');
    body.textContent = '';
    const again = button('btn', '', icon('retry', 16), 'Retry');
    again.addEventListener('click', retry);
    body.append(
      el(
        'div',
        'view-error',
        el('span', 'view-error-icon', icon('warning', 20)),
        el(
          'div',
          '',
          el('strong', '', 'This view could not load'),
          el('p', '', `Could not render this view: ${msg}`),
        ),
        again,
      ),
    );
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
          theme: effectiveTheme(),
          styles: { variables: hostStyles() },
          displayMode: 'inline',
          availableDisplayModes: ['inline', 'fullscreen'],
          locale: navigator.language,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          platform: window.innerWidth < 768 ? 'mobile' : 'web',
        },
      },
    );
    setBridge(bridge);
    state.bridges.add(bridge);
    // callServerTool from the view -> host backend -> MCP server (same user, same API key, same RBAC).
    bridge.oncalltool = (params) =>
      api<CallToolResult>('/api/tool-call', {
        sessionId: state.sessionId,
        name: params.name,
        arguments: params.arguments ?? {},
      });
    bridge.onsizechange = ({ height }) => {
      if (height) frame.style.height = `${Math.max(height, 120)}px`;
    };
    bridge.onmessage = async ({ content }) => {
      const text = content.find((c) => c.type === 'text');
      if (text && 'text' in text) hooks.send(text.text);
      return {};
    };
    bridge.onopenlink = async ({ url }) => {
      if (/^https:\/\//.test(url) && confirm(`Open external link?\n${url}`))
        window.open(url, '_blank', 'noopener,noreferrer');
      return {};
    };
    bridge.onrequestdisplaymode = async ({ mode }) => {
      const card = body.closest('.view-card');
      const isFull = card?.classList.contains('is-fullscreen');
      if ((mode === 'fullscreen') !== !!isFull) card?.querySelector<HTMLButtonElement>('.view-full')?.click();
      return { mode: card?.classList.contains('is-fullscreen') ? 'fullscreen' : 'inline' };
    };
    bridge.addEventListener('sandboxready', () => {
      void bridge.sendSandboxResourceReady({
        html,
        sandbox: 'allow-scripts',
        ...(meta?.ui?.csp ? { csp: meta.ui.csp } : {}),
      });
    });
    bridge.addEventListener('initialized', () => {
      done = true;
      body.classList.remove('loading');
      skel.remove();
      void bridge.sendToolInput({ arguments: step.args });
      void bridge.sendToolResult(step.result);
    });
    // Sandbox origin comes from the host config; https only if this page itself is https.
    const sandbox = new URL('/sandbox.html', state.cfg!.sandboxOrigin);
    if (location.protocol === 'https:') sandbox.protocol = 'https:';
    sandbox.searchParams.set('host', location.origin);
    await bridge.connect(
      new LoggedTransport(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!)),
    );
    frame.src = sandbox.toString();
    setTimeout(
      () => fail(`the view did not start within ${START_TIMEOUT_MS / 1000} seconds.`),
      START_TIMEOUT_MS,
    );
  } catch (err) {
    fail((err as Error).message);
  }
}
