/**
 * Seeds the SQLite database with realistic demo data and writes the plain API keys
 * ONCE to .keys.local.json (gitignored). The database itself only stores key hashes.
 * Usage: npm run seed            (recreates the database file)
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createProviders } from '../server/src/accounts/providers.js';
import { AccountService } from '../server/src/accounts/service.js';
import { loadConfig } from '../server/src/config.js';
import { openDatabase } from '../server/src/db/connection.js';
import { Repos } from '../server/src/db/repos.js';
import { seedDatabase } from '../server/src/db/seedData.js';

const config = loadConfig();
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(config.databasePath + suffix, { force: true });

const db = openDatabase(config.databasePath);
const keys = seedDatabase(new Repos(db), {
  now: new Date(),
  lat: config.campus.lat,
  lon: config.campus.lon,
  timezone: config.campus.timezone,
});
// Every demo user also gets a verified login account (v2). Passwords are random per user unless
// DEMO_PASSWORD is set; they are written to the gitignored keys file next to the API keys, never printed.
const accounts = new AccountService(new Repos(db), config.auth, createProviders(config.auth));
const passwords = new Map<number, string>();
for (const k of keys) {
  const password = process.env.DEMO_PASSWORD || `Demo-${randomBytes(6).toString('hex')}-Cp1`;
  await accounts.createVerified({ userId: k.id, email: k.email, password });
  passwords.set(k.id, password);
}
const counts = {
  users: (db.prepare('SELECT COUNT(*) n FROM users').get() as { n: number }).n,
  venues: (db.prepare('SELECT COUNT(*) n FROM venues').get() as { n: number }).n,
  events: (db.prepare('SELECT COUNT(*) n FROM events').get() as { n: number }).n,
  registrations: (db.prepare('SELECT COUNT(*) n FROM registrations').get() as { n: number }).n,
};
db.close();

const keyFile = path.resolve(process.env.CAMPUSPULSE_KEYS_FILE || '.keys.local.json');
fs.writeFileSync(
  keyFile,
  JSON.stringify(
    keys.map((k) => ({ ...k, password: passwords.get(k.id) })),
    null,
    2,
  ) + '\n',
  { mode: 0o600 },
);
console.log(`Seeded ${config.databasePath}:`, counts);
console.log(`Wrote ${keys.length} API keys and login passwords to ${keyFile} (gitignored; do not commit).`);
console.log(
  'Log in with a demo email and the password from that file. Admins must set up two-factor on first login.',
);
console.log(
  'Demo users:',
  keys
    .filter((k, i) => k.role !== 'student' || i === 3)
    .map((k) => `${k.role}: ${k.name} (id ${k.id})`)
    .join('; '),
);
