import fs from 'node:fs';
import path from 'node:path';

export interface LocalKey {
  id: number;
  name: string;
  role: 'student' | 'organizer' | 'admin';
  api_key: string;
}

/** Reads the seeded keys from .keys.local.json (created by `npm run seed`). */
export function loadLocalKeys(file = path.resolve('.keys.local.json')): LocalKey[] {
  if (!fs.existsSync(file)) throw new Error('No .keys.local.json found. Run `npm run seed` first.');
  return JSON.parse(fs.readFileSync(file, 'utf8')) as LocalKey[];
}

/** First seeded key for a role (the demo personas). */
export function keyForRole(role: LocalKey['role'], keys = loadLocalKeys()): LocalKey {
  const k = keys.find((x) => x.role === role);
  if (!k) throw new Error(`No seeded ${role} key`);
  return k;
}
