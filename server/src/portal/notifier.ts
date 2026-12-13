import type { AccountService } from '../accounts/service.js';
import type { Db } from '../db/connection.js';
import type { LiveBus } from '../services/bus.js';
import { OutboxQueue } from '../services/outbox.js';

/**
 * Notifications: one place that creates an in-app notification (a row in `notifications`, shown in the
 * portal bell and Notifications page) and, when asked, also sends an email through the same provider the
 * account system uses. Used when an organizer request is decided, an event is cancelled or edited, and
 * a waitlist seat opens. Delivery follows the user's preferences (in-app / email / SMS, quiet hours): email
 * and SMS go through the persistent outbox queue (retry with back-off), not straight to the provider.
 * Reading is always scoped to the owner: every query has `user_id = ?`.
 */
export interface Prefs {
  in_app: boolean;
  email: boolean;
  sms: boolean;
  quiet_start: string | null;
  quiet_end: string | null;
}
const DEFAULT_PREFS: Prefs = { in_app: true, email: true, sms: false, quiet_start: null, quiet_end: null };

/** Minutes since local midnight for an "HH:MM" string. */
const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** If `now` falls inside the quiet window (which may wrap midnight), the time it ends; otherwise null. */
export function quietUntil(p: Prefs, now: Date, tz: string): Date | null {
  if (!p.quiet_start || !p.quiet_end || p.quiet_start === p.quiet_end) return null;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(now)
    .split(':');
  const cur = Number(parts[0]) * 60 + Number(parts[1]);
  const s = mins(p.quiet_start);
  const e = mins(p.quiet_end);
  const inside = s < e ? cur >= s && cur < e : cur >= s || cur < e;
  if (!inside) return null;
  const wait = (e - cur + 1440) % 1440 || 1440;
  return new Date(now.getTime() + wait * 60_000);
}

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
  readonly outbox: OutboxQueue;
  constructor(
    private readonly db: Db,
    private readonly accounts: AccountService,
    private readonly now: () => Date,
    private readonly bus?: LiveBus,
    private readonly tz = 'Asia/Kolkata',
  ) {
    this.outbox = new OutboxQueue(
      db,
      (m) => this.accounts.deliver(m.channel, m.userId, m.subject, m.body),
      now,
    );
  }

  prefs(userId: number): Prefs {
    const r = this.db.prepare('SELECT * FROM notification_prefs WHERE user_id = ?').get(userId) as
      | { in_app: number; email: number; sms: number; quiet_start: string | null; quiet_end: string | null }
      | undefined;
    return r
      ? {
          in_app: !!r.in_app,
          email: !!r.email,
          sms: !!r.sms,
          quiet_start: r.quiet_start,
          quiet_end: r.quiet_end,
        }
      : { ...DEFAULT_PREFS };
  }

  setPrefs(userId: number, p: Prefs): Prefs {
    this.db
      .prepare(
        `INSERT INTO notification_prefs (user_id, in_app, email, sms, quiet_start, quiet_end) VALUES (?,?,?,?,?,?)
         ON CONFLICT(user_id) DO UPDATE SET in_app=excluded.in_app, email=excluded.email, sms=excluded.sms,
           quiet_start=excluded.quiet_start, quiet_end=excluded.quiet_end`,
      )
      .run(userId, +p.in_app, +p.email, +p.sms, p.quiet_start, p.quiet_end);
    return this.prefs(userId);
  }

  /**
   * Writes the in-app row and queues email/SMS according to the user's preferences. Synchronous, so it can
   * run inside a database transaction (a waitlist promotion and its notification commit together).
   */
  enqueue(
    userId: number,
    n: { kind: string; title: string; body?: string; link?: string; email?: boolean; sms?: boolean },
  ): number | null {
    const prefs = this.prefs(userId);
    let id: number | null = null;
    if (prefs.in_app) {
      id = Number(
        this.db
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
          ).lastInsertRowid,
      );
      this.bus?.publish({ type: 'notification', user_id: userId, unread: this.unreadCount(userId) });
    }
    const text = `${n.title}\n\n${n.body ?? ''}`.trim();
    const quiet = quietUntil(prefs, this.now(), this.tz);
    const queue = (channel: 'email' | 'sms') => {
      const rowId = this.outbox.enqueue({
        channel,
        userId,
        subject: `CampusPulse: ${n.title}`,
        body: text,
      });
      if (quiet)
        this.db.prepare('UPDATE outbox SET next_attempt_at = ? WHERE id = ?').run(quiet.toISOString(), rowId);
    };
    if (n.email && prefs.email) queue('email');
    if (n.sms && prefs.sms) queue('sms');
    return id;
  }

  /** `enqueue`, then delivers whatever is due right away (a failure stays queued and is retried). */
  async notify(
    userId: number,
    n: { kind: string; title: string; body?: string; link?: string; email?: boolean; sms?: boolean },
  ): Promise<number> {
    const id = this.enqueue(userId, n);
    await this.outbox.flush();
    return id ?? 0;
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
