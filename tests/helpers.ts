import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { CallToolResult } from '@modelcontextprotocol/client';
import { loadConfig } from '../server/src/config.js';
import type { AppDeps } from '../server/src/context.js';
import { createServer } from '../server/src/createServer.js';
import { openDatabase } from '../server/src/db/connection.js';
import { Repos } from '../server/src/db/repos.js';
import { seedDatabase, type SeededKey } from '../server/src/db/seedData.js';
import type { Principal } from '../server/src/auth/principal.js';
import { addDays, localDate } from '../server/src/lib/time.js';
import { WeatherService } from '../server/src/services/weather.js';

process.env.LOG_SILENT = '1';

/** Fixed clock for deterministic tests: Fri 11 Dec 2026, 10:00 IST. */
export const NOW = new Date('2026-12-11T04:30:00.000Z');
export const TZ = 'Asia/Kolkata';

/** Rain probability by day offset from today; day+1 is very rainy, day+2 is dry. */
export const RAIN_BY_OFFSET = [10, 90, 0, 70, 5, 40, 20, 85, 15, 0, 30, 60, 10, 0, 50, 25];

/** Builds a fake Open-Meteo response for the 16 days starting today. */
export function fakeForecastBody(now = NOW) {
  const today = localDate(now, TZ);
  const time = RAIN_BY_OFFSET.map((_, i) => addDays(today, i));
  return {
    latitude: 19.03,
    longitude: 73.03,
    daily: {
      time,
      precipitation_probability_max: [...RAIN_BY_OFFSET],
      temperature_2m_max: time.map(() => 32),
      temperature_2m_min: time.map(() => 21),
    },
  };
}

export type FetchMock = typeof fetch & { calls: number };

/** A fetch stub. mode: 'ok' | 'down' (network error) | 'http500' | 'garbage' | 'slow'. */
export function fakeFetch(mode: 'ok' | 'down' | 'http500' | 'garbage' | 'slow' = 'ok'): FetchMock {
  const f = (async (_url: string | URL | Request, init?: RequestInit) => {
    f.calls++;
    if (mode === 'down') throw new TypeError('fetch failed');
    if (mode === 'http500') return new Response('oops', { status: 500 });
    if (mode === 'garbage') return Response.json({ hello: 'world' });
    if (mode === 'slow') {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })),
        );
      });
    }
    return Response.json(fakeForecastBody());
  }) as FetchMock;
  f.calls = 0;
  return f;
}

export interface TestEnv {
  deps: AppDeps;
  keys: SeededKey[];
  fetch: FetchMock;
  principal(role: Principal['role'] | number): Principal;
}

/** Seeded in-memory database + weather service backed by a fake fetch. */
export function makeEnv(opts: { weather?: Parameters<typeof fakeFetch>[0]; now?: Date } = {}): TestEnv {
  const now = opts.now ?? NOW;
  const config = loadConfig({ CAMPUS_TIMEZONE: TZ, DATABASE_PATH: ':memory:' } as NodeJS.ProcessEnv);
  const repos = new Repos(openDatabase(':memory:'));
  const keys = seedDatabase(repos, { now, lat: config.campus.lat, lon: config.campus.lon, timezone: TZ });
  const fetch = fakeFetch(opts.weather ?? 'ok');
  const weather = new WeatherService({
    baseUrl: 'https://api.open-meteo.test',
    timezone: TZ,
    fetchImpl: fetch,
    now: () => now.getTime(),
    retryDelayMs: 1,
    timeoutMs: 50,
  });
  const deps: AppDeps = { config, repos, weather, now: () => now };
  return {
    deps,
    keys,
    fetch,
    principal(who) {
      const k = typeof who === 'number' ? keys.find((x) => x.id === who) : keys.find((x) => x.role === who);
      if (!k) throw new Error(`no user ${who}`);
      return { userId: k.id, name: k.name, role: k.role };
    },
  };
}

/** Connects a real MCP Client to createServer() over the SDK's in-memory linked transport. */
export async function connect(env: TestEnv, who: Principal['role'] | number): Promise<Client> {
  const server = createServer(env.deps, env.principal(who));
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientT);
  return client;
}

export const text = (r: unknown) => ((r as CallToolResult).content[0] as { text: string }).text;
export const structured = <T = Record<string, unknown>>(r: unknown) =>
  (r as CallToolResult).structuredContent as T;

/** Upcoming event ids by property, from the seeded DB. */
export function findEvent(
  env: TestEnv,
  pred: (e: {
    id: number;
    outdoor: number;
    capacity: number;
    registered: number;
    organizer_id: number;
    starts_at: string;
    venue_id: number;
  }) => boolean,
) {
  const rows = env.deps.repos.searchEvents({
    from: env.deps.now().toISOString(),
    limit: 500,
    offset: 0,
  }).rows;
  const e = rows.find(pred);
  if (!e) throw new Error('no matching event in seed');
  return e;
}
