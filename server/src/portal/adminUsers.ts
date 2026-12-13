import type { AppDeps } from '../context.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../lib/errors.js';
import type { Role } from '../db/types.js';

/**
 * User administration for the console. Two protections live here, not in the UI: an admin cannot suspend
 * or demote themselves, and the last active admin can never be suspended or demoted (the console would be
 * locked forever). Suspending also revokes every session at once ("force logout").
 */
const SORTS: Record<string, string> = {
  name: 'u.name',
  email: 'u.email',
  role: 'u.role',
  status: 'a.status',
  created: 'a.created_at',
  id: 'u.id',
};
export const USER_SORTS = Object.keys(SORTS);

export interface UserListRow {
  id: number;
  name: string;
  email: string;
  role: Role;
  status: 'active' | 'suspended';
  email_verified: boolean;
  two_factor: boolean;
  created_at: string | null;
}

export function listUsers(
  deps: AppDeps,
  f: { q?: string | undefined; role?: string | undefined; status?: string | undefined },
  p: { sort: string; dir: 'asc' | 'desc'; limit: number; offset: number },
) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    where.push(`(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')`);
    params.push(like, like);
  }
  if (f.role) {
    where.push('u.role = ?');
    params.push(f.role);
  }
  if (f.status) {
    where.push("COALESCE(a.status, 'active') = ?");
    params.push(f.status);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = 'FROM users u LEFT JOIN accounts a ON a.user_id = u.id';
  const db = deps.repos.db;
  const total = (db.prepare(`SELECT COUNT(*) n ${from} ${w}`).get(...params) as { n: number }).n;
  const order = `${SORTS[p.sort] ?? 'u.id'} ${p.dir === 'asc' ? 'ASC' : 'DESC'}, u.id`;
  const rows = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, COALESCE(a.status,'active') AS status, COALESCE(a.email_verified,0) AS ev,
              COALESCE(a.totp_enabled,0) AS tf, a.created_at ${from} ${w} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...params, p.limit, p.offset) as Array<
    Omit<UserListRow, 'email_verified' | 'two_factor'> & { ev: number; tf: number }
  >;
  return {
    total,
    rows: rows.map(({ ev, tf, ...r }) => ({ ...r, email_verified: ev === 1, two_factor: tf === 1 })),
  };
}

export function userDetail(deps: AppDeps, id: number) {
  const db = deps.repos.db;
  const u = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, COALESCE(a.status,'active') AS status, a.email_verified, a.phone_verified,
              a.totp_enabled, a.phone, a.created_at, a.requested_role
       FROM users u LEFT JOIN accounts a ON a.user_id = u.id WHERE u.id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!u) throw new NotFoundError(`User #${id} does not exist.`);
  const n = (sql: string) => (db.prepare(sql).get(id) as { n: number }).n;
  const phone = typeof u.phone === 'string' ? u.phone.replace(/^(\+\d{2})\d{6}(\d{4})$/, '$1******$2') : null;
  return {
    ...u,
    phone,
    registrations: n('SELECT COUNT(*) n FROM registrations WHERE user_id = ?'),
    events_organized: n('SELECT COUNT(*) n FROM events WHERE organizer_id = ?'),
    sessions: n(
      'SELECT COUNT(*) n FROM devices d JOIN accounts a ON a.id = d.account_id WHERE a.user_id = ?',
    ),
  };
}

/** True when this user is an active admin and no other active admin exists. */
const isLastAdmin = (deps: AppDeps, id: number): boolean => {
  const u = deps.accounts.store.byUserId(id);
  const role = deps.repos.getUser(id)?.role;
  return role === 'admin' && (u?.status ?? 'active') === 'active' && activeAdmins(deps) <= 1;
};

const activeAdmins = (deps: AppDeps): number =>
  (
    deps.repos.db
      .prepare(
        `SELECT COUNT(*) n FROM users u LEFT JOIN accounts a ON a.user_id = u.id WHERE u.role = 'admin' AND COALESCE(a.status,'active') = 'active'`,
      )
      .get() as { n: number }
  ).n;

function target(deps: AppDeps, id: number) {
  const user = deps.repos.getUser(id);
  const account = deps.accounts.store.byUserId(id);
  if (!user) throw new NotFoundError(`User #${id} does not exist.`);
  return { user, account };
}

export function setSuspended(deps: AppDeps, actorId: number, id: number, suspend: boolean): void {
  const { account } = target(deps, id);
  if (!account) throw new ConflictError('This user has no login account.');
  if (suspend) {
    if (id === actorId) throw new ForbiddenError('You cannot suspend yourself.');
    if (isLastAdmin(deps, id)) throw new ConflictError('You cannot suspend the last admin.');
  }
  const now = deps.now().toISOString();
  deps.accounts.store.update(account.id, { status: suspend ? 'suspended' : 'active' }, now);
  if (suspend) deps.accounts.store.revokeAllFor(account.id, now);
}

export function setRole(deps: AppDeps, actorId: number, id: number, role: Role): Role {
  const { user } = target(deps, id);
  if (user.role === role) return role;
  if (id === actorId) throw new ForbiddenError('You cannot change your own role.');
  if (isLastAdmin(deps, id)) throw new ConflictError('You cannot demote the last admin.');
  deps.repos.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  return user.role;
}

export function forceLogout(deps: AppDeps, id: number): void {
  const { account } = target(deps, id);
  if (account) deps.accounts.store.revokeAllFor(account.id, deps.now().toISOString());
}

export async function resendVerification(deps: AppDeps, id: number): Promise<boolean> {
  const { account } = target(deps, id);
  if (!account || account.email_verified) return false;
  await deps.accounts.resendEmailCode(account.email);
  return true;
}
