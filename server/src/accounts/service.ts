import { randomBytes, randomUUID } from 'node:crypto';
import type { AuthConfig } from '../config.js';
import type { Repos } from '../db/repos.js';
import type { Role } from '../db/types.js';
import { writeAudit } from '../lib/audit.js';
import { logger } from '../lib/logger.js';
import { hmacHex, sha256Hex, subkey } from './crypto.js';
import { AUDIENCE, ISSUER, signJwt, verifyJwt, type JwtClaims } from './jwt.js';
import { renderCodeEmail } from './emailTemplate.js';
import { OTP_TTL_MS, OtpCooldown, OtpService, type OtpPurpose } from './otp.js';
import { dummyHash, hashPassword, passwordProblem, verifyPassword } from './passwords.js';
import type { EmailProvider, SmsProvider } from './providers.js';
import { AccountStore, type AccountRow } from './store.js';
import { decryptSecret, encryptSecret, newTotpSecret, otpauthUri, verifyTotp } from './totp.js';

/**
 * The account business rules: sign up, verify, log in, lock out, second factor, refresh-token rotation,
 * password reset, profile and devices. HTTP lives in routes.ts; SQL in store.ts. Failures that must look
 * identical to an attacker (unknown email, wrong password, locked account) all raise the same
 * AuthFailure('invalid_credentials'), so the API never confirms which emails have accounts.
 */
export const LOCK_AFTER = 5;
export const LOCK_MINUTES = 15;
const IP_FAIL_LIMIT = 20;
const MFA_TOKEN_SECONDS = 300;
const BACKUP_CODES = 8;

export class AuthFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}
const GENERIC = () =>
  new AuthFailure(
    401,
    'invalid_credentials',
    'Invalid email or password, or too many attempts. Try again later.',
  );

export interface ClientCtx {
  ip: string;
  userAgent: string;
}
export interface PublicUser {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  requested_role: 'student' | 'organizer';
  email_verified: boolean;
  phone_verified: boolean;
  totp_enabled: boolean;
}
export interface SessionResult {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  csrf: string;
  user: PublicUser;
}
export type LoginResult =
  | { kind: 'session'; session: SessionResult }
  | { kind: 'mfa_required'; mfaToken: string }
  | { kind: 'mfa_setup_required'; setupToken: string };

/** Who is calling, after a bearer token was verified. */
export interface Caller {
  account: AccountRow;
  userId: number;
  name: string;
  role: Role;
  familyId: string | undefined;
  mfa: boolean;
  typ: JwtClaims['typ'];
}

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

/** +91 numbers: accepts "9876543210", "+919876543210", "+91 98765 43210". Returns +91XXXXXXXXXX or undefined. */
export function normalizePhone(raw: string): string | undefined {
  const d = raw.replace(/[\s-]/g, '');
  const m = /^(?:\+91|91|0)?([6-9]\d{9})$/.exec(d);
  return m ? `+91${m[1]}` : undefined;
}

const maskIp = (ip: string) =>
  ip.includes(':')
    ? ip.split(':').slice(0, 2).join(':') + '::'
    : ip.split('.').slice(0, 2).join('.') + '.x.x';
export const maskEmail = (e: string) => e.replace(/^(.{2}).*(@.*)$/, '$1***$2');
export const maskPhone = (p: string) => p.replace(/^(\+91)\d{6}(\d{4})$/, '$1******$2');

function deviceLabel(ua: string): string {
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Chrome\//.test(ua)
      ? 'Chrome'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad/.test(ua)
          ? 'iOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'unknown OS';
  return `${browser} on ${os}`;
}

export class AccountService {
  readonly store: AccountStore;
  readonly otp: OtpService;
  private readonly jwtKey: Buffer;
  private readonly csrfKey: Buffer;
  private readonly otpKey: Buffer;
  private readonly totpKey: Buffer;

  constructor(
    private readonly repos: Repos,
    private readonly cfg: AuthConfig,
    private readonly mail: { email: EmailProvider; sms: SmsProvider },
    private readonly now: () => Date = () => new Date(),
  ) {
    this.store = new AccountStore(repos.db);
    this.jwtKey = subkey(cfg.secret, 'jwt');
    this.csrfKey = subkey(cfg.secret, 'csrf');
    this.otpKey = subkey(cfg.secret, 'otp');
    this.totpKey = subkey(cfg.secret, 'totp');
    this.otp = new OtpService(this.store, this.otpKey, now);
  }

  private iso = () => this.now().toISOString();
  private audit(userId: number | null, tool: string, outcome: string, args: Record<string, unknown> = {}) {
    writeAudit(this.repos, {
      userId,
      tool: `auth.${tool}`,
      args,
      outcome,
      requestId: randomUUID(),
      ts: this.now(),
    });
  }
  private user(a: AccountRow): PublicUser {
    const u = this.repos.getUser(a.user_id)!;
    return {
      id: u.id,
      name: u.name,
      email: a.email,
      phone: a.phone,
      role: u.role,
      requested_role: a.requested_role,
      email_verified: a.email_verified === 1,
      phone_verified: a.phone_verified === 1,
      totp_enabled: a.totp_enabled === 1,
    };
  }

  // ------------------------------------------------------------------ sign up and verification
  /** Always looks the same to the caller whether or not the email was already registered. */
  async signup(input: {
    name: string;
    email: string;
    phone: string;
    password: string;
    requestedRole: 'student' | 'organizer';
  }) {
    const email = normalizeEmail(input.email);
    const domains = this.cfg.emailDomains;
    if (domains.length && !domains.includes(email.split('@')[1] ?? ''))
      throw new AuthFailure(
        400,
        'email_domain',
        `Use your college email (${domains.map((d) => '@' + d).join(', ')}).`,
      );
    const phone = normalizePhone(input.phone);
    if (!phone)
      throw new AuthFailure(
        400,
        'invalid_phone',
        'Enter a valid Indian mobile number (+91 followed by 10 digits).',
      );
    const problem = passwordProblem(input.password, { email, name: input.name });
    if (problem) throw new AuthFailure(400, 'weak_password', problem);
    const passwordHash = await hashPassword(input.password); // also for existing emails: same timing
    const existing = this.store.byEmail(email);
    if (existing) {
      await this.mail.email.send({
        to: email,
        subject: 'CampusPulse sign-up',
        text: 'Someone used this email to sign up, but you already have a CampusPulse account. If it was you, log in or use "Forgot password". If not, ignore this message.',
      });
      this.audit(existing.user_id, 'signup', 'duplicate');
      return;
    }
    const account = this.store.create({
      name: input.name.trim(),
      email,
      phone,
      passwordHash,
      requestedRole: input.requestedRole,
      role: 'student', // an organizer request is only a request; an admin approves it (M3)
      emailVerified: false,
      unusableKeyHash: sha256Hex(randomBytes(32).toString('hex')),
      now: this.iso(),
    });
    this.audit(account.user_id, 'signup', 'ok', { requested_role: input.requestedRole });
    await this.sendCode(account, 'verify_email');
  }

  /** Creates an already verified account (used by the seed script for demo users). */
  async createVerified(a: { userId: number; email: string; password: string }): Promise<void> {
    const now = this.iso();
    this.repos.db
      .prepare(
        `INSERT INTO accounts (user_id, email, password_hash, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`,
      )
      .run(a.userId, normalizeEmail(a.email), await hashPassword(a.password), now, now);
  }

  /** Issues and delivers a code. Cooldown errors are swallowed for public endpoints (no oracle). */
  async sendCode(
    account: AccountRow,
    purpose: OtpPurpose,
    opts: { throwCooldown?: boolean } = {},
  ): Promise<void> {
    let code: string;
    try {
      code = this.otp.issue(account.id, purpose);
    } catch (e) {
      if (e instanceof OtpCooldown && opts.throwCooldown)
        throw new AuthFailure(429, 'cooldown', e.message, e.retryAfterSeconds);
      if (e instanceof OtpCooldown) return;
      throw e;
    }
    const what = {
      verify_email: 'verify your email',
      verify_phone: 'verify your phone',
      reset_password: 'reset your password',
    }[purpose];
    const mail = renderCodeEmail({
      code,
      purpose: what,
      expiresAt: new Date(this.now().getTime() + OTP_TTL_MS),
      timeZone: this.cfg.timezone,
      minutes: OTP_TTL_MS / 60_000,
    });
    const text = `CampusPulse: your code to ${what} is ${code}. It expires in ${OTP_TTL_MS / 60_000} minutes. Never share it.`;
    try {
      if (purpose === 'verify_phone') {
        if (!account.phone) throw new AuthFailure(400, 'no_phone', 'Add a phone number first.');
        await this.mail.sms.send({ to: account.phone, text });
      } else await this.mail.email.send({ to: account.email, ...mail });
    } catch (e) {
      if (e instanceof AuthFailure) throw e;
      logger.error('otp delivery failed', { purpose, accountId: account.id, error: String(e) });
    }
  }

  /** Sends a plain notification email to a user's account address. Never throws: mail is best effort. */
  async emailUser(userId: number, subject: string, text: string): Promise<void> {
    const a = this.store.byUserId(userId);
    if (!a || a.status !== 'active') return;
    try {
      await this.mail.email.send({ to: a.email, subject, text });
    } catch (e) {
      logger.error('notification email failed', { userId, error: String(e) });
    }
  }

  /**
   * Delivers one queued message (outbox worker). Unlike `emailUser` this THROWS on a provider failure, so
   * the queue can retry; a missing, suspended or deleted account is not an error (nothing to deliver to).
   */
  async deliver(
    channel: 'email' | 'sms',
    userId: number | null,
    subject: string,
    body: string,
  ): Promise<void> {
    const a = userId == null ? undefined : this.store.byUserId(userId);
    if (!a || a.status !== 'active' || (a as { deleted_at?: string | null }).deleted_at) return;
    if (channel === 'email') await this.mail.email.send({ to: a.email, subject, text: body });
    else if (a.phone && a.phone_verified) await this.mail.sms.send({ to: a.phone, text: body.slice(0, 300) });
  }

  async resendEmailCode(email: string): Promise<void> {
    const a = this.store.byEmail(normalizeEmail(email));
    if (a && !a.email_verified) await this.sendCode(a, 'verify_email');
  }

  verifyEmail(email: string, code: string): void {
    const a = this.store.byEmail(normalizeEmail(email));
    const r = a && !a.email_verified ? this.otp.check(a.id, 'verify_email', code) : 'none';
    if (r !== 'ok' || !a) {
      this.audit(a?.user_id ?? null, 'verify_email', 'fail');
      throw new AuthFailure(400, 'invalid_code', 'That code is wrong or has expired.');
    }
    this.store.update(a.id, { email_verified: 1 }, this.iso());
    this.audit(a.user_id, 'verify_email', 'ok');
  }

  async sendPhoneCode(c: Caller): Promise<void> {
    await this.sendCode(c.account, 'verify_phone', { throwCooldown: true });
  }
  verifyPhone(c: Caller, code: string): void {
    if (this.otp.check(c.account.id, 'verify_phone', code) !== 'ok')
      throw new AuthFailure(400, 'invalid_code', 'That code is wrong or has expired.');
    this.store.update(c.account.id, { phone_verified: 1 }, this.iso());
    this.audit(c.userId, 'verify_phone', 'ok');
  }

  // ------------------------------------------------------------------ login
  async login(emailRaw: string, password: string, ctx: ClientCtx): Promise<LoginResult> {
    const email = normalizeEmail(emailRaw);
    const emailHash = sha256Hex(email);
    const now = this.now();
    const tenMinAgo = new Date(now.getTime() - 600_000).toISOString();
    if (this.store.failedFromIp(ctx.ip, tenMinAgo) >= IP_FAIL_LIMIT)
      throw new AuthFailure(
        429,
        'too_many_attempts',
        'Too many attempts from this network. Try again in a few minutes.',
        600,
      );

    const a = this.store.byEmail(email);
    const locked = !!a?.locked_until && a.locked_until > now.toISOString();
    const ok = await verifyPassword(password, a?.password_hash ?? (await dummyHash()));
    if (!a || !ok || locked) {
      this.store.recordAttempt(emailHash, ctx.ip, false, now.toISOString());
      if (a && !locked) this.registerFailure(a);
      this.audit(a?.user_id ?? null, 'login', locked ? 'locked' : 'fail', { ip: maskIp(ctx.ip) });
      throw GENERIC();
    }
    this.store.recordAttempt(emailHash, ctx.ip, true, now.toISOString());
    if (a.status === 'suspended') {
      this.audit(a.user_id, 'login', 'suspended');
      throw new AuthFailure(403, 'account_suspended', 'This account is suspended. Contact an administrator.');
    }
    if (!a.email_verified) throw new AuthFailure(403, 'email_not_verified', 'Verify your email first.');
    this.store.update(a.id, { failed_logins: 0, locked_until: null }, now.toISOString());

    const role = this.store.userRole(a.user_id)!;
    if (a.totp_enabled) return { kind: 'mfa_required', mfaToken: this.shortToken(a, 'mfa') };
    if (role === 'admin') return { kind: 'mfa_setup_required', setupToken: this.shortToken(a, 'mfa_setup') };
    return { kind: 'session', session: await this.issueSession(a, ctx, false) };
  }

  private registerFailure(a: AccountRow) {
    const failed = a.failed_logins + 1;
    if (failed >= LOCK_AFTER) {
      const until = new Date(this.now().getTime() + LOCK_MINUTES * 60_000).toISOString();
      this.store.update(a.id, { failed_logins: 0, locked_until: until }, this.iso());
      this.audit(a.user_id, 'lockout', 'locked', { minutes: LOCK_MINUTES });
    } else this.store.update(a.id, { failed_logins: failed }, this.iso());
  }

  /** Second step of login: a TOTP code or a one-time backup code. Wrong codes count toward the lockout. */
  async completeMfa(mfaToken: string, code: string, ctx: ClientCtx): Promise<SessionResult> {
    const claims = verifyJwt(this.jwtKey, mfaToken, 'mfa', Math.floor(this.now().getTime() / 1000));
    const a = claims ? this.store.byId(Number(claims.sub)) : undefined;
    if (!a || !a.totp_enabled) throw GENERIC();
    if (a.locked_until && a.locked_until > this.iso()) throw GENERIC();
    if (!this.checkSecondFactor(a, code)) {
      this.registerFailure(a);
      this.audit(a.user_id, 'login_2fa', 'fail', { ip: maskIp(ctx.ip) });
      throw new AuthFailure(401, 'invalid_code', 'That code is wrong. Try again.');
    }
    this.store.update(a.id, { failed_logins: 0 }, this.iso());
    this.audit(a.user_id, 'login_2fa', 'ok');
    return this.issueSession(a, ctx, true);
  }

  private checkSecondFactor(a: AccountRow, code: string): boolean {
    const clean = code.trim();
    if (/^\d{6}$/.test(clean) && a.totp_secret_enc)
      return verifyTotp(
        decryptSecret(this.totpKey, a.totp_secret_enc),
        clean,
        Math.floor(this.now().getTime() / 1000),
      );
    if (/^[a-f0-9]{5}-?[a-f0-9]{5}$/i.test(clean))
      return this.store.useBackupCode(a.id, this.backupHash(clean), this.iso());
    return false;
  }
  private backupHash = (code: string) =>
    hmacHex(this.otpKey, 'backup:' + code.toLowerCase().replace('-', ''));

  private shortToken(a: AccountRow, typ: 'mfa' | 'mfa_setup'): string {
    return this.sign(a, typ, MFA_TOKEN_SECONDS);
  }

  // ------------------------------------------------------------------ tokens and sessions
  private sign(a: AccountRow, typ: JwtClaims['typ'], ttl: number, extra: Partial<JwtClaims> = {}): string {
    const iat = Math.floor(this.now().getTime() / 1000);
    // sub is the account id for short tokens and the *user* id for access tokens (what MCP tools key on).
    return signJwt(this.jwtKey, {
      iss: ISSUER,
      aud: AUDIENCE,
      sub: String(typ === 'access' ? a.user_id : a.id),
      typ,
      iat,
      exp: iat + ttl,
      jti: randomUUID(),
      ...extra,
    });
  }

  private async issueSession(a: AccountRow, ctx: ClientCtx, mfa: boolean): Promise<SessionResult> {
    const familyId = randomUUID();
    const refreshToken = this.newRefresh(a, familyId);
    this.store.insertDevice({
      accountId: a.id,
      familyId,
      label: deviceLabel(ctx.userAgent),
      ipMasked: maskIp(ctx.ip),
      now: this.iso(),
    });
    this.audit(a.user_id, 'session', 'created', { device: deviceLabel(ctx.userAgent) });
    return this.sessionFor(a, familyId, refreshToken, mfa);
  }

  private newRefresh(a: AccountRow, familyId: string): string {
    const token = 'cpr_' + randomBytes(32).toString('base64url');
    const expires = new Date(this.now().getTime() + this.cfg.refreshTtlDays * 86_400_000).toISOString();
    this.store.insertRefresh({
      accountId: a.id,
      familyId,
      tokenHash: sha256Hex(token),
      expiresAt: expires,
      now: this.iso(),
    });
    return token;
  }

  private sessionFor(a: AccountRow, familyId: string, refreshToken: string, mfa: boolean): SessionResult {
    return {
      accessToken: this.sign(a, 'access', this.cfg.accessTtlSeconds, { sid: familyId, mfa }),
      expiresIn: this.cfg.accessTtlSeconds,
      refreshToken,
      csrf: this.csrfFor(familyId),
      user: this.user(a),
    };
  }

  csrfFor = (familyId: string) => hmacHex(this.csrfKey, familyId);

  /** The family a refresh token belongs to (for the CSRF check), without using the token up. */
  familyOf(refreshToken: string): string | undefined {
    return this.store.refreshByHash(sha256Hex(refreshToken))?.family_id;
  }

  /**
   * Rotates a refresh token. Each token works once. Presenting one that was already used means it was
   * copied: the whole family (every token and the device) is revoked and the caller must log in again.
   */
  refresh(refreshToken: string): SessionResult {
    const nowIso = this.iso();
    const row = this.store.refreshByHash(sha256Hex(refreshToken));
    if (!row || row.revoked_at || row.expires_at <= nowIso)
      throw new AuthFailure(401, 'invalid_session', 'Please log in again.');
    const a = this.store.byId(row.account_id);
    if (!a || a.status !== 'active') throw new AuthFailure(401, 'invalid_session', 'Please log in again.');
    if (row.used_at) {
      this.store.revokeFamily(row.family_id, nowIso);
      this.audit(a.user_id, 'refresh', 'reuse_detected');
      logger.warn('refresh token reuse detected: family revoked', { accountId: a.id });
      throw new AuthFailure(401, 'invalid_session', 'Please log in again.');
    }
    return this.repos.db.transaction(() => {
      this.store.markRefreshUsed(row.id, nowIso);
      const next = this.newRefresh(a, row.family_id);
      this.store.touchDevice(row.family_id, nowIso);
      return this.sessionFor(a, row.family_id, next, a.totp_enabled === 1);
    })();
  }

  logout(refreshToken: string | undefined): void {
    const row = refreshToken ? this.store.refreshByHash(sha256Hex(refreshToken)) : undefined;
    if (row) {
      this.store.revokeFamily(row.family_id, this.iso());
      this.audit(this.store.byId(row.account_id)?.user_id ?? null, 'logout', 'ok');
    }
  }

  /** Verifies a bearer token of the given kind and loads the caller. Undefined when anything is off. */
  authenticate(token: string, types: Array<JwtClaims['typ']> = ['access']): Caller | undefined {
    const nowSec = Math.floor(this.now().getTime() / 1000);
    for (const typ of types) {
      const c = verifyJwt(this.jwtKey, token, typ, nowSec);
      if (!c) continue;
      const a = typ === 'access' ? this.store.byUserId(Number(c.sub)) : this.store.byId(Number(c.sub));
      const user = a && this.repos.getUser(a.user_id);
      if (!a || !user || a.status !== 'active') return undefined;
      if (typ === 'access' && (!c.sid || !this.store.familyActive(c.sid, this.iso()))) return undefined;
      return {
        account: a,
        userId: user.id,
        name: user.name,
        role: user.role,
        familyId: c.sid,
        mfa: c.mfa === true,
        typ,
      };
    }
    return undefined;
  }

  // ------------------------------------------------------------------ password reset and change
  async forgotPassword(email: string): Promise<void> {
    const a = this.store.byEmail(normalizeEmail(email));
    if (a && a.status === 'active') await this.sendCode(a, 'reset_password');
    this.audit(a?.user_id ?? null, 'forgot', 'requested');
  }

  async resetPassword(email: string, code: string, newPassword: string): Promise<void> {
    const a = this.store.byEmail(normalizeEmail(email));
    const r = a ? this.otp.check(a.id, 'reset_password', code) : 'none';
    if (!a || r !== 'ok') throw new AuthFailure(400, 'invalid_code', 'That code is wrong or has expired.');
    const problem = passwordProblem(newPassword, { email: a.email });
    if (problem) throw new AuthFailure(400, 'weak_password', problem);
    this.store.update(
      a.id,
      {
        password_hash: await hashPassword(newPassword),
        failed_logins: 0,
        locked_until: null,
        email_verified: 1,
      },
      this.iso(),
    );
    this.store.revokeAllFor(a.id, this.iso()); // every device must log in again
    this.audit(a.user_id, 'reset_password', 'ok');
  }

  async changePassword(c: Caller, current: string, next: string): Promise<void> {
    if (!(await verifyPassword(current, c.account.password_hash)))
      throw new AuthFailure(403, 'wrong_password', 'Your current password is wrong.');
    const problem = passwordProblem(next, { email: c.account.email });
    if (problem) throw new AuthFailure(400, 'weak_password', problem);
    this.store.update(c.account.id, { password_hash: await hashPassword(next) }, this.iso());
    this.store.revokeAllFor(c.account.id, this.iso(), c.familyId); // keep this device signed in
    this.audit(c.userId, 'change_password', 'ok');
  }

  // ------------------------------------------------------------------ profile and devices
  me(c: Caller): PublicUser & { backup_codes_left: number } {
    return { ...this.user(c.account), backup_codes_left: this.store.backupCodesLeft(c.account.id) };
  }

  updateProfile(c: Caller, patch: { name?: string; phone?: string }): PublicUser {
    const now = this.iso();
    if (patch.name) this.store.setUserName(c.userId, patch.name.trim());
    if (patch.phone !== undefined) {
      const phone = normalizePhone(patch.phone);
      if (!phone) throw new AuthFailure(400, 'invalid_phone', 'Enter a valid Indian mobile number.');
      if (phone !== c.account.phone) this.store.update(c.account.id, { phone, phone_verified: 0 }, now);
    }
    this.audit(c.userId, 'update_profile', 'ok');
    return this.user(this.store.byId(c.account.id)!);
  }

  devices(c: Caller) {
    return this.store.devices(c.account.id).map((d) => ({
      id: d.id,
      label: d.label,
      ip: d.ip_masked,
      created_at: d.created_at,
      last_seen: d.last_seen,
      current: d.family_id === c.familyId,
    }));
  }
  revokeDevice(c: Caller, id: number): void {
    const d = this.store.device(c.account.id, id); // scoped to the caller: no one can revoke another account's device
    if (!d) throw new AuthFailure(404, 'not_found', 'No such session.');
    this.store.revokeFamily(d.family_id, this.iso());
    this.audit(c.userId, 'revoke_device', 'ok');
  }

  // ------------------------------------------------------------------ two-factor
  async totpSetup(c: Caller): Promise<{ secret: string; otpauth: string }> {
    if (c.account.totp_enabled) throw new AuthFailure(409, 'already_enabled', 'Two-factor is already on.');
    const secret = newTotpSecret();
    this.store.update(c.account.id, { totp_secret_enc: encryptSecret(this.totpKey, secret) }, this.iso());
    return { secret, otpauth: otpauthUri(secret, c.account.email) };
  }

  /** Confirms the first code, turns 2FA on and returns 8 one-time backup codes (shown once). */
  async totpEnable(
    c: Caller,
    code: string,
    ctx: ClientCtx,
  ): Promise<{ backupCodes: string[]; session?: SessionResult }> {
    const a = this.store.byId(c.account.id)!;
    if (a.totp_enabled || !a.totp_secret_enc)
      throw new AuthFailure(409, 'not_in_setup', 'Start the setup first.');
    if (
      !verifyTotp(
        decryptSecret(this.totpKey, a.totp_secret_enc),
        code.trim(),
        Math.floor(this.now().getTime() / 1000),
      )
    )
      throw new AuthFailure(400, 'invalid_code', 'That code is wrong. Check the time on your phone.');
    const codes = Array.from({ length: BACKUP_CODES }, () => randomBytes(5).toString('hex'));
    this.store.replaceBackupCodes(a.id, codes.map(this.backupHash));
    this.store.update(a.id, { totp_enabled: 1 }, this.iso());
    this.audit(a.user_id, '2fa_enable', 'ok');
    const display = codes.map((x) => `${x.slice(0, 5)}-${x.slice(5)}`);
    // Coming from the forced admin setup: finish the login now.
    if (c.typ === 'mfa_setup')
      return { backupCodes: display, session: await this.issueSession(this.store.byId(a.id)!, ctx, true) };
    return { backupCodes: display };
  }

  async totpDisable(c: Caller, password: string, code: string): Promise<void> {
    if (c.role === 'admin')
      throw new AuthFailure(403, 'mfa_mandatory', 'Two-factor is mandatory for administrators.');
    if (
      !(await verifyPassword(password, c.account.password_hash)) ||
      !this.checkSecondFactor(c.account, code)
    )
      throw new AuthFailure(403, 'wrong_credentials', 'Password or code is wrong.');
    this.store.update(c.account.id, { totp_enabled: 0, totp_secret_enc: null }, this.iso());
    this.store.replaceBackupCodes(c.account.id, []);
    this.audit(c.userId, '2fa_disable', 'ok');
  }
}
