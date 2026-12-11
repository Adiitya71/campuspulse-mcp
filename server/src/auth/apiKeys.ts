import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Prefix makes leaked keys easy to recognise (and to grep for in the secret-scan test). */
export const API_KEY_PREFIX = 'cp_live_';

/** Generates a high-entropy API key (32 random bytes, base64url). */
export function generateApiKey(): string {
  return API_KEY_PREFIX + randomBytes(32).toString('base64url');
}

/**
 * SHA-256 hex digest of the key. A fast hash is appropriate here because keys are
 * 256-bit random values (not low-entropy passwords), so brute force is infeasible.
 */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** Constant-time comparison of two hex digests of equal length. */
export function hashesEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}
