/**
 * `npm run test:load`: 200 students race for the last 10 seats of one event over real HTTP, then the same
 * 190 losers race onto the waitlist and 10 seats are cancelled at once. It proves the invariants that matter
 * under load: seats are never oversold (registrations <= capacity at every sample), exactly 10 win, waitlist
 * places are unique, and promotion fills exactly the freed seats. Finally autocannon measures read
 * throughput on /api/events. Exits 1 if any invariant breaks. Uses an in-memory database; nothing persists.
 */
import type { AddressInfo } from 'node:net';
import autocannon from 'autocannon';
import { bootstrap } from '../server/src/bootstrap.js';
import { loadConfig } from '../server/src/config.js';
import { createHttpApp } from '../server/src/http/app.js';
import { createEventCore } from '../server/src/portal/eventsService.js';
import { addDays, localDate, zonedToUtc } from '../server/src/lib/time.js';
import { seedDatabase } from '../server/src/db/seedData.js';
import type { EmailProvider, SmsProvider } from '../server/src/accounts/providers.js';

process.env.LOG_SILENT = '1';
const USERS = 200;
const SEATS = 10;
const PW = 'Blue-Mango-Train-42';
const nop: EmailProvider & SmsProvider = { name: 'nop', send: () => Promise.resolve() };

const config = loadConfig({
  DATABASE_PATH: ':memory:',
  AUTH_RATE_LIMIT_PER_MINUTE: '1000000',
  RATE_LIMIT_PER_MINUTE: '1000000',
  CAMPUS_TIMEZONE: 'Asia/Kolkata',
} as NodeJS.ProcessEnv);
const deps = bootstrap(config, { email: nop, sms: nop });
seedDatabase(deps.repos, {
  now: new Date(),
  lat: config.campus.lat,
  lon: config.campus.lon,
  timezone: config.campus.timezone,
});
const server = createHttpApp(deps).listen(0, '127.0.0.1', 1024);
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

let failed = 0;
const ok = (cond: boolean, msg: string) => {
  console.log(`  ${cond ? '✔' : '✘'} ${msg}`);
  if (!cond) failed++;
};

// ---- 200 students with real logins (argon2id), created a few at a time ----
console.log(`Creating ${USERS} students…`);
const tokens: string[] = [];
const ids: number[] = [];
for (let i = 0; i < USERS; i++)
  ids.push(
    deps.repos.insertUser({
      name: `Load Student ${i}`,
      email: `load${i}@campus.example.edu`,
      role: 'student',
      apiKeyHash: `load-key-hash-${i}`,
    }),
  );
async function mintToken(i: number): Promise<string> {
  await deps.accounts.createVerified({ userId: ids[i]!, email: `load${i}@campus.example.edu`, password: PW });
  const r = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: config.http.corsOrigins[0]! },
    body: JSON.stringify({ email: `load${i}@campus.example.edu`, password: PW }),
  });
  const j = (await r.json()) as { access_token?: string };
  if (!j.access_token) throw new Error(`login failed for ${i}: ${r.status}`);
  return j.access_token;
}
for (let i = 0; i < USERS; i += 10)
  tokens.push(
    ...(await Promise.all(Array.from({ length: Math.min(10, USERS - i) }, (_, k) => mintToken(i + k)))),
  );

const organizer = deps.repos.db.prepare("SELECT id FROM users WHERE role = 'organizer' LIMIT 1").get() as {
  id: number;
};
const ev = await createEventCore(deps, organizer.id, {
  title: 'Last Ten Seats',
  description: '',
  category: 'tech',
  venue_id: 5,
  starts_at: zonedToUtc(
    addDays(localDate(new Date(), config.campus.timezone), 5),
    20 * 60,
    config.campus.timezone,
  ),
  duration_minutes: 60,
  capacity: SEATS,
});
const registered = () =>
  (
    deps.repos.db.prepare('SELECT COUNT(*) n FROM registrations WHERE event_id = ?').get(ev.id) as {
      n: number;
    }
  ).n;
/**
 * A request that failed while CONNECTING never reached the server (the OS listen queue was full for a
 * moment because 200 sockets opened at once), so retrying it is safe and does not change the race.
 */
async function api(token: string, method: string, path: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(base + path, { method, headers: { Authorization: `Bearer ${token}` } });
    } catch (e) {
      const c = (e as { cause?: { syscall?: string } }).cause;
      if (c?.syscall !== 'connect' || attempt >= 8) throw e;
      await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
    }
  }
}

// Sample the seat count while the race runs: it must never exceed capacity, not even for a moment.
let maxSeen = 0;
const sampler = setInterval(() => (maxSeen = Math.max(maxSeen, registered())), 1);

console.log(`\n${USERS} students register for ${SEATS} seats at the same time:`);
const t0 = Date.now();
const res = await Promise.all(tokens.map((t) => api(t, 'POST', `/api/events/${ev.id}/register`)));
const codes = res.map((r) => r.status);
const won = codes.filter((c) => c === 200).length;
const full = codes.filter((c) => c === 409).length;
console.log(`  (${Date.now() - t0} ms)`);
ok(won === SEATS, `exactly ${SEATS} registrations succeeded (got ${won})`);
ok(full === USERS - SEATS, `${USERS - SEATS} were told the event is full (got ${full})`);
ok(
  codes.every((c) => c === 200 || c === 409),
  `no other status codes (got ${[...new Set(codes)].join(', ')})`,
);
ok(registered() === SEATS, `database holds ${registered()} registrations, capacity ${SEATS}`);
ok(maxSeen <= SEATS, `highest count ever observed: ${maxSeen} (never above capacity)`);
ok(deps.repos.getEvent(ev.id)!.capacity - registered() === 0, 'seats left is exactly 0, never negative');

console.log(`\nThe ${USERS - SEATS} losers join the waitlist at the same time:`);
const losers = tokens.filter((_, i) => codes[i] === 409);
const wl = await Promise.all(losers.map((t) => api(t, 'POST', `/api/events/${ev.id}/waitlist`)));
const places = (await Promise.all(wl.map((r) => r.json() as Promise<{ position: number }>))).map(
  (j) => j.position,
);
ok(
  wl.every((r) => r.status === 200),
  'every join succeeded',
);
ok(
  new Set(places).size === losers.length && Math.max(...places) === losers.length,
  'places are unique, 1..N with no gaps',
);

console.log(`\nAll ${SEATS} winners cancel at the same time:`);
const winners = tokens.filter((_, i) => codes[i] === 200);
const cancels = await Promise.all(winners.map((t) => api(t, 'DELETE', `/api/events/${ev.id}/registration`)));
ok(
  cancels.every((r) => r.status === 200),
  'every cancellation succeeded',
);
ok(registered() === SEATS, `the freed seats were refilled from the waitlist (${registered()} registered)`);
const nowIn = new Set(
  (
    deps.repos.db.prepare('SELECT user_id FROM registrations WHERE event_id = ?').all(ev.id) as Array<{
      user_id: number;
    }>
  ).map((r) => r.user_id),
);
ok(nowIn.size === SEATS, 'ten different people hold the seats (nobody promoted twice)');
const stillWaiting = (
  deps.repos.db.prepare('SELECT COUNT(*) n FROM waitlist WHERE event_id = ?').get(ev.id) as { n: number }
).n;
ok(stillWaiting === losers.length - SEATS, `${stillWaiting} are still waiting`);
ok(maxSeen <= SEATS, `count stayed within capacity through the cancellations too (max ${maxSeen})`);
clearInterval(sampler);

console.log('\nRead throughput (autocannon, 50 connections, 5 s) on GET /api/events:');
const r = await autocannon({
  url: `${base}/api/events?page_size=9`,
  connections: 50,
  duration: 5,
  headers: { Authorization: `Bearer ${tokens[0]!}` },
});
console.log(
  `  ${Math.round(r.requests.average)} req/s, p99 latency ${r.latency.p99} ms, ${r.non2xx} non-2xx, ${r.errors} errors`,
);
ok(r.non2xx === 0 && r.errors === 0, 'no errors under load');

server.close();
console.log(failed ? `\nLOAD TEST: FAIL (${failed})` : '\nLOAD TEST: PASS');
process.exit(failed ? 1 : 0);
