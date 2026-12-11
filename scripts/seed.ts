/**
 * Seeds the SQLite database with realistic demo data and writes the plain API keys
 * ONCE to .keys.local.json (gitignored). The database itself only stores key hashes.
 * Usage: npm run seed            (recreates the database file)
 */
import fs from 'node:fs';
import path from 'node:path';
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
const counts = {
  users: (db.prepare('SELECT COUNT(*) n FROM users').get() as { n: number }).n,
  venues: (db.prepare('SELECT COUNT(*) n FROM venues').get() as { n: number }).n,
  events: (db.prepare('SELECT COUNT(*) n FROM events').get() as { n: number }).n,
  registrations: (db.prepare('SELECT COUNT(*) n FROM registrations').get() as { n: number }).n,
};
db.close();

const keyFile = path.resolve(process.env.CAMPUSPULSE_KEYS_FILE || '.keys.local.json');
fs.writeFileSync(keyFile, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 });
console.log(`Seeded ${config.databasePath}:`, counts);
console.log(`Wrote ${keys.length} API keys to ${keyFile} (gitignored; do not commit).`);
console.log(
  'Demo users:',
  keys
    .filter((k, i) => k.role !== 'student' || i === 3)
    .map((k) => `${k.role}: ${k.name} (id ${k.id})`)
    .join('; '),
);
