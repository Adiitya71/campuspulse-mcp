import { describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { getToolUiResourceUri } from '@modelcontextprotocol/ext-apps/app-bridge';
import { MAX_STEPS, runTurn, systemPrompt, type Session } from '../../host/src/agent.js';
import { toContents, toFunctionDeclaration } from '../../host/src/llm/gemini.js';
import { MockProvider } from '../../host/src/llm/mock.js';
import type { LlmProvider } from '../../host/src/llm/types.js';
import type { RoleConnection } from '../../host/src/mcpClient.js';
import { connect, makeEnv } from '../helpers.js';

/** Adapts an in-memory MCP client to the host's RoleConnection interface. */
function asConnection(client: Client, role: RoleConnection['role']): RoleConnection {
  return {
    role,
    user: { id: 4, name: 'Test User', role, api_key: 'unused' },
    client,
    tools: async () => (await client.listTools()).tools,
    callTool: async (name, args) => (await client.callTool({ name, arguments: args })) as never,
    readUi: async () => ({ html: '', meta: undefined }),
    uiFor: async (name) => {
      const t = (await client.listTools()).tools.find((x) => x.name === name);
      return t ? getToolUiResourceUri(t) : undefined;
    },
  };
}
const ctx = { today: '2026-12-11', tz: 'Asia/Kolkata' };
const newSession = (role: Session['role']): Session => ({ id: 's', role, history: [] });

describe('Gemini adapter', () => {
  it('maps MCP input schemas to function declarations', () => {
    const d = toFunctionDeclaration({
      name: 'search_events',
      description: 'Find events',
      inputSchema: {
        $schema: 'x',
        type: 'object',
        additionalProperties: false,
        properties: { q: { type: 'string', maxLength: 5 } },
      },
    });
    expect(d).toEqual({
      name: 'search_events',
      description: 'Find events',
      parametersJsonSchema: { type: 'object', properties: { q: { type: 'string', maxLength: 5 } } },
    });
  });
  it('replays raw model turns verbatim (thought signatures) and maps tool results', () => {
    const raw = {
      role: 'model',
      parts: [{ functionCall: { name: 'x', args: {} }, thoughtSignature: 'sig' }],
    };
    const c = toContents([
      { role: 'user', text: 'hi' },
      { role: 'model', calls: [{ name: 'x', args: {} }], raw },
      { role: 'tool', results: [{ name: 'x', response: { ok: true } }] },
    ]);
    expect(c[0]).toEqual({ role: 'user', parts: [{ text: 'hi' }] });
    expect(c[1]).toBe(raw);
    expect(c[2]).toEqual({
      role: 'user',
      parts: [{ functionResponse: { name: 'x', response: { ok: true } } }],
    });
  });
});

describe('agent loop with the mock provider (real MCP server in memory)', () => {
  it('search -> register multi-step plan ends with a text answer', async () => {
    const env = makeEnv();
    const client = await connect(env, 'student');
    const s = newSession('student');
    const out = await runTurn(
      s,
      'Register me for the garba night',
      asConnection(client, 'student'),
      new MockProvider(),
      ctx,
    );
    expect(out.steps.map((x) => x.tool)).toEqual(['search_events', 'register_for_event']);
    expect(out.steps[0]!.uiResourceUri).toBe('ui://campuspulse/events.html');
    expect(out.reply).toMatch(/registered/i);
    expect(s.history.map((t) => t.role)).toEqual(['user', 'model', 'tool', 'model', 'tool', 'model']);
    await client.close();
  });

  it('the model only sees tools allowed for the role', async () => {
    const env = makeEnv();
    const client = await connect(env, 'student');
    const out = await runTurn(
      newSession('student'),
      'show registration analytics',
      asConnection(client, 'student'),
      new MockProvider(),
      ctx,
    );
    expect(out.steps).toHaveLength(0);
    expect(out.reply).toMatch(/not available to your role \(student\)/);
    await client.close();
  });

  it('refuses to execute a tool the model invents', async () => {
    const env = makeEnv();
    const client = await connect(env, 'student');
    let n = 0;
    const rogue: LlmProvider = {
      name: 'rogue',
      generate: async () =>
        n++ === 0 ? { calls: [{ name: 'create_event', args: { title: 'x' } }] } : { text: 'done' },
    };
    const out = await runTurn(newSession('student'), 'hi', asConnection(client, 'student'), rogue, ctx);
    expect(out.steps[0]!.result.isError).toBe(true);
    expect(JSON.stringify(out.steps[0]!.result)).toMatch(/Unknown tool create_event/);
    await client.close();
  });

  it(`stops after ${MAX_STEPS} model steps with a clear error`, async () => {
    const env = makeEnv();
    const client = await connect(env, 'student');
    const loopy: LlmProvider = {
      name: 'loopy',
      generate: async () => ({ calls: [{ name: 'search_events', args: {} }] }),
    };
    const out = await runTurn(
      newSession('student'),
      'loop forever',
      asConnection(client, 'student'),
      loopy,
      ctx,
    );
    expect(out.error).toMatch(/step limit/);
    expect(out.steps).toHaveLength(MAX_STEPS);
    await client.close();
  });

  it('system prompt carries the role and the untrusted-data rule', async () => {
    const env = makeEnv();
    const client = await connect(env, 'organizer');
    const p = systemPrompt(asConnection(client, 'organizer'), ctx.today, ctx.tz);
    expect(p).toContain('role: organizer');
    expect(p).toMatch(/untrusted user data/);
    await client.close();
  });
});

describe('mock provider date phrases', () => {
  const ask = async (text: string) => {
    const res = await new MockProvider().generate({
      system: '',
      history: [{ role: 'user', text }],
      tools: [{ name: 'search_events', description: '', inputSchema: { type: 'object' } }],
      context: { role: 'student', userName: 'Test', today: '2026-12-11' },
    });
    return res.calls?.[0]?.args;
  };
  it('"this week" becomes a 7-day from/to range plus the category', async () => {
    expect(await ask('show tech events this week')).toEqual({
      category: 'tech',
      from: '2026-12-11',
      to: '2026-12-17',
      page_size: 6,
    });
  });
  it('"tomorrow" and "next week" map to the right dates; no phrase means no range', async () => {
    expect(await ask('sports events tomorrow')).toMatchObject({ from: '2026-12-12', to: '2026-12-12' });
    expect(await ask('workshops next week')).toMatchObject({ from: '2026-12-18', to: '2026-12-24' });
    expect(await ask('find cultural events')).not.toHaveProperty('from');
  });
});
