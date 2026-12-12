import { randomInt } from 'node:crypto';
import { hmacHex, safeEqual } from './crypto.js';
import type { AccountStore } from './store.js';

/**
 * One-time codes for email verification, phone verification and password reset. Rules: 6 digits,
 * valid 10 minutes, at most 5 wrong tries (then the code is dead), a 60 second cooldown between sends
 * and at most 5 sends per hour. Only an HMAC of the code (bound to account and purpose) is stored,
 * so a database leak does not reveal live codes.
 */
export const OTP_TTL_MS = 10 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_COOLDOWN_MS = 60_000;
export const OTP_MAX_PER_HOUR = 5;

export type OtpPurpose = 'verify_email' | 'verify_phone' | 'reset_password';
export type OtpCheck = 'ok' | 'wrong' | 'none';

export class OtpCooldown extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Please wait before asking for another code.');
  }
}

export class OtpService {
  constructor(
    private readonly store: AccountStore,
    private readonly key: Buffer,
    private readonly now: () => Date,
  ) {}

  private hash(accountId: number, purpose: OtpPurpose, code: string) {
    return hmacHex(this.key, `${accountId}:${purpose}:${code}`);
  }

  /** Creates a fresh code (older ones stop working) and returns it for delivery. Throws OtpCooldown. */
  issue(accountId: number, purpose: OtpPurpose): string {
    const now = this.now();
    const last = this.store.latestOtp(accountId, purpose);
    if (last) {
      const wait = Date.parse(last.created_at) + OTP_COOLDOWN_MS - now.getTime();
      if (wait > 0) throw new OtpCooldown(Math.ceil(wait / 1000));
    }
    const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
    if (this.store.otpCountSince(accountId, purpose, hourAgo) >= OTP_MAX_PER_HOUR)
      throw new OtpCooldown(3600);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    this.store.consumeOtps(accountId, purpose, now.toISOString());
    this.store.insertOtp({
      accountId,
      purpose,
      codeHash: this.hash(accountId, purpose, code),
      expiresAt: new Date(now.getTime() + OTP_TTL_MS).toISOString(),
      now: now.toISOString(),
    });
    return code;
  }

  /** Checks a submitted code. A wrong code counts as an attempt; the 5th wrong one kills the code. */
  check(accountId: number, purpose: OtpPurpose, code: string): OtpCheck {
    const nowIso = this.now().toISOString();
    const row = this.store.latestOtp(accountId, purpose);
    if (!row || row.consumed_at || row.expires_at <= nowIso || row.attempts >= OTP_MAX_ATTEMPTS)
      return 'none';
    this.store.bumpOtpAttempts(row.id);
    if (!/^\d{6}$/.test(code) || !safeEqual(this.hash(accountId, purpose, code), row.code_hash)) {
      if (row.attempts + 1 >= OTP_MAX_ATTEMPTS) this.store.consumeOtp(row.id, nowIso);
      return 'wrong';
    }
    this.store.consumeOtp(row.id, nowIso);
    return 'ok';
  }
}
