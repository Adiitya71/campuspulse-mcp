/**
 * `npm run dev:all`: one command for the whole local stack.
 *  1. refuses to start if a port is already taken (an old host/server would keep serving stale code)
 *  2. seeds the database if it or the key file is missing
 *  3. builds the ui:// views and the host bundle if they are missing or older than their sources
 *  4. starts the MCP server (Streamable HTTP) and the host (MCP_TRANSPORT=http) together
 *  5. waits until both answer, then prints the URLs to open. Ctrl+C stops everything.
 * `--demo` (npm run demo) also prints the demo logins; `--fresh` re-seeds first (wipes local data).
 * Port 5173 is the host web app (served by host/src/server.ts, not a Vite dev server);
 * 5174 is its sandbox proxy; 3001 is the MCP server.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { hostOrigins, loadHostConfig } from '../host/src/config.js';
import { loadConfig } from '../server/src/config.js';

const server = loadConfig();
const hostCfg = loadHostConfig();
const urls = hostOrigins(hostCfg);
const mcpUrl = `http://127.0.0.1:${server.http.port}/mcp`;
const tsx = ['--import', 'tsx'];

const say = (m: string) => console.log(`\x1b[36m[dev:all]\x1b[0m ${m}`);
const die = (m: string): never => {
  console.error(`\x1b[31m[dev:all] ${m}\x1b[0m`);
  process.exit(1);
};

function portFree(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, host, () => s.close(() => resolve(true)));
  });
}

const mtime = (f: string) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
const newest = (dir: string): number =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .reduce(
      (m, e) => Math.max(m, e.isDirectory() ? newest(path.join(dir, e.name)) : mtime(path.join(dir, e.name))),
      0,
    );
function run(label: string, cmd: string, args: string[]): void {
  say(label);
  const r = spawnSync(cmd, args, { stdio: 'inherit', env: process.env, shell: process.platform === 'win32' });
  if (r.status !== 0) die(`${label} failed`);
}

// 1. ports
const ports: Array<[number, string, string]> = [
  [server.http.port, server.http.host, 'MCP server (HTTP_PORT)'],
  [hostCfg.HOST_PORT, hostCfg.HOST_BIND, 'host web app (HOST_PORT)'],
  [hostCfg.SANDBOX_PORT, hostCfg.HOST_BIND, 'sandbox proxy (SANDBOX_PORT)'],
];
for (const [port, host, what] of ports) {
  if (!(await portFree(port, host)))
    die(
      `Port ${port} for the ${what} is already in use, probably by an older CampusPulse process that would keep serving stale code.\n` +
        `         Stop it (macOS/Linux: lsof -ti tcp:${port} | xargs kill) or choose another port in .env, then run again.`,
    );
}

// 2. seed
const keysFile = path.resolve(hostCfg.CAMPUSPULSE_KEYS_FILE);
const DEMO = process.argv.includes('--demo');
const FRESH = process.argv.includes('--fresh');
const keysHavePasswords = fs.existsSync(keysFile) && fs.readFileSync(keysFile, 'utf8').includes('"password"');
if (FRESH || !fs.existsSync(server.databasePath) || !keysHavePasswords)
  run('Seeding the database (first run)…', process.execPath, [...tsx, 'scripts/seed.ts']);
else
  say(
    `Database ${path.relative(process.cwd(), server.databasePath)} and keys found (run \`npm run seed\` to reset).`,
  );

// 3. build
if (!fs.existsSync('ui/dist/events.html') || newest('ui/src') > mtime('ui/dist/events.html'))
  run('Building ui:// views…', 'npm', ['run', 'build:ui']);
if (
  Math.max(newest('host/src'), newest('ui/src/styles')) >
  Math.min(mtime('host/public/app.js'), mtime('host/public/styles.css'))
)
  run('Building the host bundle…', 'npm', ['run', 'build:host']);

// 3b. email: Mailpit (local inbox) when Docker is running, otherwise the console provider
let emailProvider = process.env.EMAIL_PROVIDER ?? 'console';
if (emailProvider === 'smtp') {
  const up = spawnSync('docker', ['compose', 'up', '-d', 'mailpit'], { stdio: 'ignore' });
  if (up.status === 0) say('Mailpit started: inbox at http://127.0.0.1:8025');
  else {
    console.warn(
      '\x1b[33m[dev:all] WARNING: Docker is not installed or not running, so Mailpit could not start. ' +
        'Falling back to EMAIL_PROVIDER=console: verification codes are printed in this terminal (DEV ONLY).\x1b[0m',
    );
    emailProvider = 'console';
  }
}

// 4. start
const children: ChildProcess[] = [];
function start(name: string, color: number, script: string, env: Record<string, string>): ChildProcess {
  const c = spawn(process.execPath, [...tsx, script], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const prefix = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream: NodeJS.ReadableStream, out: NodeJS.WriteStream) =>
    stream.on('data', (d: Buffer) =>
      d
        .toString()
        .split('\n')
        .filter(Boolean)
        .forEach((l) => out.write(prefix + l.replace(/^\[(host|mcp)\] /, '') + '\n')),
    );
  pipe(c.stdout!, process.stdout);
  pipe(c.stderr!, process.stderr);
  c.on('exit', (code) => {
    if (!stopping) {
      console.error(`${prefix}exited with code ${code}; stopping everything.`);
      stopAll(code ?? 1);
    }
  });
  children.push(c);
  return c;
}
let stopping = false;
function stopAll(code = 0): void {
  stopping = true;
  children.forEach((c) => c.kill('SIGTERM'));
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));

async function waitFor(url: string, what: string, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  die(`${what} did not become ready at ${url}`);
}

start('mcp', 35, 'server/src/index.http.ts', {
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
  EMAIL_PROVIDER: emailProvider,
});
await waitFor(`http://127.0.0.1:${server.http.port}/healthz`, 'MCP server');
start('host', 32, 'host/src/server.ts', { MCP_TRANSPORT: 'http', MCP_URL: mcpUrl });
await waitFor(`http://127.0.0.1:${hostCfg.HOST_PORT}/api/config`, 'Host');

// 5. URLs
const line = '─'.repeat(62);
console.log(`\n${line}
  CampusPulse is running. Open:

    App (chat, views, inspector)   ${urls.publicUrl}
    MCP endpoint (Streamable HTTP) ${mcpUrl}   (Bearer key)
    MCP health                     http://127.0.0.1:${server.http.port}/healthz

  Use 127.0.0.1, not "localhost": if any other local dev server once
  sent HSTS for localhost, Safari forces https:// there and fails.
  Ctrl+C stops everything.
${line}\n`);

if (DEMO) {
  // Demo logins come from the local, gitignored key file written by the seed. Only emails and passwords are
  // shown here (never API keys). The admin must set up two-factor on first login: scan the QR code with any
  // authenticator app; backup codes are shown once.
  type Seeded = { name: string; email: string; role: string; password?: string };
  const users = JSON.parse(fs.readFileSync(keysFile, 'utf8')) as Seeded[];
  const pick = (role: string, n = 0) => users.filter((u) => u.role === role)[n];
  const rows = [
    ['Admin (2FA on first login)', pick('admin')],
    ['Organizer', pick('organizer')],
    ['Student', pick('student')],
    ['Second student (for the waitlist demo)', pick('student', 1)],
  ] as const;
  console.log('  DEMO LOGINS (local seed data only)  ->  ' + urls.publicUrl + '/login\n');
  for (const [label, u] of rows)
    if (u) console.log(`    ${label.padEnd(40)} ${u.email}   ${u.password ?? '(run npm run seed)'}`);
  console.log(
    `\n  Script: docs/DEMO.md (5 minutes).  Reset the data any time with: npm run demo -- --fresh\n`,
  );
}
