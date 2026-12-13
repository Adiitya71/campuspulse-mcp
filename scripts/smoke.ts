/**
 * End-to-end smoke test: `npm run smoke`
 * 1. Seeds an isolated database (data/smoke.db) so your demo data is untouched.
 * 2. Starts the real host (Express + sandbox origin) with the MOCK LLM, over stdio.
 * 3. Runs a scripted conversation through the host API exactly like the browser does:
 *    search -> details -> register (student), RBAC difference, iframe tool-call path,
 *    UI resource fetch, organizer slot suggestion + analytics, protocol inspector stream.
 * 4. Repeats the core flow over Streamable HTTP (real HTTP server with API-key auth).
 * Prints PASS or FAIL and exits non-zero on failure.
 */
import type { AddressInfo } from 'node:net';
import { freePort, reseed, useSmokeEnv } from './lib/demoEnv.js';

useSmokeEnv();

const { loadConfig } = await import('../server/src/config.js');
const { bootstrap } = await import('../server/src/bootstrap.js');
const { createHttpApp } = await import('../server/src/http/app.js');
const { startHost } = await import('../host/src/server.js');
const { loadHostConfig } = await import('../host/src/config.js');

const results: Array<{ name: string; ok: boolean; detail?: string }> = [];
async function check(name: string, fn: () => Promise<string | void>): Promise<void> {
  try {
    const detail = await fn();
    results.push({ name, ok: true, ...(detail ? { detail } : {}) });
    console.log(`  ✔ ${name}${detail ? ` (${detail})` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, detail: (err as Error).message });
    console.log(`  ✘ ${name}: ${(err as Error).message}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

interface Step {
  tool: string;
  args: Record<string, unknown>;
  result: { isError?: boolean; structuredContent?: Record<string, unknown> };
  uiResourceUri?: string;
}
interface Chat {
  reply: string;
  steps: Step[];
  error?: string;
}

async function scenario(label: string, transport: 'stdio' | 'http', mcpUrl?: string): Promise<void> {
  console.log(`\n[${label}]`);
  const [hostPort, sandboxPort] = [await freePort(), await freePort()];
  const host = await startHost(
    loadHostConfig({
      ...process.env,
      MCP_TRANSPORT: transport,
      ...(mcpUrl ? { MCP_URL: mcpUrl } : {}),
      HOST_PORT: String(hostPort),
      SANDBOX_PORT: String(sandboxPort),
    }),
    { quiet: true },
  );
  const base = host.hostUrl;
  const post = async <T>(p: string, body: unknown): Promise<T> => {
    const r = await fetch(base + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = (await r.json()) as T & { error?: string };
    if (!r.ok) throw new Error(`${p} -> ${r.status} ${j.error ?? ''}`);
    return j;
  };
  const inspectorSeen: string[] = [];
  const ac = new AbortController();
  void (async () => {
    try {
      const r = await fetch(base + '/api/inspector', { signal: ac.signal });
      const reader = r.body!.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const m of dec.decode(value).matchAll(/"method":"([^"]+)"/g)) inspectorSeen.push(m[1]!);
      }
    } catch {
      /* aborted */
    }
  })();

  try {
    await check('host serves the app and sandbox origins', async () => {
      const page = await (await fetch(base + '/app/chat')).text();
      assert(page.includes('Protocol inspector'), 'index.html');
      const sb = await fetch(host.sandboxUrl + '/sandbox.html?host=' + encodeURIComponent(base));
      assert(sb.ok && (await sb.text()).includes('sandbox-proxy-ready'), 'sandbox.html');
      assert(new URL(host.sandboxUrl).port !== new URL(base).port, 'sandbox must be a different origin');
      return `${base} + ${host.sandboxUrl}`;
    });

    const { sessionId } = await post<{ sessionId: string }>('/api/session', { role: 'student' });
    let eventId = 0;
    await check('student: "Find tech events" -> search_events + events board UI', async () => {
      const r = await post<Chat>('/api/chat', { sessionId, message: 'Find tech events' });
      const s = r.steps[0];
      assert(s?.tool === 'search_events', `expected search_events, got ${s?.tool}`);
      assert(s.uiResourceUri === 'ui://campuspulse/events.html', 'missing UI link');
      const events = s.result.structuredContent?.events as Array<{
        id: number;
        category: string;
        seats_left: number;
      }>;
      assert(events.length > 0 && events.every((e) => e.category === 'tech'), 'tech events');
      eventId = events.find((e) => e.seats_left > 0)!.id;
      const ui = await post<{ html: string }>('/api/ui', { sessionId, uri: s.uiResourceUri });
      assert(ui.html.startsWith('<!doctype html>'), 'ui html');
      return `${events.length} events; reply: ${r.reply.split('\n')[0]}`;
    });
    await check('student: "Tell me about event #id" -> get_event_details', async () => {
      const r = await post<Chat>('/api/chat', { sessionId, message: `Tell me about event #${eventId}` });
      assert(r.steps[0]?.tool === 'get_event_details' && !r.steps[0].result.isError, 'details');
      return r.reply.slice(0, 70);
    });
    await check('student: "Register me for #id" -> register_for_event', async () => {
      const r = await post<Chat>('/api/chat', { sessionId, message: `Register me for #${eventId}` });
      assert(r.steps[0]?.tool === 'register_for_event', 'tool');
      assert(r.steps[0].result.structuredContent?.status === 'registered', JSON.stringify(r.steps[0].result));
      return r.reply;
    });
    await check('student: multi-step "Register me for the garba night" (search -> register)', async () => {
      const r = await post<Chat>('/api/chat', { sessionId, message: 'Register me for the garba night' });
      assert(
        r.steps.map((s) => s.tool).join(',') === 'search_events,register_for_event',
        r.steps.map((s) => s.tool).join(','),
      );
      return r.reply;
    });
    await check('student: analytics is not offered to the student role', async () => {
      const r = await post<Chat>('/api/chat', { sessionId, message: 'Show registration analytics' });
      assert(r.steps.length === 0 && /not available to your role/.test(r.reply), r.reply);
    });
    await check('iframe path: /api/tool-call (callServerTool) registers, RBAC still enforced', async () => {
      const ok = await post<{ structuredContent: { status: string } }>('/api/tool-call', {
        sessionId,
        name: 'register_for_event',
        arguments: { event_id: eventId },
      });
      assert(ok.structuredContent.status === 'already_registered', 'idempotent');
      const denied = await post<{ isError: boolean; content: Array<{ text: string }> }>('/api/tool-call', {
        sessionId,
        name: 'create_event',
        arguments: { title: 'x' },
      });
      assert(
        denied.isError && /FORBIDDEN/.test(denied.content[0]!.text),
        'student create_event must be FORBIDDEN',
      );
    });

    const org = await post<{ sessionId: string }>('/api/session', { role: 'organizer' });
    await check('organizer: weather-aware slot suggestion -> schedule UI', async () => {
      const r = await post<Chat>('/api/chat', {
        sessionId: org.sessionId,
        message: 'Best slot for a 2h event at the Central Lawn',
      });
      assert(
        r.steps[0]?.tool === 'suggest_best_slot' &&
          r.steps[0].uiResourceUri === 'ui://campuspulse/schedule.html',
        'slot',
      );
      assert((r.steps[0].result.structuredContent?.slots as unknown[]).length > 0, 'slots');
      return r.reply.split('\n')[1];
    });
    await check('organizer: analytics -> dashboard UI (own events only)', async () => {
      const r = await post<Chat>('/api/chat', {
        sessionId: org.sessionId,
        message: 'Show registration analytics',
      });
      assert(
        r.steps[0]?.tool === 'event_analytics' && r.steps[0].result.structuredContent?.scope === 'own',
        'scope',
      );
      return r.reply;
    });
    await check('protocol inspector streamed the JSON-RPC traffic', async () => {
      await new Promise((r) => setTimeout(r, 200));
      for (const m of ['initialize', 'tools/list', 'tools/call', 'resources/read'])
        assert(inspectorSeen.includes(m), `missing ${m}`);
      return `${inspectorSeen.length} messages`;
    });
  } finally {
    ac.abort();
    await host.close();
  }
}

await reseed();
await scenario('stdio transport (host spawns the server per role)', 'stdio');

// ---- Streamable HTTP: real HTTP server with API-key auth ----
await reseed();
const deps = bootstrap(loadConfig());
const httpServer = createHttpApp(deps).listen(0, '127.0.0.1');
await new Promise((r) => httpServer.once('listening', r));
const mcpUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`;
await check('HTTP server rejects requests without an API key', async () => {
  const r = await fetch(mcpUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: '{}',
  });
  assert(r.status === 401, `got ${r.status}`);
});
await scenario('Streamable HTTP transport (host -> remote server with Bearer key)', 'http', mcpUrl);
await new Promise((r) => httpServer.close(r));
deps.repos.db.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
console.log(failed.length ? 'SMOKE: FAIL' : 'SMOKE: PASS');
process.exit(failed.length ? 1 : 0);
