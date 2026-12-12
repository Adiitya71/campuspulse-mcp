import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Small crypto helpers shared by the account code. One master secret (AUTH_SECRET) is split into
 * independent purpose keys with HMAC, so a value made for one purpose (say an OTP hash) can never be
 * replayed as another (say a JWT signature).
 */
export const subkey = (secret: string, purpose: string): Buffer =>
  createHmac('sha256', secret).update(`campuspulse:${purpose}`).digest();

export const hmacHex = (key: Buffer, data: string): string =>
  createHmac('sha256', key).update(data).digest('hex');

export const sha256Hex = (data: string): string => createHash('sha256').update(data, 'utf8').digest('hex');

/** Constant-time string comparison (length differences are not secret here: all values are fixed-length). */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export const b64url = (b: Buffer | string): string => Buffer.from(b).toString('base64url');
