import type { AccountService } from '../accounts/service.js';
import type { Db } from '../db/connection.js';

/**
 * Notifications: one place that creates an in-app notification (a row in `notifications`, shown in the
 * portal bell and Notifications page) and, when asked, also sends an email through the same provider the
 * account system uses. Used when an organizer request is decided, an event is cancelled or edited, and
 * (M5) when a waitlist seat opens. Reading is always scoped to the owner: every query has `user_id = ?`.
 */
export interface NotificationRow {
  id: number;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export class Notifier {
  constructor(
    private readonly db: Db,
    private readonly accounts: AccountService,
    private readonly now: () => Date,
  ) {}

  /** Creates the in-app notification; the email (if any) is sent after, and a failure there is only logged. */
  async notify(
    userId: number,
    n: { kind: string; title: string; body?: string; link?: string; email?: boolean },
  ): Promise<number> {
    const r = this.db
      .prepare(
        'INSERT INTO notifications (user_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(
        userId,
        n.kind,
        n.title.slice(0, 200),
        (n.body ?? '').slice(0, 1000),
        n.link ?? null,
        this.now().toISOString(),
      );
    if (n.email)
      await this.accounts.emailUser(
        userId,
        `CampusPulse: ${n.title}`,
        `${n.title}\n\n${n.body ?? ''}`.trim(),
      );
    return Number(r.lastInsertRowid);
  }

  list(userId: number, opts: { unreadOnly?: boolean; limit: number; offset: number }) {
    const where = opts.unreadOnly ? 'user_id = ? AND read_at IS NULL' : 'user_id = ?';
    const total = (
      this.db.prepare(`SELECT COUNT(*) n FROM notifications WHERE ${where}`).get(userId) as { n: number }
    ).n;
    const rows = this.db
      .prepare(
        `SELECT id, kind, title, body, link, read_at, created_at FROM notifications WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      )
      .all(userId, opts.limit, opts.offset) as NotificationRow[];
    return { rows, total };
  }

  unreadCount(userId: number): number {
    return (
      this.db
        .prepare('SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND read_at IS NULL')
        .get(userId) as { n: number }
    ).n;
  }

  /** Marks one notification read. Returns false when it does not exist or belongs to someone else. */
  markRead(userId: number, id: number): boolean {
    const r = this.db
      .prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?')
      .run(this.now().toISOString(), id, userId);
    return r.changes > 0;
  }

  markAllRead(userId: number): number {
    return this.db
      .prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL')
      .run(this.now().toISOString(), userId).changes;
  }
}
