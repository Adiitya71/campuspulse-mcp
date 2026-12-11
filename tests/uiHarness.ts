import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { JSDOM, VirtualConsole } from 'jsdom';
import { AppBridge } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { Client } from '@modelcontextprotocol/client';
import type { CallToolResult, JSONRPCMessage, Transport } from '@modelcontextprotocol/server';

export const UI_DIST = path.resolve('ui/dist');
export const VIEWS = ['events', 'schedule', 'dashboard'] as const;

/** Builds the views once if they are missing (CI runs `npm run build` first anyway). */
export function ensureUiBuilt(): void {
  if (VIEWS.every((v) => fs.existsSync(path.join(UI_DIST, `${v}.html`)))) return;
  execSync('npx tsx scripts/build-ui.ts', { stdio: 'ignore' });
}

/**
 * Host-side transport that talks to a view running inside jsdom, emulating the
 * iframe postMessage channel: the view's `window.parent` is a fake that hands
 * messages to us, and we deliver host messages as MessageEvents from that parent.
 */
class JsdomParentTransport implements Transport {
  onmessage?: (m: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (e: Error) => void;
  constructor(
    private readonly win: JSDOM['window'],
    private readonly fakeParent: object,
  ) {}
  async start() {}
  async send(message: JSONRPCMessage) {
    const ev = new this.win.MessageEvent('message', { data: structuredClone(message) });
    Object.defineProperty(ev, 'source', { value: this.fakeParent });
    this.win.dispatchEvent(ev);
  }
  async close() {
    this.onclose?.();
  }
}

export interface MountedView {
  dom: JSDOM;
  doc: Document;
  bridge: AppBridge;
  errors: string[];
  sendToolResult(r: CallToolResult): Promise<void>;
  waitFor<T>(fn: () => T | null | undefined | false, ms?: number): Promise<T>;
  close(): void;
}

/** Loads a built view into jsdom and connects it to a real AppBridge backed by `client`. */
export async function mountView(
  view: (typeof VIEWS)[number],
  client: Client | null,
  theme: 'light' | 'dark' = 'light',
): Promise<MountedView> {
  // jsdom does not execute <script type="module">; the single-file bundle has no imports,
  // so loading it as a classic script is equivalent (verified: no import/export/import.meta).
  // Module scripts are deferred, so the classic script is moved to the end of <body> to keep that timing.
  const raw = fs.readFileSync(path.join(UI_DIST, `${view}.html`), 'utf8');
  const start = raw.indexOf('<script type="module">');
  const end = raw.indexOf('</script>', start) + '</script>'.length;
  const script = raw.slice(start, end).replace('<script type="module">', '<script>');
  const html = (raw.slice(0, start) + raw.slice(end)).replace('</body>', () => `${script}</body>`); // function form: the bundle contains `$&`-like sequences
  const errors: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push(String(e.message ?? e)));
  vc.on('error', (e) => errors.push(String(e)));
  const ref: { transport?: JsdomParentTransport } = {};
  const fakeParent = {
    postMessage: (data: JSONRPCMessage) =>
      queueMicrotask(() => ref.transport?.onmessage?.(structuredClone(data))),
  };
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(win) {
      Object.defineProperty(win, 'parent', { value: fakeParent });
      (win as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    },
  });
  const transport = new JsdomParentTransport(dom.window, fakeParent);
  ref.transport = transport;
  const bridge = new AppBridge(
    client,
    { name: 'test-host', version: '1.0.0' },
    { serverTools: {}, openLinks: {} },
    { hostContext: { theme } },
  );
  const initialized = new Promise<void>((resolve) => bridge.addEventListener('initialized', () => resolve()));
  await bridge.connect(transport);
  await initialized;

  const waitFor = async <T>(fn: () => T | null | undefined | false, ms = 4000): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() - start > ms) throw new Error(`waitFor timed out. Errors: ${errors.join('; ')}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return {
    dom,
    doc: dom.window.document,
    bridge,
    errors,
    sendToolResult: (r) => bridge.sendToolResult(r),
    waitFor,
    close: () => dom.window.close(),
  };
}
