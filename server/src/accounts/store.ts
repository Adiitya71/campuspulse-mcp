import type { Db } from '../db/connection.js';
import type { Role } from '../db/types.js';

/**
 * All SQL for the account tables in one place (accounts, otp_codes, refresh_tokens, login_attempts,
 * devices, totp_backup_codes). Pure data access: no hashing, no rules, no HTTP. Every statement is
 * parameterised.
 */
export interface AccountRow {
  id: number;
  user_id: number;
  email: string;
  phone: string | null;
  password_hash: string;
  requested_role: 'student' | 'organizer';
  email_verified: 0 | 1;
  phone_verified: 0 | 1;
  status: 'active' | 'suspended';
  failed_logins: number;
  locked_until: string | null;
  totp_secret_enc: string | null;
  totp_enabled: 0 | 1;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
export interface OtpRow {
  id: number;
  account_id: number;
  purpose: string;
  code_hash: string;
  expires_at: string;
  attempts: number;
  consumed_at: string | null;
  created_at: string;
}
export interface RefreshRow {
  id: number;
  account_id: number;
  family_id: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  revoked_at: string | null;
}
export interface DeviceRow {
  id: number;
  account_id: number;
  family_id: string;
  label: string;
  ip_masked: string;
  created_at: string;
  last_seen: string;
}

export class AccountStore {
  constructor(readonly db: Db) {}

  // ---- accounts ----
  byEmail(email: string): AccountRow | undefined {
    return this.db.prepare('SELECT * FROM accounts WHERE email = ?').get(email) as AccountRow | undefined;
  }
  byId(id: number): AccountRow | undefined {
    return this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined;
  }
  byUserId(userId: number): AccountRow | undefined {
    return this.db.prepare('SELECT * FROM accounts WHERE user_id = ?').get(userId) as AccountRow | undefined;
  }
  /** Creates the `users` row (random, never-revealed API key hash) and the account in one transaction. */
  create(a: {
    name: string;
    email: string;
    phone: string | null;
    passwordHash: string;
    requestedRole: 'student' | 'organizer';
    role: Role;
    emailVerified: boolean;
    unusableKeyHash: string;
    now: string;
  }): AccountRow {
    return this.db.transaction(() => {
      const u = this.db
        .prepare('INSERT INTO users (name, email, role, api_key_hash) VALUES (?, ?, ?, ?)')
        .run(a.name, a.email, a.role, a.unusableKeyHash);
      const r = this.db
        .prepare(
          `INSERT INTO accounts (user_id, email, phone, password_hash, requested_role, email_verified, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          u.lastInsertRowid,
          a.email,
          a.phone,
          a.passwordHash,
          a.requestedRole,
          a.emailVerified ? 1 : 0,
          a.now,
          a.now,
        );
      return this.byId(Number(r.lastInsertRowid))!;
    })();
  }
  /** Updates whitelisted columns only (the keys come from code, never from a request). */
  update(id: number, patch: Partial<Omit<AccountRow, 'id' | 'user_id' | 'created_at'>>, now: string): void {
    const cols = Object.keys(patch);
    if (!cols.length) return;
    const set = cols.map((c) => `${c} = @${c}`).join(', ');
    this.db
      .prepare(`UPDATE accounts SET ${set}, updated_at = @now WHERE id = @id`)
      .run({ ...patch, id, now });
  }
  setUserName(userId: number, name: string): void {
    this.db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, userId);
  }
  userRole(userId: number): Role | undefined {
    return (this.db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role: Role } | undefined)
      ?.role;
  }

  // ---- one-time codes ----
  insertOtp(o: {
    accountId: number;
    purpose: string;
    codeHash: string;
    expiresAt: string;
    now: string;
  }): void {
    this.db
      .prepare(
        'INSERT INTO otp_codes (account_id, purpose, code_hash, expires_at, created_at) VALUES (?,?,?,?,?)',
      )
      .run(o.accountId, o.purpose, o.codeHash, o.expiresAt, o.now);
  }
  latestOtp(accountId: number, purpose: string): OtpRow | undefined {
    return this.db
      .prepare('SELECT * FROM otp_codes WHERE account_id = ? AND purpose = ? ORDER BY id DESC LIMIT 1')
      .get(accountId, purpose) as OtpRow | undefined;
  }
  otpCountSince(accountId: number, purpose: string, sinceIso: string): number {
    return (
      this.db
        .prepare('SELECT COUNT(*) n FROM otp_codes WHERE account_id = ? AND purpose = ? AND created_at >= ?')
        .get(accountId, purpose, sinceIso) as { n: number }
    ).n;
  }
  consumeOtps(accountId: number, purpose: string, now: string): void {
    this.db
      .prepare(
        'UPDATE otp_codes SET consumed_at = ? WHERE account_id = ? AND purpose = ? AND consumed_at IS NULL',
      )
      .run(now, accountId, purpose);
  }
  bumpOtpAttempts(id: number): void {
    this.db.prepare('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?').run(id);
  }
  consumeOtp(id: number, now: string): void {
    this.db.prepare('UPDATE otp_codes SET consumed_at = ? WHERE id = ?').run(now, id);
  }

  // ---- refresh tokens and devices ----
  insertRefresh(r: {
    accountId: number;
    familyId: string;
    tokenHash: string;
    expiresAt: string;
    now: string;
  }): void {
    this.db
      .prepare(
        'INSERT INTO refresh_tokens (account_id, family_id, token_hash, expires_at, created_at) VALUES (?,?,?,?,?)',
      )
      .run(r.accountId, r.familyId, r.tokenHash, r.expiresAt, r.now);
  }
  refreshByHash(hash: string): RefreshRow | undefined {
    return this.db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(hash) as
      RefreshRow | undefined;
  }
  markRefreshUsed(id: number, now: string): void {
    this.db.prepare('UPDATE refresh_tokens SET used_at = ? WHERE id = ?').run(now, id);
  }
  revokeFamily(familyId: string, now: string): void {
    this.db
      .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL')
      .run(now, familyId);
    this.db.prepare('DELETE FROM devices WHERE family_id = ?').run(familyId);
  }
  revokeAllFor(accountId: number, now: string, exceptFamily?: string): void {
    const fams = this.db
      .prepare('SELECT DISTINCT family_id f FROM refresh_tokens WHERE account_id = ? AND revoked_at IS NULL')
      .all(accountId) as { f: string }[];
    for (const { f } of fams) if (f !== exceptFamily) this.revokeFamily(f, now);
  }
  familyActive(familyId: string, now: string): boolean {
    return !!this.db
      .prepare(
        'SELECT 1 FROM refresh_tokens WHERE family_id = ? AND revoked_at IS NULL AND expires_at > ? LIMIT 1',
      )
      .get(familyId, now);
  }
  insertDevice(d: {
    accountId: number;
    familyId: string;
    label: string;
    ipMasked: string;
    now: string;
  }): void {
    this.db
      .prepare(
        'INSERT INTO devices (account_id, family_id, label, ip_masked, created_at, last_seen) VALUES (?,?,?,?,?,?)',
      )
      .run(d.accountId, d.familyId, d.label, d.ipMasked, d.now, d.now);
  }
  touchDevice(familyId: string, now: string): void {
    this.db.prepare('UPDATE devices SET last_seen = ? WHERE family_id = ?').run(now, familyId);
  }
  devices(accountId: number): DeviceRow[] {
    return this.db
      .prepare('SELECT * FROM devices WHERE account_id = ? ORDER BY last_seen DESC')
      .all(accountId) as DeviceRow[];
  }
  device(accountId: number, id: number): DeviceRow | undefined {
    return this.db.prepare('SELECT * FROM devices WHERE account_id = ? AND id = ?').get(accountId, id) as
      DeviceRow | undefined;
  }

  // ---- login attempts ----
  recordAttempt(emailHash: string, ip: string, ok: boolean, now: string): void {
    this.db
      .prepare('INSERT INTO login_attempts (email_hash, ip, ok, ts) VALUES (?,?,?,?)')
      .run(emailHash, ip, ok ? 1 : 0, now);
  }
  failedFromIp(ip: string, sinceIso: string): number {
    return (
      this.db
        .prepare('SELECT COUNT(*) n FROM login_attempts WHERE ip = ? AND ok = 0 AND ts >= ?')
        .get(ip, sinceIso) as { n: number }
    ).n;
  }

  // ---- two-factor backup codes ----
  replaceBackupCodes(accountId: number, hashes: string[]): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM totp_backup_codes WHERE account_id = ?').run(accountId);
      const ins = this.db.prepare('INSERT INTO totp_backup_codes (account_id, code_hash) VALUES (?, ?)');
      for (const h of hashes) ins.run(accountId, h);
    })();
  }
  /** Marks one unused backup code as used; true if it existed. */
  useBackupCode(accountId: number, hash: string, now: string): boolean {
    return (
      this.db
        .prepare(
          'UPDATE totp_backup_codes SET used_at = ? WHERE account_id = ? AND code_hash = ? AND used_at IS NULL',
        )
        .run(now, accountId, hash).changes === 1
    );
  }
  backupCodesLeft(accountId: number): number {
    return (
      this.db
        .prepare('SELECT COUNT(*) n FROM totp_backup_codes WHERE account_id = ? AND used_at IS NULL')
        .get(accountId) as { n: number }
    ).n;
  }
}
