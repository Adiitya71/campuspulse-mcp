import type { AppDeps } from '../context.js';
import { ConflictError, ForbiddenError } from '../lib/errors.js';
import { cancelUserRegistration } from '../tools/cancelRegistration.js';
import { revokeFeedToken } from './calendar.js';

/**
 * Data privacy. `exportMyData` returns everything the system holds about one user as a JSON document (their
 * own data only; never password hashes, secrets or other people's details). `deleteMyAccount` is a SOFT
 * delete: the account is switched off at once (login impossible, every session revoked, registrations cancelled
 * so seats and the waitlist move on) but the rows stay for RETENTION_DAYS, so a mistake can be undone by an
 * admin. `purgeDeleted` (a daily job) then anonymizes what is left: the name, the email, the phone, the
 * password hash and every personal row are removed, while event history keeps a "Deleted user" row so counts
 * and foreign keys stay correct.
 */
export const RETENTION_DAYS = 30;

export function exportMyData(deps: AppDeps, userId: number) {
  const db = deps.repos.db;
  const user = deps.repos.getUser(userId);
  const acc = deps.accounts.store.byUserId(userId);
  const all = <T>(sql: string) => db.prepare(sql).all(userId) as T[];
  return {
    exported_at: deps.now().toISOString(),
    user: user ? { id: user.id, name: user.name, role: user.role } : null,
    account: acc
      ? {
          email: acc.email,
          phone: acc.phone,
          email_verified: !!acc.email_verified,
          phone_verified: !!acc.phone_verified,
          two_factor: !!acc.totp_enabled,
          created_at: acc.created_at,
        }
      : null,
    registrations: all(
      `SELECT r.event_id, e.title, e.starts_at, r.created_at AS registered_at FROM registrations r JOIN events e ON e.id = r.event_id WHERE r.user_id = ? ORDER BY e.starts_at`,
    ),
    waitlist: all(
      `SELECT w.event_id, e.title, w.created_at FROM waitlist w JOIN events e ON e.id = w.event_id WHERE w.user_id = ?`,
    ),
    check_ins: all(`SELECT event_id, checked_at FROM checkins WHERE user_id = ?`),
    organized_events: all(
      `SELECT id, title, starts_at, capacity, cancelled_at FROM events WHERE organizer_id = ?`,
    ),
    notifications: all(
      `SELECT kind, title, body, created_at, read_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 500`,
    ),
    notification_preferences: deps.notifier.prefs(userId),
    role_requests: all(`SELECT reason, status, created_at FROM role_requests WHERE user_id = ?`),
    activity_log: all(`SELECT ts, tool, outcome FROM audit_log WHERE user_id = ? ORDER BY id DESC LIMIT 500`),
    sessions: all(
      `SELECT label, created_at, last_seen FROM devices WHERE account_id = (SELECT id FROM accounts WHERE user_id = ?)`,
    ),
  };
}

/** Switches the account off and releases everything it held. Throws when it would orphan something. */
export function deleteMyAccount(deps: AppDeps, userId: number): { purge_after: string } {
  const { repos } = deps;
  const user = repos.getUser(userId);
  const acc = deps.accounts.store.byUserId(userId);
  if (!user || !acc) throw new ConflictError('This user has no login account.');
  if (user.role === 'admin')
    throw new ForbiddenError(
      'Administrators cannot delete their own account. Ask another admin to change your role first.',
    );
  const upcoming = repos.db
    .prepare('SELECT COUNT(*) n FROM events WHERE organizer_id = ? AND cancelled_at IS NULL AND ends_at >= ?')
    .get(userId, deps.now().toISOString()) as { n: number };
  if (upcoming.n > 0)
    throw new ConflictError(`You still organize ${upcoming.n} upcoming event(s). Cancel them first.`, {
      reason: 'HAS_UPCOMING_EVENTS',
    });
  const now = deps.now().toISOString();
  for (const e of repos.userRegistrations(userId))
    if (e.ends_at >= now && !e.cancelled_at) cancelUserRegistration(deps, e.id, userId);
  repos.db.prepare('DELETE FROM waitlist WHERE user_id = ?').run(userId);
  revokeFeedToken(deps, userId);
  repos.db
    .prepare('UPDATE accounts SET deleted_at = ?, status = ?, updated_at = ? WHERE id = ?')
    .run(now, 'suspended', now, acc.id);
  deps.accounts.store.revokeAllFor(acc.id, now);
  return { purge_after: new Date(Date.parse(now) + RETENTION_DAYS * 86_400_000).toISOString() };
}

/** Anonymizes accounts deleted more than RETENTION_DAYS ago. Returns how many were purged. */
export function purgeDeleted(deps: AppDeps, retentionDays = RETENTION_DAYS): number {
  const db = deps.repos.db;
  const cutoff = new Date(deps.now().getTime() - retentionDays * 86_400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, user_id FROM accounts WHERE deleted_at IS NOT NULL AND deleted_at <= ? AND email NOT LIKE 'purged-%'`,
    )
    .all(cutoff) as Array<{ id: number; user_id: number }>;
  for (const a of rows) {
    db.transaction(() => {
      db.prepare('UPDATE users SET name = ? WHERE id = ?').run('Deleted user', a.user_id);
      db.prepare(
        `UPDATE accounts SET email = ?, phone = NULL, password_hash = 'purged', totp_secret_enc = NULL, totp_enabled = 0 WHERE id = ?`,
      ).run(`purged-${a.id}@deleted.invalid`, a.id);
      for (const t of [
        'notifications',
        'notification_prefs',
        'role_requests',
        'waitlist',
        'checkins',
        'outbox',
      ])
        db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(a.user_id);
      db.prepare('DELETE FROM registrations WHERE user_id = ?').run(a.user_id);
      db.prepare('DELETE FROM otp_codes WHERE account_id = ?').run(a.id);
      db.prepare('DELETE FROM devices WHERE account_id = ?').run(a.id);
      db.prepare('DELETE FROM totp_backup_codes WHERE account_id = ?').run(a.id);
      db.prepare('DELETE FROM refresh_tokens WHERE account_id = ?').run(a.id);
      db.prepare('DELETE FROM idempotency WHERE user_id = ?').run(a.user_id);
      db.prepare('UPDATE audit_log SET args_json = ? WHERE user_id = ?').run('{"purged":true}', a.user_id);
    })();
  }
  return rows.length;
}
