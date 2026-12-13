/**
 * A tiny Prometheus-format metrics registry (no dependency): counters, gauges (read at scrape time) and one
 * histogram type with fixed buckets. Label values are limited to short, known strings by the callers (route
 * patterns, tool names, status classes), never user input, so cardinality stays small.
 */
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
const key = (labels: Record<string, string>) =>
  Object.entries(labels)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(',');

interface Hist {
  buckets: number[];
  sum: number;
  count: number;
}

export class Metrics {
  private readonly counters = new Map<string, { help: string; values: Map<string, number> }>();
  private readonly hists = new Map<string, { help: string; values: Map<string, Hist> }>();
  private readonly gauges = new Map<string, { help: string; read: () => number }>();

  inc(name: string, help: string, labels: Record<string, string> = {}, by = 1): void {
    const c = this.counters.get(name) ?? { help, values: new Map() };
    this.counters.set(name, c);
    const k = key(labels);
    c.values.set(k, (c.values.get(k) ?? 0) + by);
  }

  observe(name: string, help: string, seconds: number, labels: Record<string, string> = {}): void {
    const h = this.hists.get(name) ?? { help, values: new Map() };
    this.hists.set(name, h);
    const k = key(labels);
    const v = h.values.get(k) ?? { buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
    BUCKETS.forEach((b, i) => {
      if (seconds <= b) v.buckets[i]!++;
    });
    v.sum += seconds;
    v.count++;
    h.values.set(k, v);
  }

  gauge(name: string, help: string, read: () => number): void {
    this.gauges.set(name, { help, read });
  }

  /** Prometheus text exposition format 0.0.4. */
  render(): string {
    const out: string[] = [];
    for (const [name, c] of this.counters) {
      out.push(`# HELP ${name} ${c.help}`, `# TYPE ${name} counter`);
      for (const [k, v] of c.values) out.push(`${name}${k ? `{${k}}` : ''} ${v}`);
    }
    for (const [name, h] of this.hists) {
      out.push(`# HELP ${name} ${h.help}`, `# TYPE ${name} histogram`);
      for (const [k, v] of h.values) {
        const sep = k ? `${k},` : '';
        BUCKETS.forEach((b, i) => out.push(`${name}_bucket{${sep}le="${b}"} ${v.buckets[i]}`));
        out.push(`${name}_bucket{${sep}le="+Inf"} ${v.count}`, `${name}_sum${k ? `{${k}}` : ''} ${v.sum}`);
        out.push(`${name}_count${k ? `{${k}}` : ''} ${v.count}`);
      }
    }
    for (const [name, g] of this.gauges) {
      const value = (() => {
        try {
          return g.read();
        } catch {
          return Number.NaN;
        }
      })();
      out.push(`# HELP ${name} ${g.help}`, `# TYPE ${name} gauge`, `${name} ${value}`);
    }
    return out.join('\n') + '\n';
  }

  /** Plain numbers for the admin dashboard tile. */
  snapshot(): { requests: number; errors5xx: number; p95_ms: number | null; tool_calls: number } {
    const sum = (m: Map<string, number> | undefined, pred: (k: string) => boolean = () => true) =>
      [...(m?.entries() ?? [])].filter(([k]) => pred(k)).reduce((n, [, v]) => n + v, 0);
    const req = this.counters.get('http_requests_total')?.values;
    const dur = this.hists.get('http_request_duration_seconds')?.values;
    let p95: number | null = null;
    if (dur) {
      const total = [...dur.values()].reduce((n, v) => n + v.count, 0);
      if (total) {
        for (let i = 0; i < BUCKETS.length && p95 === null; i++) {
          const acc = [...dur.values()].reduce((n, v) => n + v.buckets[i]!, 0);
          if (acc / total >= 0.95) p95 = Math.round(BUCKETS[i]! * 1000);
        }
        p95 ??= 5000;
      }
    }
    return {
      requests: sum(req),
      errors5xx: sum(req, (k) => /status="5\d\d"/.test(k)),
      p95_ms: p95,
      tool_calls: sum(this.counters.get('mcp_tool_calls_total')?.values),
    };
  }
}

/** One registry per process. */
export const metrics = new Metrics();
