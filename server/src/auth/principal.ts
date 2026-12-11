import type { AuthInfo } from '@modelcontextprotocol/server';
import type { Repos } from '../db/repos.js';
import { ROLES, type Role } from '../db/types.js';
import { API_KEY_PREFIX, hashApiKey, hashesEqual } from './apiKeys.js';

/** The authenticated caller, resolved once per request (HTTP) or per process (stdio). */
export interface Principal {
  userId: number;
  name: string;
  role: Role;
}

/**
 * Resolves an API key to a user. Every stored hash is compared in constant time
 * and the loop never exits early, so timing does not reveal which (if any) user matched.
 * Returns undefined for unknown, missing or malformed keys.
 */
export function resolveApiKey(repos: Repos, key: string | undefined): Principal | undefined {
  if (!key || key.length > 256 || !key.startsWith(API_KEY_PREFIX)) return undefined;
  const candidate = hashApiKey(key);
  let match: Principal | undefined;
  for (const u of repos.listUsers()) {
    if (hashesEqual(candidate, u.api_key_hash) && !match) {
      match = { userId: u.id, name: u.name, role: u.role };
    }
  }
  return match;
}

/** Packs a principal into the SDK's AuthInfo (so it travels with the HTTP request). */
export function toAuthInfo(token: string, p: Principal): AuthInfo {
  return { token, clientId: `user:${p.userId}`, scopes: [`role:${p.role}`], extra: { principal: p } };
}

/** Extracts and type-checks the principal placed in AuthInfo by `toAuthInfo`. */
export function principalFromAuthInfo(info: AuthInfo | undefined): Principal | undefined {
  const p = info?.extra?.principal as Partial<Principal> | undefined;
  if (!p || typeof p.userId !== 'number' || typeof p.name !== 'string') return undefined;
  if (!ROLES.includes(p.role as Role)) return undefined;
  return { userId: p.userId, name: p.name, role: p.role as Role };
}
