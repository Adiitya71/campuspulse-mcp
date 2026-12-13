import type { AppDeps } from '../context.js';
import { addDays, localDate } from '../lib/time.js';
import { maskPii } from './http.js';
import { SERVER_INFO } from '../createServer.js';

/**
 * Read-only queries behind the admin console: dashboard numbers, the paginated and filtered audit log
 * (phones and emails are masked on the way out), and the system-health probes. Sorting columns come from
 * fixed whitelists; every value goes in as a bound parameter.
 */
export function dashboard(deps: AppDeps) {
  const db = deps.repos.db;
  const one = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;
  const now = deps.now();
  const tz = deps.config.campus.timezone;
  const today = localDate(now, tz);
  const start = addDays(today, -13);
  const since = new Date(now.getTime() - 15 * 86_400_000).toISOString();
  const counts = new Map<string, number>();
  for (const r of db
    .prepare('SELECT created_at FROM registrations WHERE created_at >= ?')
    .all(since) as Array<{
    created_at: string;
  }>)
    counts.set(localDate(r.created_at, tz), (counts.get(localDate(r.created_at, tz)) ?? 0) + 1);
  const days = Array.from({ length: 14 }, (_, i) => {
    const d = addDays(start, i);
    return { date: d, count: counts.get(d) ?? 0 };
  });
  const upcoming = db
    .prepare(
      `SELECT COALESCE(SUM(capacity),0) AS seats,
              COALESCE(SUM((SELECT COUNT(*) FROM registrations r WHERE r.event_id = e.id)),0) AS taken,
              COUNT(*) AS n
       FROM events e WHERE e.ends_at >= ? AND e.cancelled_at IS NULL`,
    )
    .get(now.toISOString()) as { seats: number; taken: number; n: number };
  return {
    kpis: {
      users: one('SELECT COUNT(*) n FROM users'),
      events: upcoming.n,
      registrations: one('SELECT COUNT(*) n FROM registrations'),
      fill_rate: upcoming.seats ? Math.round((upcoming.taken / upcoming.seats) * 100) : 0,
      pending_requests: deps.roleRequests.pendingCount(),
    },
    registrations_14d: days,
    top_categories: db
      .prepare(
        `SELECT e.category AS category, COUNT(*) AS count FROM registrations r JOIN events e ON e.id = r.event_id
         GROUP BY e.category ORDER BY count DESC, category`,
      )
      .all(),
    recent_audit: auditPage(deps, {}, 8, 0).rows,
  };
}

export interface AuditFilter {
  user?: string | undefined;
  action?: string | undefined;
  outcome?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  sortDir?: 'asc' | 'desc' | undefined;
}

export function auditPage(deps: AppDeps, f: AuditFilter, limit: number, offset: number) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.user) {
    if (/^\d+$/.test(f.user)) {
      where.push('a.user_id = ?');
      params.push(Number(f.user));
    } else {
      where.push(`(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')`);
      const like = `%${f.user.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
      params.push(like, like);
    }
  }
  if (f.action) {
    where.push(`a.tool LIKE ? ESCAPE '\\'`);
    params.push(`%${f.action.replace(/[\\%_]/g, (c) => '\\' + c)}%`);
  }
  if (f.outcome) {
    where.push('(a.outcome = ? OR a.outcome LIKE ?)');
    params.push(f.outcome, `${f.outcome}:%`);
  }
  if (f.from) {
    where.push('a.ts >= ?');
    params.push(`${f.from}T00:00:00.000Z`);
  }
  if (f.to) {
    where.push('a.ts <= ?');
    params.push(`${f.to}T23:59:59.999Z`);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = 'FROM audit_log a LEFT JOIN users u ON u.id = a.user_id';
  const total = (deps.repos.db.prepare(`SELECT COUNT(*) n ${from} ${w}`).get(...params) as { n: number }).n;
  const rows = deps.repos.db
    .prepare(
      `SELECT a.id, a.ts, a.user_id, u.name AS user_name, a.tool, a.args_json, a.outcome, a.request_id ${from} ${w}
       ORDER BY a.id ${f.sortDir === 'asc' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Array<{
    id: number;
    ts: string;
    user_id: number | null;
    user_name: string | null;
    tool: string;
    args_json: string;
    outcome: string;
    request_id: string;
  }>;
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      user_id: r.user_id,
      user_name: r.user_name,
      action: r.tool,
      outcome: r.outcome,
      details: maskPii(r.args_json).slice(0, 300),
      request_id: r.request_id,
    })),
  };
}

let weatherProbe:
  | { at: number; value: { status: string; latency_ms: number; detail: string; checked_at: string } }
  | undefined;

/** Health of each dependency with the time it was last checked. The weather probe is cached for 30 s. */
export async function health(deps: AppDeps) {
  const at = deps.now().toISOString();
  const t0 = performance.now();
  let dbOk = true;
  try {
    deps.repos.db.prepare('SELECT 1').get();
  } catch {
    dbOk = false;
  }
  const dbMs = Math.round((performance.now() - t0) * 10) / 10;

  if (!weatherProbe || Date.now() - weatherProbe.at > 30_000) {
    const t1 = performance.now();
    const r = deps.config.weather.disabled
      ? { error: 'Weather lookups are disabled (WEATHER_DISABLED=1).' }
      : await deps.weather.rainByDay(deps.config.campus.lat, deps.config.campus.lon);
    weatherProbe = {
      at: Date.now(),
      value: {
        status: deps.config.weather.disabled ? 'disabled' : r.error ? 'degraded' : 'ok',
        latency_ms: Math.round(performance.now() - t1),
        detail: r.error ?? 'Open-Meteo forecast reachable',
        checked_at: at,
      },
    };
  }
  const mail = deps.config.auth.email.provider;
  return {
    version: SERVER_INFO.version,
    server: SERVER_INFO.name,
    uptime_seconds: Math.round(process.uptime()),
    node: process.version,
    checks: [
      {
        name: 'MCP server',
        status: 'ok',
        latency_ms: 0,
        detail: `${SERVER_INFO.name} ${SERVER_INFO.version}`,
        checked_at: at,
      },
      {
        name: 'Database',
        status: dbOk ? 'ok' : 'down',
        latency_ms: dbMs,
        detail: 'SQLite (WAL)',
        checked_at: at,
      },
      {
        name: 'Email provider',
        status: 'ok',
        latency_ms: 0,
        detail:
          mail === 'smtp'
            ? `smtp ${deps.config.auth.email.smtp.host}:${deps.config.auth.email.smtp.port}`
            : 'console (development only)',
        checked_at: at,
      },
      { name: 'Weather API', ...weatherProbe.value },
    ],
  };
}
