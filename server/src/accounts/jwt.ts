import { createHmac } from 'node:crypto';
import { b64url, safeEqual } from './crypto.js';

/**
 * Minimal HS256 JSON Web Token (about 40 lines, so it is easy to explain). Only HS256 is ever accepted:
 * the header's `alg` is checked, never trusted, which blocks the classic `alg: none` and key-confusion
 * attacks. Verification checks signature, issuer, audience, expiry and the `typ` claim (purpose), so a
 * short-lived "mfa" token can never be used as an access token.
 */
export interface JwtClaims {
  iss: string;
  aud: string;
  sub: string;
  typ: 'access' | 'mfa' | 'mfa_setup';
  iat: number;
  exp: number;
  jti: string;
  /** Session family (links an access token to its refresh-token family and device). */
  sid?: string;
  /** True when this session passed a second factor. */
  mfa?: boolean;
}

export const ISSUER = 'campuspulse';
export const AUDIENCE = 'campuspulse-api';

const sign = (key: Buffer, input: string) => b64url(createHmac('sha256', key).update(input).digest());

export function signJwt(key: Buffer, claims: JwtClaims): string {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(claims));
  return `${head}.${body}.${sign(key, `${head}.${body}`)}`;
}

export function verifyJwt(
  key: Buffer,
  token: string,
  typ: JwtClaims['typ'],
  nowSeconds: number,
): JwtClaims | undefined {
  const parts = token.split('.');
  if (parts.length !== 3 || token.length > 2048) return undefined;
  const [head, body, sig] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as { alg?: string };
    if (header.alg !== 'HS256') return undefined;
    if (!safeEqual(sig, sign(key, `${head}.${body}`))) return undefined;
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as JwtClaims;
    if (c.iss !== ISSUER || c.aud !== AUDIENCE || c.typ !== typ) return undefined;
    if (typeof c.exp !== 'number' || c.exp <= nowSeconds || typeof c.sub !== 'string') return undefined;
    return c;
  } catch {
    return undefined;
  }
}
