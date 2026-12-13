import type { Db } from '../db/connection.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import type { Notifier } from './notifier.js';

/**
 * Organizer-access requests. A student explains why in a few words (stored in `role_requests`); an admin
 * approves or rejects with a note. Approval changes `users.role` and the requester gets an in-app
 * notification plus an email. The database allows only one pending request per user (partial unique
 * index), so double-clicking or racing requests cannot create duplicates. Decisions run in a transaction.
 */
export interface RoleRequestRow {
  id: number;
  user_id: number;
  user_name: string;
  user_email: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  decided_by: number | null;
  decided_at: string | null;
  note: string | null;
  created_at: string;
}

const SELECT = `SELECT r.*, u.name AS user_name, u.email AS user_email FROM role_requests r JOIN users u ON u.id = r.user_id`;

export class RoleRequests {
  constructor(
    private readonly db: Db,
    private readonly notifier: Notifier,
    private readonly now: () => Date,
  ) {}

  create(userId: number, reason: string): RoleRequestRow {
    const role = (this.db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as { role: string })
      .role;
    if (role !== 'student') throw new ValidationError('Only students can request organizer access.');
    try {
      const r = this.db
        .prepare('INSERT INTO role_requests (user_id, reason, created_at) VALUES (?, ?, ?)')
        .run(userId, reason, this.now().toISOString());
      return this.get(Number(r.lastInsertRowid))!;
    } catch (e) {
      if (String(e).includes('UNIQUE')) throw new ConflictError('You already have a pending request.');
      throw e;
    }
  }

  get(id: number): RoleRequestRow | undefined {
    return this.db.prepare(`${SELECT} WHERE r.id = ?`).get(id) as RoleRequestRow | undefined;
  }

  /** The latest request of a user (any status), for the Profile page. */
  latestFor(userId: number): RoleRequestRow | undefined {
    return this.db.prepare(`${SELECT} WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 1`).get(userId) as
      RoleRequestRow | undefined;
  }

  list(opts: { status?: string | undefined; limit: number; offset: number }) {
    const where = opts.status ? 'WHERE r.status = ?' : '';
    const args = opts.status ? [opts.status] : [];
    const total = (
      this.db.prepare(`SELECT COUNT(*) n FROM role_requests r ${where}`).get(...args) as { n: number }
    ).n;
    const rows = this.db
      .prepare(`${SELECT} ${where} ORDER BY (r.status = 'pending') DESC, r.id DESC LIMIT ? OFFSET ?`)
      .all(...args, opts.limit, opts.offset) as RoleRequestRow[];
    return { rows, total };
  }

  pendingCount(): number {
    return (
      this.db.prepare("SELECT COUNT(*) n FROM role_requests WHERE status = 'pending'").get() as { n: number }
    ).n;
  }

  /** Approves or rejects a pending request. Throws NOT_FOUND / CONFLICT (already decided). */
  async decide(id: number, adminId: number, approve: boolean, note: string): Promise<RoleRequestRow> {
    const row = this.db
      .transaction(() => {
        const r = this.get(id);
        if (!r) throw new NotFoundError(`Request #${id} does not exist.`);
        if (r.status !== 'pending') throw new ConflictError(`Request #${id} was already ${r.status}.`);
        this.db
          .prepare(
            'UPDATE role_requests SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ?',
          )
          .run(approve ? 'approved' : 'rejected', adminId, this.now().toISOString(), note, id);
        if (approve)
          this.db
            .prepare("UPDATE users SET role = 'organizer' WHERE id = ? AND role = 'student'")
            .run(r.user_id);
        return this.get(id)!;
      })
      .immediate();
    await this.notifier.notify(row.user_id, {
      kind: approve ? 'role_approved' : 'role_rejected',
      title: approve ? 'Organizer access approved' : 'Organizer access was not approved',
      body: note || (approve ? 'You can now create and manage events.' : 'You can ask again later.'),
      link: approve ? '/app/organizer/create' : '/profile',
      email: true,
    });
    return row;
  }
}
