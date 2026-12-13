import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createHttpApp } from '../../server/src/http/app.js';
import { makeEnv, structured, text, type TestEnv } from '../helpers.js';

const INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'curl', version: '1' } },
};
const MCP_HEADERS = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };

let env: TestEnv;
let server: Server;
let base: string;
const keyOf = (role: 'student' | 'organizer' | 'admin') => env.keys.find((k) => k.role === role)!.api_key;

async function httpClient(key: string): Promise<Client> {
  const c = new Client({ name: 'sec-test', version: '1.0.0' });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
    }),
  );
  return c;
}

beforeAll(async () => {
  env = makeEnv();
  const app = createHttpApp(env.deps);
  server = await new Promise<Server>((r) => {
    const s = app.listen(0, '127.0.0.1', () => r(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('authentication', () => {
  it('missing key -> 401 with no detail', async () => {
    const r = await request(base).post('/mcp').set(MCP_HEADERS).send(INIT);
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'unauthorized' });
    expect(r.headers['www-authenticate']).toMatch(/^Bearer/);
  });
  it('wrong key -> 401 with the same body', async () => {
    for (const auth of [
      `Bearer ${keyOf('student')}x`,
      'Bearer cp_live_notarealkey',
      'Basic dXNlcjpwYXNz',
      `Bearer ${keyOf('student')} extra`,
      'Bearer ',
    ]) {
      const r = await request(base).post('/mcp').set(MCP_HEADERS).set('Authorization', auth).send(INIT);
      expect(r.status, auth).toBe(401);
      expect(r.body).toEqual({ error: 'unauthorized' });
    }
  });
  it('valid key -> MCP initialize succeeds over Streamable HTTP', async () => {
    const c = await httpClient(keyOf('student'));
    expect(c.getServerVersion()?.name).toBe('campuspulse');
    await c.close();
  });
  it('/healthz is public and minimal', async () => {
    const r = await request(base).get('/healthz');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('ok');
    expect(Object.keys(r.body).sort()).toEqual(['server', 'status']);
  });
  it('plain-http server sends no HSTS and no upgrade-insecure-requests (Safari https-upgrade bug)', async () => {
    const r = await request(base).get('/healthz');
    expect(r.headers['strict-transport-security']).toBeUndefined();
    expect(r.headers['content-security-policy']).not.toMatch(/upgrade-insecure-requests/);
  });
  it('/healthz answers for any Host (platform probes) while /mcp still enforces the Host allow-list', async () => {
    const probe = await request(base).get('/healthz').set('Host', 'internal-probe.local');
    expect(probe.status).toBe(200);
    const mcp = await request(base)
      .post('/mcp')
      .set(MCP_HEADERS)
      .set('Host', 'internal-probe.local')
      .set('Authorization', `Bearer ${keyOf('student')}`)
      .send(INIT);
    expect(mcp.status).toBe(403);
  });
});

describe('access control over HTTP', () => {
  it('tools/list differs by role', async () => {
    const s = await httpClient(keyOf('student'));
    const o = await httpClient(keyOf('organizer'));
    expect((await s.listTools()).tools.map((t) => t.name)).toEqual([
      'search_events',
      'get_event_details',
      'register_for_event',
      'cancel_registration',
      'my_registrations',
      'join_waitlist',
      'leave_waitlist',
    ]);
    expect((await o.listTools()).tools).toHaveLength(13);
    await s.close();
    await o.close();
  });
  it('student calling create_event gets FORBIDDEN, and the attempt is audited', async () => {
    const c = await httpClient(keyOf('student'));
    const r = await c.callTool({
      name: 'create_event',
      arguments: {
        title: 'Sneaky',
        category: 'tech',
        venue_id: 1,
        starts_at: '2026-12-20T10:00:00+05:30',
        duration_minutes: 60,
        capacity: 10,
      },
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^FORBIDDEN/);
    const student = env.keys.find((k) => k.role === 'student')!;
    const last = env.deps.repos.recentAudit(5).find((a) => a.tool === 'create_event');
    expect(last).toMatchObject({ user_id: student.id, outcome: 'error:FORBIDDEN' });
    await c.close();
  });
  it('student cannot register another user', async () => {
    const c = await httpClient(keyOf('student'));
    const r = await c.callTool({ name: 'register_for_event', arguments: { event_id: 1, user_id: 20 } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/FORBIDDEN: You can only register yourself/);
    await c.close();
  });
  it('student cannot read the audit log or organizer prompts', async () => {
    const c = await httpClient(keyOf('student'));
    await expect(c.readResource({ uri: 'campus://audit/recent' })).rejects.toThrow(/FORBIDDEN/);
    await expect(
      c.getPrompt({
        name: 'plan_event',
        arguments: { topic: 'abc', expected_size: '10', preferred_dates: 'x' },
      }),
    ).rejects.toThrow();
    await c.close();
  });
});

describe('transport hardening', () => {
  it('rejects a foreign Host header (DNS rebinding)', async () => {
    const r = await request(base)
      .post('/mcp')
      .set(MCP_HEADERS)
      .set('Host', 'evil.example.com')
      .set('Authorization', `Bearer ${keyOf('student')}`)
      .send(INIT);
    expect(r.status).toBe(403);
  });
  it('rejects a foreign Origin and allows a configured one (CORS)', async () => {
    const bad = await request(base)
      .post('/mcp')
      .set(MCP_HEADERS)
      .set('Origin', 'https://evil.example.com')
      .set('Authorization', `Bearer ${keyOf('student')}`)
      .send(INIT);
    expect(bad.status).toBe(403);
    const pre = await request(base)
      .options('/mcp')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST');
    expect(pre.status).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });
  it('sets security headers', async () => {
    const r = await request(base).get('/healthz');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['x-powered-by']).toBeUndefined();
  });
  it('rejects bodies over 64 KB with 413 and malformed JSON with 400', async () => {
    const big = { ...INIT, params: { ...INIT.params, pad: 'x'.repeat(70_000) } };
    const r = await request(base)
      .post('/mcp')
      .set(MCP_HEADERS)
      .set('Authorization', `Bearer ${keyOf('student')}`)
      .send(big);
    expect(r.status).toBe(413);
    const bad = await request(base)
      .post('/mcp')
      .set(MCP_HEADERS)
      .set('Authorization', `Bearer ${keyOf('student')}`)
      .send('{"jsonrpc":');
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toMatch(/at .*\.js/);
  });
  it('rejects oversized tool arguments via schema limits', async () => {
    const c = await httpClient(keyOf('organizer'));
    const r = await c.callTool({
      name: 'create_event',
      arguments: {
        title: 'x'.repeat(5000),
        category: 'tech',
        venue_id: 1,
        starts_at: '2026-12-20T10:00:00+05:30',
        duration_minutes: 60,
        capacity: 10,
      },
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/validation/i);
    await c.close();
  });
  it('rate limit triggers (429) per API key', async () => {
    const lenv = makeEnv();
    lenv.deps.config.http.rateLimitPerMinute = 3;
    const app = createHttpApp(lenv.deps);
    const key = lenv.keys[5]!.api_key;
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push(
        (
          await request(app)
            .post('/mcp')
            .set(MCP_HEADERS)
            .set('Host', '127.0.0.1')
            .set('Authorization', `Bearer ${key}`)
            .send(INIT)
        ).status,
      );
    }
    expect(codes.slice(0, 3).every((c) => c === 200)).toBe(true);
    expect(codes.slice(3)).toEqual([429, 429]);
    // a different key has its own budget
    const other = await request(app)
      .post('/mcp')
      .set(MCP_HEADERS)
      .set('Host', '127.0.0.1')
      .set('Authorization', `Bearer ${lenv.keys[6]!.api_key}`)
      .send(INIT);
    expect(other.status).toBe(200);
  });
});

describe('end-to-end over HTTP', () => {
  it('student can search and register through the remote transport', async () => {
    const c = await httpClient(keyOf('student'));
    const s = structured<{ events: Array<{ id: number; seats_left: number }> }>(
      await c.callTool({ name: 'search_events', arguments: { page_size: 20 } }),
    );
    const ev = s.events.find((e) => e.seats_left > 0)!;
    const r = await c.callTool({ name: 'register_for_event', arguments: { event_id: ev.id } });
    expect(r.isError).toBeFalsy();
    await c.close();
  });
});

describe('authorization precedes validation', () => {
  it('a hidden tool called with invalid arguments still returns FORBIDDEN (no schema leak)', async () => {
    const c = await httpClient(keyOf('student'));
    const r = await c.callTool({ name: 'create_event', arguments: { title: 'x' } });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^FORBIDDEN/);
    expect(text(r)).not.toMatch(/validation|title|category/i);
    await c.close();
  });
});
