import { EventEmitter } from 'node:events';

/** One JSON-RPC message seen between the host's MCP client and the server. */
export interface InspectorEntry {
  seq: number;
  ts: string;
  /** client->server or server->client */
  dir: 'out' | 'in';
  role: string;
  transport: 'stdio' | 'http';
  kind: 'request' | 'response' | 'notification' | 'error';
  method?: string;
  id?: string | number;
  /** Round-trip time for responses. */
  ms?: number;
  message: unknown;
}

const MAX_KEEP = 500;

/** In-memory bus feeding the Protocol Inspector panel (SSE). */
class InspectorBus extends EventEmitter {
  private seq = 0;
  readonly recent: InspectorEntry[] = [];
  push(e: Omit<InspectorEntry, 'seq' | 'ts'>): void {
    const entry: InspectorEntry = { ...e, seq: ++this.seq, ts: new Date().toISOString() };
    this.recent.push(entry);
    if (this.recent.length > MAX_KEEP) this.recent.shift();
    this.emit('entry', entry);
  }
}
export const inspector = new InspectorBus();
inspector.setMaxListeners(100);
