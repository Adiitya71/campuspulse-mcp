import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { MIN_PASSWORD_LENGTH, passwordScore } from './strength.js';

export { MIN_PASSWORD_LENGTH, passwordScore };

/**
 * Password hashing with argon2id (Node's built-in crypto.argon2, no native add-on to install).
 * Parameters follow the OWASP minimum for argon2id: 19 MiB memory, 2 passes, 1 lane. The result is
 * stored as a PHC string ($argon2id$v=19$m=..,t=..,p=..$salt$hash) so the parameters can be raised later
 * and old hashes still verify. Also holds the password policy (min 10 chars) and the strength score used
 * by the sign-up meter.
 */
const argon2Async = promisify(argon2) as (
  alg: 'argon2id',
  p: {
    message: Buffer;
    nonce: Buffer;
    parallelism: number;
    tagLength: number;
    memory: number;
    passes: number;
  },
) => Promise<Buffer>;

const PARAMS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const tag = await argon2Async('argon2id', { message: Buffer.from(password), nonce: salt, ...PARAMS });
  const { memory: m, passes: t, parallelism: p } = PARAMS;
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${salt.toString('base64')}$${tag.toString('base64')}`;
}

export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(phc);
  if (!m) return false;
  const expected = Buffer.from(m[5]!, 'base64');
  const tag = await argon2Async('argon2id', {
    message: Buffer.from(password),
    nonce: Buffer.from(m[4]!, 'base64'),
    memory: Number(m[1]),
    passes: Number(m[2]),
    parallelism: Number(m[3]),
    tagLength: expected.length,
  });
  return tag.length === expected.length && timingSafeEqual(tag, expected);
}

/** A real hash of a random password, verified against when the account does not exist (same timing). */
let dummy: Promise<string> | undefined;
export const dummyHash = (): Promise<string> => (dummy ??= hashPassword(randomBytes(12).toString('hex')));

export const MAX_PASSWORD_LENGTH = 128;

/** Returns a human-readable problem, or undefined when the password is acceptable. */
export function passwordProblem(pw: string, ctx: { email?: string; name?: string } = {}): string | undefined {
  if (pw.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (pw.length > MAX_PASSWORD_LENGTH) return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  const low = pw.toLowerCase();
  const local = ctx.email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && low.includes(local))
    return 'Do not include your email name in the password.';
  if (passwordScore(pw) < 2) return 'Too easy to guess. Add more words, digits or symbols.';
  return undefined;
}
