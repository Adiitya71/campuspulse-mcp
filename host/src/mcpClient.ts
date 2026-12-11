import fs from 'node:fs';
import path from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { CallToolResult, JSONRPCMessage, Tool, Transport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { getToolUiResourceUri } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { HostConfig } from './config.js';
import { inspector } from './inspector.js';

export type Role = 'student' | 'organizer' | 'admin';
export interface DemoUser {
  id: number;
  name: string;
  role: Role;
  api_key: string;
}

/** Demo personas: the first seeded user of each role (keys from .keys.local.json, never sent to the browser). */
export function loadDemoUsers(file = path.resolve('.keys.local.json')): Record<Role, DemoUser> {
  if (!fs.existsSync(file)) throw new Error('No .keys.local.json. Run `npm run seed` first.');
  const keys = JSON.parse(fs.readFileSync(file, 'utf8')) as DemoUser[];
  const pick = (r: Role) => {
    const k = keys.find((x) => x.role === r);
    if (!k) throw new Error(`No seeded ${r}`);
    return k;
  };
  return { student: pick('student'), organizer: pick('organizer'), admin: pick('admin') };
}

/**
 * Wraps a transport and reports every JSON-RPC message to the inspector,
 * including the round-trip time of each response.
 */
class InspectingTransport implements Transport {
  onmessage?: Transport['onmessage'];
  onclose?: () => void;
  onerror?: (e: Error) => void;
  private readonly started = new Map<string | number, number>();
  constructor(
    private readonly inner: Transport,
    private readonly role: Role,
    private readonly kind: 'stdio' | 'http',
  ) {
    inner.onmessage = (m, extra) => {
      this.log('in', m);
      this.onmessage?.(m, extra);
    };
    inner.onclose = () => this.onclose?.();
    inner.onerror = (e) => this.onerror?.(e);
  }
  get sessionId() {
    return this.inner.sessionId;
  }
  setProtocolVersion(v: string) {
    this.inner.setProtocolVersion?.(v);
  }
  start() {
    return this.inner.start();
  }
  close() {
    return this.inner.close();
  }
  send(m: JSONRPCMessage, opts?: Parameters<Transport['send']>[1]) {
    this.log('out', m);
    return this.inner.send(m, opts);
  }
  private log(dir: 'in' | 'out', m: JSONRPCMessage) {
    const msg = m as { id?: string | number; method?: string; error?: unknown; result?: unknown };
    const kind = msg.method
      ? msg.id !== undefined
        ? 'request'
        : 'notification'
      : msg.error
        ? 'error'
        : 'response';
    let ms: number | undefined;
    if (kind === 'request' && msg.id !== undefined) this.started.set(`${dir}:${msg.id}`, performance.now());
    if ((kind === 'response' || kind === 'error') && msg.id !== undefined) {
      const key = `${dir === 'in' ? 'out' : 'in'}:${msg.id}`;
      const t0 = this.started.get(key);
      if (t0 !== undefined) {
        ms = Math.round((performance.now() - t0) * 10) / 10;
        this.started.delete(key);
      }
    }
    inspector.push({
      dir,
      role: this.role,
      transport: this.kind,
      kind,
      ...(msg.method ? { method: msg.method } : {}),
      ...(msg.id !== undefined ? { id: msg.id } : {}),
      ...(ms !== undefined ? { ms } : {}),
      message: m,
    });
  }
}

export interface RoleConnection {
  role: Role;
  user: DemoUser;
  client: Client;
  tools(): Promise<Tool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult>;
  readUi(uri: string): Promise<{ html: string; meta: Record<string, unknown> | undefined }>;
  uiFor(toolName: string): Promise<string | undefined>;
}

/**
 * One MCP client connection per role (each authenticated with that role's API key):
 * stdio spawns a local server process per role; http connects to MCP_URL with a Bearer key.
 */
export class McpConnections {
  private readonly conns = new Map<Role, Promise<RoleConnection>>();
  constructor(
    private readonly cfg: HostConfig,
    private readonly users: Record<Role, DemoUser>,
  ) {}

  get(role: Role): Promise<RoleConnection> {
    let c = this.conns.get(role);
    if (!c) {
      c = this.open(role);
      c.catch(() => this.conns.delete(role));
      this.conns.set(role, c);
    }
    return c;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.conns.values()].map(async (p) => (await p.catch(() => null))?.client.close()));
    this.conns.clear();
  }

  private async open(role: Role): Promise<RoleConnection> {
    const user = this.users[role];
    const inner: Transport =
      this.cfg.MCP_TRANSPORT === 'http'
        ? new StreamableHTTPClientTransport(new URL(this.cfg.MCP_URL), {
            requestInit: { headers: { Authorization: `Bearer ${user.api_key}` } },
          })
        : new StdioClientTransport({
            command: process.execPath,
            args: ['--import', 'tsx', path.resolve('server/src/index.stdio.ts')],
            env: {
              ...(process.env as Record<string, string>),
              CAMPUSPULSE_API_KEY: user.api_key,
              LOG_LEVEL: 'warn',
            },
            stderr: 'inherit',
          });
    const client = new Client({ name: 'campuspulse-host', version: '1.0.0' });
    await client.connect(new InspectingTransport(inner, role, this.cfg.MCP_TRANSPORT));
    let toolCache: Tool[] | undefined;
    const tools = async () => (toolCache ??= (await client.listTools()).tools);
    return {
      role,
      user,
      client,
      tools,
      callTool: async (name, args) => (await client.callTool({ name, arguments: args })) as CallToolResult,
      readUi: async (uri) => {
        const r = await client.readResource({ uri });
        const item = r.contents[0] as
          { text?: string; mimeType?: string; _meta?: Record<string, unknown> } | undefined;
        if (!item?.text || !item.mimeType?.startsWith('text/html'))
          throw new Error('Not an HTML UI resource');
        return { html: item.text, meta: item._meta };
      },
      uiFor: async (toolName) => {
        const t = (await tools()).find((x) => x.name === toolName);
        return t ? getToolUiResourceUri(t) : undefined;
      },
    };
  }
}
