import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { createProviders } from '../../server/src/accounts/providers.js';
import { AccountService } from '../../server/src/accounts/service.js';
import { loadConfig } from '../../server/src/config.js';
import { openDatabase } from '../../server/src/db/connection.js';
import { Repos } from '../../server/src/db/repos.js';
import { seedDatabase } from '../../server/src/db/seedData.js';

/** Isolated database + key file used by smoke/e2e runs (gitignored), so demo data is untouched. */
export const SMOKE_DB = path.resolve('data/smoke.db');
export const SMOKE_KEYS = path.resolve('data/smoke.keys.json');

/** Points this process (and the stdio servers it spawns) at the isolated database. */
export function useSmokeEnv(): void {
  process.env.LOG_SILENT = '1';
  process.env.DATABASE_PATH = SMOKE_DB;
  process.env.CAMPUSPULSE_KEYS_FILE = SMOKE_KEYS;
  process.env.LLM_PROVIDER = 'mock';
  process.env.WEATHER_DISABLED = process.env.SMOKE_LIVE_WEATHER === '1' ? '0' : '1';
}

/** Recreates the isolated database with fresh seed data and keys. */
export async function reseed(): Promise<void> {
  const cfg = loadConfig();
  for (const f of [SMOKE_DB, `${SMOKE_DB}-wal`, `${SMOKE_DB}-shm`, SMOKE_KEYS]) fs.rmSync(f, { force: true });
  const db = openDatabase(SMOKE_DB);
  const keys = seedDatabase(new Repos(db), {
    now: new Date(),
    lat: cfg.campus.lat,
    lon: cfg.campus.lon,
    timezone: cfg.campus.timezone,
  });
  // Verified login accounts for every seeded user, as `npm run seed` does (random passwords, kept in the keys file).
  const accounts = new AccountService(new Repos(db), cfg.auth, createProviders(cfg.auth));
  const withPasswords = [];
  for (const k of keys) {
    const password = `Demo-${randomBytes(6).toString('hex')}-Cp1`;
    await accounts.createVerified({ userId: k.id, email: k.email, password });
    withPasswords.push({ ...k, password });
  }
  db.close();
  fs.writeFileSync(SMOKE_KEYS, JSON.stringify(withPasswords), { mode: 0o600 });
}

/** Asks the OS for a free local port. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}
